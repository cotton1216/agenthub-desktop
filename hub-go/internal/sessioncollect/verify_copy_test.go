package sessioncollect

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

// TestVerifyAgainstProductionCopy 是一次性真实数据验证：
//
//	CS_VERIFY_DB=/tmp/cs-verify/prod-copy.sqlite \
//	CS_VERIFY_CODEX_HOME=/Users/binny/.codex \
//	CS_VERIFY_HOME=/Users/binny/.compere \
//	go test -run TestVerifyAgainstProductionCopy -v -count=1 ./internal/sessioncollect/
//
// 只读写 CS_VERIFY_DB 指向的副本；rollout/state 库只读。未设置环境变量时跳过。
func TestVerifyAgainstProductionCopy(t *testing.T) {
	dbPath := os.Getenv("CS_VERIFY_DB")
	if dbPath == "" {
		t.Skip("CS_VERIFY_DB not set; skipping production-copy verification")
	}
	codexHome := os.Getenv("CS_VERIFY_CODEX_HOME")
	if codexHome == "" {
		codexHome = filepath.Join(os.Getenv("HOME"), ".codex")
	}
	home := os.Getenv("CS_VERIFY_HOME")
	if home == "" {
		home = filepath.Join(os.Getenv("HOME"), ".compere")
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	c, err := NewWithDB(db, Options{
		HomeDir:     home,
		CodexHome:   codexHome,
		SessionsDir: filepath.Join(codexHome, "sessions"),
		Logger:      log.New(os.Stdout, "[verify] ", 0),
		StateTTL:    time.Nanosecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	target := ProviderCodex + ":01a2c6c1-d386-7202-a68e-a7cbcbab4e98"

	// 第一轮：全量采集。
	res1, err := c.SyncAll(ctx)
	if err != nil {
		t.Fatalf("SyncAll#1: %v", err)
	}
	dump(t, "SyncAll#1", res1)
	if errs, _ := res1["errors"].([]string); len(errs) > 0 {
		t.Fatalf("first sync errors: %v", errs)
	}

	var count1, tool1 int64
	var title string
	if err := db.QueryRow(`SELECT message_count,title FROM mw_agent_session WHERE id=?`, target).Scan(&count1, &title); err != nil {
		t.Fatalf("target row: %v", err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM mw_agent_tool_block WHERE session=?`, target).Scan(&tool1); err != nil {
		t.Fatal(err)
	}
	t.Logf("TARGET#1 title=%q messages=%d toolBlocks=%d", title, count1, tool1)
	if count1 <= 0 || tool1 <= 0 {
		t.Fatal("target should have messages and tool blocks")
	}
	assertContiguous(t, db, target, count1)
	assertToolBlocksContiguous(t, db, target)

	// 第二轮：签名应跳过目标会话（子代理文件名碰撞对是上游已知现象，允许其持续重写）。
	res2, err := c.SyncAll(ctx)
	if err != nil {
		t.Fatalf("SyncAll#2: %v", err)
	}
	dump(t, "SyncAll#2", res2)
	if errs, _ := res2["errors"].([]string); len(errs) > 0 {
		t.Fatalf("second sync errors: %v", errs)
	}
	var count2 int64
	if err := db.QueryRow(`SELECT message_count FROM mw_agent_session WHERE id=?`, target).Scan(&count2); err != nil {
		t.Fatal(err)
	}
	if count2 != count1 {
		t.Fatalf("target count drifted across idempotent run: %d -> %d", count1, count2)
	}
	for _, id := range asStringSlice(res2["syncedIds"]) {
		if id == target {
			t.Fatalf("target should be signature-skipped on second run: %#v", res2)
		}
	}

	// 定向 force 同步：绕过防抖但仍走签名跳过。
	once, err := c.SyncSession(ctx, target, true)
	if err != nil {
		t.Fatalf("SyncSession: %v", err)
	}
	t.Logf("targeted force re-sync: %#v", once)
	if once["reason"] == "debounced" {
		t.Fatal("force must bypass debounce")
	}
	if once["syncedCount"].(int) != 0 {
		t.Fatalf("targeted re-sync should signature-skip: %#v", once)
	}

	// 全库 codex 会话：message_count 必须与实际行数一致（seq 缺口可能来自历史遗留，仅告警）。
	rows, err := db.Query(`
SELECT s.id, s.message_count,
       (SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=s.id),
       (SELECT COALESCE(MIN(seq),0) FROM mw_agent_message m WHERE m.session=s.id),
       (SELECT COALESCE(MAX(seq),0) FROM mw_agent_message m WHERE m.session=s.id)
FROM mw_agent_session s WHERE s.provider='codex'`)
	if err != nil {
		t.Fatal(err)
	}
	badCount, gapped := 0, 0
	codexSessions := 0
	for rows.Next() {
		var id string
		var declared, actual, minSeq, maxSeq int64
		if err := rows.Scan(&id, &declared, &actual, &minSeq, &maxSeq); err != nil {
			t.Fatal(err)
		}
		codexSessions++
		if declared != actual {
			badCount++
			t.Errorf("count mismatch %s declared=%d actual=%d", id, declared, actual)
		}
		if minSeq != 1 || maxSeq != actual {
			gapped++
			t.Logf("pre-existing seq gap (not rewritten this run): %s min=%d max=%d count=%d", id, minSeq, maxSeq, actual)
		}
	}
	rows.Close()
	if badCount > 0 {
		t.Fatalf("%d codex sessions have count mismatch", badCount)
	}
	t.Logf("verified %d codex sessions; %d with historical seq gaps", codexSessions, gapped)
}

func assertContiguous(t *testing.T, db *sql.DB, sessionID string, want int64) {
	t.Helper()
	var bad int64
	err := db.QueryRow(`
SELECT COUNT(*) FROM (
  SELECT seq, ROW_NUMBER() OVER (ORDER BY seq) rn FROM mw_agent_message WHERE session=?
) WHERE seq <> rn`, sessionID).Scan(&bad)
	if err != nil {
		t.Fatal(err)
	}
	if bad != 0 {
		t.Fatalf("%s has %d non-contiguous seq rows", sessionID, bad)
	}
	var n int64
	if err := db.QueryRow(`SELECT COUNT(*) FROM mw_agent_message WHERE session=?`, sessionID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != want {
		t.Fatalf("%s row count %d != message_count %d", sessionID, n, want)
	}
}

func assertToolBlocksContiguous(t *testing.T, db *sql.DB, sessionID string) {
	t.Helper()
	rows, err := db.Query(`SELECT seq FROM mw_agent_tool_block WHERE session=? ORDER BY seq`, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := int64(1)
	for rows.Next() {
		var seq int64
		if err := rows.Scan(&seq); err != nil {
			t.Fatal(err)
		}
		if seq != want {
			t.Fatalf("tool block seq gap: got %d want %d", seq, want)
		}
		want++
	}
}

func dump(t *testing.T, label string, res map[string]any) {
	t.Helper()
	raw, _ := json.MarshalIndent(res, "", "  ")
	t.Logf("%s:\n%s", label, raw)
}

func asStringSlice(v any) []string {
	raw, _ := json.Marshal(v)
	var out []string
	_ = json.Unmarshal(raw, &out)
	return out
}
