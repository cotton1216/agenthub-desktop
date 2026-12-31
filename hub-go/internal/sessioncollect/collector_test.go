package sessioncollect

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

type testEnv struct {
	c           *Collector
	db          *sql.DB
	home        string
	codexHome   string
	sessionsDir string
	forkMap     string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	home := t.TempDir()
	codexHome := filepath.Join(home, "codex-home")
	sessionsDir := filepath.Join(codexHome, "sessions")
	if err := os.MkdirAll(sessionsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(home, "agenthub.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewWithDB(db, Options{
		HomeDir:     home,
		CodexHome:   codexHome,
		SessionsDir: sessionsDir,
		ForkMapFile: filepath.Join(home, "codex-fork-branches.json"),
		StateTTL:    time.Nanosecond,
		Logger:      log.New(io.Discard, "", 0),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = c.Close()
		_ = db.Close()
	})
	return &testEnv{c: c, db: db, home: home, codexHome: codexHome, sessionsDir: sessionsDir, forkMap: c.forkMapFile}
}

func (e *testEnv) writeFile(t *testing.T, uuid, stamp string, records []map[string]any, mtime time.Time) string {
	t.Helper()
	return writeRollout(t, filepath.Join(e.sessionsDir, "2026", "12", "31"), rolloutName(uuid, stamp), records, mtime)
}

func (e *testEnv) mustInt(t *testing.T, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := e.db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return n
}

func (e *testEnv) mustString(t *testing.T, query string, args ...any) string {
	t.Helper()
	var s string
	if err := e.db.QueryRow(query, args...).Scan(&s); err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return s
}

func (e *testEnv) bodies(t *testing.T, sessionID string) []string {
	t.Helper()
	rows, err := e.db.Query(`SELECT body FROM mw_agent_message WHERE session=? ORDER BY seq`, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err != nil {
			t.Fatal(err)
		}
		out = append(out, b)
	}
	return out
}

func isoAt(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func pairRecords(uuid string, base time.Time, userText, assistantText string) []map[string]any {
	return []map[string]any{
		metaRecord(uuid, "/Users/binny/workspace-sdd"),
		msgRecord(isoAt(base), "user", "u-"+userText, userText, nil),
		msgRecord(isoAt(base.Add(2*time.Second)), "assistant", "a-"+userText, assistantText, nil),
	}
}

func TestSyncAllFirstImportAndToolBlocks(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	base := time.Now().Add(-10 * time.Minute)
	records := pairRecords(uuid, base, "第一条问题", "第一条回答")
	records = append(records,
		toolCallRecord(isoAt(base.Add(3*time.Second)), "call-9", "shell", `{"command":"ls"}`),
		toolOutputRecord(isoAt(base.Add(4*time.Second)), "call-9", "a.txt", false),
	)
	env.writeFile(t, uuid, "2026-12-31T10-00-00", records, base)

	res, err := env.c.SyncAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res["syncedCount"].(int) != 1 {
		t.Fatalf("expected one synced group: %#v", res)
	}
	id := ProviderCodex + ":" + uuid
	if n := env.mustInt(t, `SELECT message_count FROM mw_agent_session WHERE id=?`, id); n != 2 {
		t.Fatalf("message_count=%d", n)
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_message WHERE session=?`, id); n != 2 {
		t.Fatalf("messages=%d", n)
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_tool_block WHERE session=?`, id); n != 2 {
		t.Fatalf("tool blocks=%d", n)
	}
	if sig := env.mustString(t, `SELECT source_signature FROM mw_agent_session WHERE id=?`, id); sig == "" {
		t.Fatal("signature should be persisted")
	}
	if v := env.mustString(t, `SELECT value FROM mw_setting WHERE key=?`, LastSyncKey); v == "" {
		t.Fatal("last_sync should be set")
	}
	if v := env.mustString(t, `SELECT value FROM mw_setting WHERE key=?`, ParserVersionKey); v != ParserVersion {
		t.Fatalf("parser version=%q", v)
	}
	var meta string
	if err := env.db.QueryRow(`SELECT meta FROM mw_agent_message WHERE session=? AND seq=2`, id).Scan(&meta); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(meta, `"blocks"`) {
		t.Fatalf("assistant meta blocks missing: %s", meta)
	}
}

func TestSignatureSkipDoesNotRewrite(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	base := time.Now().Add(-10 * time.Minute)
	env.writeFile(t, uuid, "2026-12-31T10-00-00", pairRecords(uuid, base, "问题A", "回答A"), base)
	ctx := context.Background()
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	idsBefore := []int64{}
	rows, _ := env.db.Query(`SELECT id FROM mw_agent_message WHERE session=? ORDER BY seq`, ProviderCodex+":"+uuid)
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		idsBefore = append(idsBefore, id)
	}
	rows.Close()

	res, err := env.c.SyncAll(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if res["syncedCount"].(int) != 0 || res["skipped"].(int) < 1 {
		t.Fatalf("unchanged group should be skipped: %#v", res)
	}
	idsAfter := []int64{}
	rows, _ = env.db.Query(`SELECT id FROM mw_agent_message WHERE session=? ORDER BY seq`, ProviderCodex+":"+uuid)
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		idsAfter = append(idsAfter, id)
	}
	rows.Close()
	if len(idsBefore) != len(idsAfter) {
		t.Fatalf("row count changed: %v vs %v", idsBefore, idsAfter)
	}
	for i := range idsBefore {
		if idsBefore[i] != idsAfter[i] {
			t.Fatalf("signature skip must not DELETE+rewrite messages: %v vs %v", idsBefore, idsAfter)
		}
	}
}

func TestAppendIncrementalKeepsSeq(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	base := time.Now().Add(-10 * time.Minute)
	path := env.writeFile(t, uuid, "2026-12-31T10-00-00", pairRecords(uuid, base, "问题A", "回答A"), base)
	ctx := context.Background()
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	extra := []map[string]any{
		msgRecord(isoAt(base.Add(10*time.Minute)), "user", "u-b", "问题B", nil),
		msgRecord(isoAt(base.Add(10*time.Minute+time.Second)), "assistant", "a-b", "回答B", nil),
	}
	enc := json.NewEncoder(f)
	for _, r := range extra {
		if err := enc.Encode(r); err != nil {
			t.Fatal(err)
		}
	}
	f.Close()
	future := time.Now()
	_ = os.Chtimes(path, future, future)

	res, err := env.c.SyncAll(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if res["syncedCount"].(int) != 1 {
		t.Fatalf("changed group should resync: %#v", res)
	}
	id := ProviderCodex + ":" + uuid
	if n := env.mustInt(t, `SELECT message_count FROM mw_agent_session WHERE id=?`, id); n != 4 {
		t.Fatalf("expected 4 messages, got %d", n)
	}
	bodies := env.bodies(t, id)
	if len(bodies) != 4 || bodies[2] != "问题B" || bodies[3] != "回答B" {
		t.Fatalf("bad appended order: %#v", bodies)
	}
}

func TestMultiSegmentMerge(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	base := time.Now().Add(-20 * time.Minute)
	env.writeFile(t, uuid, "2026-12-31T10-00-00",
		pairRecords(uuid, base, "第一段问题", "第一段回答"), base)
	env.writeFile(t, uuid, "2026-12-31T11-00-00",
		pairRecords(uuid, base.Add(time.Hour), "第二段问题", "第二段回答"), base.Add(time.Hour))

	res, err := env.c.SyncAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res["syncedCount"].(int) != 1 {
		t.Fatalf("two segments must merge into one group: %#v", res)
	}
	bodies := env.bodies(t, ProviderCodex+":"+uuid)
	want := []string{"第一段问题", "第一段回答", "第二段问题", "第二段回答"}
	if strings.Join(bodies, "|") != strings.Join(want, "|") {
		t.Fatalf("segment merge order wrong: %#v", bodies)
	}
}

func TestLocalRowsDedupGhostAndTimeMerge(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	now := time.Now()
	base := now.Add(-10 * time.Minute)
	path := env.writeFile(t, uuid, "2026-12-31T10-00-00",
		pairRecords(uuid, base, "你好", "在的"), base)
	ctx := context.Background()
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	id := ProviderCodex + ":" + uuid
	inserts := []struct {
		role, body, ext, kind string
		at                    int64
	}{
		{"user", "你好", "local:dedup-1", "chat", now.Add(-9*time.Minute + 30*time.Second).UnixMilli()},
		{"assistant", "手机实时回复ABC", "local:turn-live-abc", "chat", now.Add(-2 * time.Minute).UnixMilli()},
		{"assistant", "过期幽灵XYZ", "local:turn-live-old", "chat", now.Add(-31 * time.Minute).UnixMilli()},
		{"assistant", "交接回执保留", "local:receipt-1", "handoff", now.Add(-2 * time.Hour).UnixMilli()},
		// 位于远端 user(base) 与 assistant(base+2s) 之间。
		{"user", "中途本地消息", "local:ordered-1", "chat", base.Add(time.Second).UnixMilli()},
	}
	for _, m := range inserts {
		if _, err := env.db.Exec(
			`INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta)
			 VALUES(?, (SELECT COALESCE(MAX(seq),0)+1 FROM mw_agent_message WHERE session=?), ?,?,?,?,?,?)`,
			id, id, m.role, m.body, m.at, m.ext, m.kind, nil); err != nil {
			t.Fatal(err)
		}
	}

	// 追加一条远端消息触发全量重写。
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	enc := json.NewEncoder(f)
	if err := enc.Encode(msgRecord(isoAt(now), "user", "u-c", "追加问题", nil)); err != nil {
		t.Fatal(err)
	}
	f.Close()
	_ = os.Chtimes(path, now, now)

	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	got := env.bodies(t, id)
	want := []string{"交接回执保留", "你好", "中途本地消息", "在的", "手机实时回复ABC", "追加问题"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("local merge mismatch:\n got=%#v\nwant=%#v", got, want)
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_message WHERE session=? AND external_id='local:turn-live-old'`, id); n != 0 {
		t.Fatal("stale turn-live ghost must be removed")
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_message WHERE session=? AND external_id='local:dedup-1'`, id); n != 0 {
		t.Fatal("duplicate local row must be consumed by multiset dedupe")
	}
}

func TestForkBlacklistSkipAndPurge(t *testing.T) {
	env := newTestEnv(t)
	forkUUID := "01a2c6c1-d386-7202-a68e-a7cbcbab4f00"
	normalUUID := testUUID
	base := time.Now().Add(-5 * time.Minute)
	env.writeFile(t, forkUUID, "2026-12-31T10-00-00", pairRecords(forkUUID, base, "fork", "fork reply"), base)
	env.writeFile(t, normalUUID, "2026-12-31T10-01-00", pairRecords(normalUUID, base, "正常", "正常回复"), base)

	if err := os.WriteFile(env.forkMap, []byte(`{"__knownForkIds":["`+forkUUID+`"]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	forkID := ProviderCodex + ":" + forkUUID
	if _, err := env.db.Exec(`
INSERT INTO mw_agent_session(id,provider,external_id,title,source_path,source_mtime,source_size,synced_at,agent_type)
VALUES(?,?,?,'fork','/tmp/f.jsonl',1,1,1,'codex')`, forkID, ProviderCodex, forkUUID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.db.Exec(`INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind) VALUES(?,1,'user','fork',1,'x','chat')`, forkID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.db.Exec(`INSERT INTO mw_agent_tool_block(session,seq,block_type,content) VALUES(?,1,'tool-call','x')`, forkID); err != nil {
		t.Fatal(err)
	}

	res, err := env.c.SyncAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res["forkPurged"].(int) != 1 {
		t.Fatalf("expected one purged fork session: %#v", res)
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_session WHERE id=?`, forkID); n != 0 {
		t.Fatal("fork session must be purged")
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_message WHERE session=?`, forkID); n != 0 {
		t.Fatal("fork messages must be purged")
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_tool_block WHERE session=?`, forkID); n != 0 {
		t.Fatal("fork tool blocks must be purged")
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_session WHERE id=?`, ProviderCodex+":"+normalUUID); n != 1 {
		t.Fatal("normal session must still sync")
	}
}

func TestStatePinsTitlesAndManualPinProtection(t *testing.T) {
	env := newTestEnv(t)
	uuid := testUUID
	base := time.Now().Add(-5 * time.Minute)
	env.writeFile(t, uuid, "2026-12-31T10-00-00", pairRecords(uuid, base, "原始问题", "回答"), base)

	statePath := filepath.Join(env.codexHome, "state_1.sqlite")
	sdb, err := sql.Open("sqlite", statePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sdb.Exec(`CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, name TEXT, title TEXT, is_pinned INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if _, err := sdb.Exec(`INSERT INTO threads(id,rollout_path,name,title,is_pinned) VALUES(?,?,?,?,1)`,
		uuid, filepath.Join(env.sessionsDir, "2026", "12", "31", rolloutName(uuid, "2026-12-31T10-00-00")), "状态名", "状态标题"); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	id := ProviderCodex + ":" + uuid
	if title := env.mustString(t, `SELECT title FROM mw_agent_session WHERE id=?`, id); title != "状态名" {
		t.Fatalf("state name should win: %q", title)
	}
	if n := env.mustInt(t, `SELECT pinned FROM mw_agent_session WHERE id=?`, id); n != 1 {
		t.Fatal("should follow source pin")
	}

	// 手动置顶 + 手动改名（保留 title_source）。
	if _, err := env.db.Exec(`UPDATE mw_agent_session SET pin_manual=1,pinned=1,title='手动名',title_manual=1 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := sdb.Exec(`UPDATE threads SET is_pinned=0 WHERE id=?`, uuid); err != nil {
		t.Fatal(err)
	}
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.mustInt(t, `SELECT pinned FROM mw_agent_session WHERE id=?`, id); n != 1 {
		t.Fatal("manual pin must be protected")
	}
	if n := env.mustInt(t, `SELECT source_pinned FROM mw_agent_session WHERE id=?`, id); n != 0 {
		t.Fatal("source_pinned should track state DB")
	}
	if title := env.mustString(t, `SELECT title FROM mw_agent_session WHERE id=?`, id); title != "手动名" {
		t.Fatalf("manual title should survive unchanged upstream: %q", title)
	}

	// 上游状态库改名：title_source 变化后覆盖手动名。
	if _, err := sdb.Exec(`UPDATE threads SET name='上游新名' WHERE id=?`, uuid); err != nil {
		t.Fatal(err)
	}
	if _, err := env.c.SyncAll(ctx); err != nil {
		t.Fatal(err)
	}
	if title := env.mustString(t, `SELECT title FROM mw_agent_session WHERE id=?`, id); title != "上游新名" {
		t.Fatalf("upstream rename should win: %q", title)
	}
	_ = sdb.Close()
}

func TestDisabledSwitches(t *testing.T) {
	env := newTestEnv(t)
	ctx := context.Background()
	if _, err := env.db.Exec(`INSERT INTO mw_setting(key,value) VALUES(?,?)`, EnabledKey, "0"); err != nil {
		t.Fatal(err)
	}
	_, err := env.c.SyncAll(ctx)
	var disabled *DisabledError
	if err == nil || !asDisabled(err, &disabled) {
		t.Fatalf("expected DisabledError, got %v", err)
	}

	if _, err := env.db.Exec(`UPDATE mw_setting SET value='1' WHERE key=?`, EnabledKey); err != nil {
		t.Fatal(err)
	}
	if _, err := env.db.Exec(`INSERT INTO mw_setting(key,value) VALUES(?,?)`, MobileEnabledKey, "0"); err != nil {
		t.Fatal(err)
	}
	_, err = env.c.SyncAll(ctx)
	if err == nil || !asDisabled(err, &disabled) {
		t.Fatalf("mobile switch off should disable sync, got %v", err)
	}
}

func asDisabled(err error, target **DisabledError) bool {
	for err != nil {
		if d, ok := err.(*DisabledError); ok {
			*target = d
			return true
		}
		type unwrapper interface{ Unwrap() error }
		u, ok := err.(unwrapper)
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

func TestSyncSessionTargetedAndDebounce(t *testing.T) {
	env := newTestEnv(t)
	u1 := "01a2c6c1-d386-7202-a68e-a7cbcbab4e01"
	u2 := "01a2c6c1-d386-7202-a68e-a7cbcbab4e02"
	base := time.Now().Add(-3 * time.Minute)
	env.writeFile(t, u1, "2026-12-31T10-00-00", pairRecords(u1, base, "一", "一答"), base)
	env.writeFile(t, u2, "2026-12-31T10-01-00", pairRecords(u2, base, "二", "二答"), base)
	ctx := context.Background()

	res, err := env.c.SyncSession(ctx, ProviderCodex+":"+u1, false)
	if err != nil {
		t.Fatal(err)
	}
	if res["syncedCount"].(int) != 1 {
		t.Fatalf("targeted sync should import only u1: %#v", res)
	}
	if n := env.mustInt(t, `SELECT COUNT(*) FROM mw_agent_session`); n != 1 {
		t.Fatalf("only target imported, got %d sessions", n)
	}

	res2, err := env.c.SyncSession(ctx, ProviderCodex+":"+u1, false)
	if err != nil {
		t.Fatal(err)
	}
	if skipped, _ := res2["skipped"].(bool); !skipped || res2["reason"] != "debounced" {
		t.Fatalf("second call within debounce window should be debounced: %#v", res2)
	}

	res3, err := env.c.SyncSession(ctx, ProviderCodex+":"+u1, true)
	if err != nil {
		t.Fatal(err)
	}
	if res3["reason"] == "debounced" {
		t.Fatalf("force must bypass debounce: %#v", res3)
	}
	if res3["syncedCount"].(int) != 0 || res3["skipped"].(int) < 1 {
		t.Fatalf("force call should run and hit signature skip: %#v", res3)
	}

	res4, err := env.c.SyncSession(ctx, ProviderCodex+":missing", true)
	if err != nil {
		t.Fatal(err)
	}
	if res4["reason"] != "no_rollout_file" {
		t.Fatalf("unknown thread without rollout should report no_rollout_file: %#v", res4)
	}
}
