package cloudsync

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	_ "modernc.org/sqlite"
)

const testSchema = `
CREATE TABLE mw_agent_session(
 id TEXT PRIMARY KEY, provider TEXT NOT NULL DEFAULT '', external_id TEXT NOT NULL DEFAULT '',
 title TEXT NOT NULL DEFAULT '', cwd TEXT, model_provider TEXT, originator TEXT, cli_version TEXT,
 source_path TEXT NOT NULL DEFAULT '', source_mtime INTEGER NOT NULL DEFAULT 0, source_size INTEGER NOT NULL DEFAULT 0,
 started_at INTEGER, updated_at INTEGER, message_count INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL DEFAULT 0,
 agent_type TEXT NOT NULL DEFAULT 'codex', pinned INTEGER NOT NULL DEFAULT 0, pin_manual INTEGER NOT NULL DEFAULT 0,
 source_pinned INTEGER NOT NULL DEFAULT 0, last_read_seq INTEGER NOT NULL DEFAULT 0, source_signature TEXT NOT NULL DEFAULT '',
 title_manual INTEGER NOT NULL DEFAULT 0, title_source TEXT NOT NULL DEFAULT '');
CREATE TABLE mw_agent_message(
 id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, seq INTEGER, role TEXT NOT NULL,
 body TEXT NOT NULL, at INTEGER, external_id TEXT, kind TEXT NOT NULL DEFAULT 'chat', meta TEXT);
CREATE TABLE mw_setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

type fakeClient struct {
	mu sync.Mutex

	pushes     []*PushRequest
	pushResult *PushResult
	pushErr    error

	changes     *ChangesResponse
	changesErr  error
	changeCalls []int64

	messages map[string]*MessagesResponse
	msgErr   error

	list    *SessionsListResponse
	listErr error

	me *MeResponse
}

func (f *fakeClient) Me(context.Context) (*MeResponse, error) {
	if f.me != nil {
		return f.me, nil
	}
	return &MeResponse{OK: true, AccountID: "acct-1"}, nil
}
func (f *fakeClient) Stats(context.Context) (*StatsResponse, error) {
	return &StatsResponse{OK: true}, nil
}
func (f *fakeClient) Push(_ context.Context, req *PushRequest) (*PushResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pushes = append(f.pushes, req)
	if f.pushErr != nil {
		return nil, f.pushErr
	}
	if f.pushResult != nil {
		return f.pushResult, nil
	}
	n := int64(0)
	for _, s := range req.Sessions {
		n += int64(len(s.Messages))
	}
	return &PushResult{OK: true, SessionsUpserted: int64(len(req.Sessions)), MessagesUpserted: n, ServerTime: 123}, nil
}
func (f *fakeClient) PullChanges(_ context.Context, since int64, _ int) (*ChangesResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.changeCalls = append(f.changeCalls, since)
	if f.changesErr != nil {
		return nil, f.changesErr
	}
	if f.changes != nil {
		return f.changes, nil
	}
	return &ChangesResponse{OK: true, NextCursor: since, HasMore: false}, nil
}
func (f *fakeClient) GetMessages(_ context.Context, deviceID, originID string, _ int64, _ int) (*MessagesResponse, error) {
	if f.msgErr != nil {
		return nil, f.msgErr
	}
	if m, ok := f.messages[deviceID+"\x00"+originID]; ok {
		return m, nil
	}
	return &MessagesResponse{OK: true, Session: nil, Messages: []CloudMessage{}}, nil
}
func (f *fakeClient) ListSessions(context.Context, string, string, string, int, int) (*SessionsListResponse, error) {
	if f.listErr != nil {
		return nil, f.listErr
	}
	if f.list != nil {
		return f.list, nil
	}
	return &SessionsListResponse{OK: true}, nil
}

func newTestEnv(t *testing.T) (*LegacySource, *sql.DB, *fakeClient, *Service) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "agenthub.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(testSchema); err != nil {
		t.Fatal(err)
	}
	src, err := OpenLegacy(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = src.Close(); _ = db.Close() })

	fc := &fakeClient{messages: map[string]*MessagesResponse{}}
	cfg := DefaultConfig()
	cfg.Token = "ahcs_testtoken1234567890abcdef"
	cfg.DeviceID = "dev-test"
	cfg.DeviceName = "Mac-test"
	home := t.TempDir()
	svc := NewService(cfg, fc, src, home, log.New(io.Discard, "", 0))
	return src, db, fc, svc
}

func seedSession(t *testing.T, db *sql.DB, id, agentType, externalID, title, cwd string, updated, msgCount int64, pinned bool, lastRead int64) {
	t.Helper()
	_, err := db.Exec(`INSERT INTO mw_agent_session
(id,external_id,title,cwd,started_at,updated_at,message_count,agent_type,pinned,last_read_seq)
VALUES(?,?,?,?,?,?,?,?,?,?)`,
		id, externalID, title, cwd, updated, updated, msgCount, agentType, boolInt(pinned), lastRead)
	if err != nil {
		t.Fatal(err)
	}
}

func seedMessage(t *testing.T, db *sql.DB, sessionID string, seq int64, role, kind, body string, at int64, meta string) {
	t.Helper()
	_, err := db.Exec(`INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES(?,?,?,?,?,?,?,?)`,
		sessionID, seq, role, body, at, "", kind, nullable(meta))
	if err != nil {
		t.Fatal(err)
	}
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func getSetting(t *testing.T, db *sql.DB, key string) string {
	t.Helper()
	var v string
	err := db.QueryRow(`SELECT value FROM mw_setting WHERE key=?`, key).Scan(&v)
	if err == sql.ErrNoRows {
		return ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPushNewSessionFullSnapshotAndSkipsClean(t *testing.T) {
	src, db, fc, svc := newTestEnv(t)
	seedSession(t, db, "codex:c1", "codex", "ext1", "标题1", "/tmp/wd", 1000, 2, false, 0)
	seedMessage(t, db, "codex:c1", 1, "user", "chat", "你好", 1001, "")
	seedMessage(t, db, "codex:c1", 2, "assistant", "chat", "回复 <secret>"+fakeOpenAIKey+"</secret>", 1002, "")

	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Push.PushedSessions != 1 || res.Push.SkippedClean != 0 {
		t.Fatalf("unexpected push stats: %+v", res.Push)
	}
	if len(fc.pushes) != 1 {
		t.Fatalf("expected 1 batch, got %d", len(fc.pushes))
	}
	req := fc.pushes[0]
	if req.Device.DeviceID != "dev-test" || req.Device.Name != "Mac-test" {
		t.Fatalf("bad device: %+v", req.Device)
	}
	if len(req.Sessions) != 1 {
		t.Fatalf("expected 1 session, got %d", len(req.Sessions))
	}
	ss := req.Sessions[0]
	if ss.OriginID != "codex:c1" || !ss.FullSnapshot || len(ss.Messages) != 2 {
		t.Fatalf("bad session payload: %+v msgs=%d", ss, len(ss.Messages))
	}
	if strings.Contains(ss.Messages[1].Body, fakeOpenAIKey) {
		t.Fatalf("secret not redacted: %q", ss.Messages[1].Body)
	}
	if !strings.Contains(ss.Messages[1].Body, "sk-<REDACTED>") {
		t.Fatalf("expected redacted token, got %q", ss.Messages[1].Body)
	}
	if st := getSetting(t, db, goPushStatePrefix+"codex:c1"); st == "" {
		t.Fatal("push state not persisted")
	} else {
		var ps pushState
		if err := json.Unmarshal([]byte(st), &ps); err != nil || ps.MaxSeq != 2 || ps.PushedCount != 2 {
			t.Fatalf("bad state %s err=%v", st, err)
		}
	}

	// 第二轮：指纹未变，应跳过，不再发请求。
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"}); err != nil {
		t.Fatal(err)
	}
	if len(fc.pushes) != 1 {
		t.Fatalf("expected no new push for clean session, got %d batches", len(fc.pushes))
	}
	_ = src
}

func TestPushIncrementalWindowAfterAppend(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	seedSession(t, db, "codex:big", "codex", "ext", "大会话", "/tmp", 1000, 20, false, 0)
	for i := int64(1); i <= 20; i++ {
		role := "user"
		if i%2 == 0 {
			role = "assistant"
		}
		seedMessage(t, db, "codex:big", i, role, "chat", "msg", 1000+i, "")
	}
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"}); err != nil {
		t.Fatal(err)
	}
	if len(fc.pushes) != 1 || !fc.pushes[0].Sessions[0].FullSnapshot {
		t.Fatalf("first run should be full snapshot")
	}

	// 追加第 21 条并更新会话行，触发脏检查与增量窗口。
	seedMessage(t, db, "codex:big", 21, "user", "chat", "new", 2001, "")
	_, err := db.Exec(`UPDATE mw_agent_session SET updated_at=2002, message_count=21 WHERE id='codex:big'`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"}); err != nil {
		t.Fatal(err)
	}
	if len(fc.pushes) != 2 {
		t.Fatalf("expected second push, batches=%d", len(fc.pushes))
	}
	second := fc.pushes[1].Sessions[0]
	if second.FullSnapshot {
		t.Fatal("second push should be incremental")
	}
	// overlapFrom = max(1, 20-12)=8，故发送 seq 8..21 共 14 条。
	if len(second.Messages) != 14 {
		t.Fatalf("expected 14 overlap messages, got %d (first seq=%d)", len(second.Messages), second.Messages[0].Seq)
	}
	if second.Messages[0].Seq != 8 {
		t.Fatalf("expected first seq 8, got %d", second.Messages[0].Seq)
	}
}

func TestPushBatchingAt15Sessions(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	for i := 0; i < 40; i++ {
		id := "codex:s" + itoa(i)
		seedSession(t, db, id, "codex", "e"+itoa(i), "T"+itoa(i), "/tmp", int64(1000+i), 1, false, 0)
		seedMessage(t, db, id, 1, "user", "chat", "hi", int64(1000+i), "")
	}
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"}); err != nil {
		t.Fatal(err)
	}
	if len(fc.pushes) != 3 {
		t.Fatalf("expected 3 batches (15/15/10), got %d", len(fc.pushes))
	}
	counts := []int{len(fc.pushes[0].Sessions), len(fc.pushes[1].Sessions), len(fc.pushes[2].Sessions)}
	if counts[0] != 15 || counts[1] != 15 || counts[2] != 10 {
		t.Fatalf("bad batch sizes: %v", counts)
	}
}

func TestPushExcludesAutoAndUnsupported(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	seedSession(t, db, "codex:auto1", "codex", "auto:abc", "自动", "/tmp", 1, 1, false, 0)
	seedMessage(t, db, "codex:auto1", 1, "user", "chat", "x", 1, "")
	seedSession(t, db, "weird:x", "weird", "w", "未知类型", "/tmp", 1, 1, false, 0)
	seedMessage(t, db, "weird:x", 1, "user", "chat", "x", 1, "")
	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Push.Candidates != 0 || len(fc.pushes) != 0 {
		t.Fatalf("expected no candidates, got %+v batches=%d", res.Push, len(fc.pushes))
	}
}

func TestPullChangesWritesMirrorAndAdvancesCursor(t *testing.T) {
	src, db, fc, svc := newTestEnv(t)
	_, err := db.Exec(`INSERT INTO mw_setting(key,value) VALUES('cloud_pull_cursor','{"since":100,"updatedAt":1}')`)
	if err != nil {
		t.Fatal(err)
	}
	fc.changes = &ChangesResponse{
		OK: true, NextCursor: 102, HasMore: false,
		Changes: []Change{
			{ChangeID: 101, DeviceID: "dev-other", OriginID: "o1", Rev: 1, At: 1},
			{ChangeID: 102, DeviceID: "dev-other", OriginID: "o2", Rev: 1, At: 2},
		},
	}
	fc.messages["dev-other\x00o1"] = &MessagesResponse{
		OK: true, MaxSeq: 2,
		Session: &CloudSession{DeviceID: "dev-other", OriginID: "o1", Title: "云端会话1", AgentType: "codex", UpdatedAt: 10, Rev: 1},
		Messages: []CloudMessage{
			{Seq: 1, Role: "user", Body: "q1", At: 1},
			{Seq: 2, Role: "assistant", Body: "a1", At: 2},
		},
	}
	fc.messages["dev-other\x00o2"] = &MessagesResponse{
		OK: true, MaxSeq: 1,
		Session:  &CloudSession{DeviceID: "dev-other", OriginID: "o2", Title: "云端会话2", AgentType: "ruyi", UpdatedAt: 11, Rev: 1},
		Messages: []CloudMessage{{Seq: 1, Role: "user", Body: "q2", At: 3}},
	}

	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "pull"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Pull.PulledSessions != 2 || res.Pull.Cursor != 102 {
		t.Fatalf("bad pull stats: %+v", res.Pull)
	}
	if got := getSetting(t, db, pullCursorKey); !strings.Contains(got, `"since":102`) {
		t.Fatalf("cursor not advanced: %s", got)
	}
	var sessCount, msgCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM mw_cloud_session`).Scan(&sessCount); err != nil || sessCount != 2 {
		t.Fatalf("mirror sessions=%d err=%v", sessCount, err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM mw_cloud_message`).Scan(&msgCount); err != nil || msgCount != 3 {
		t.Fatalf("mirror messages=%d err=%v", msgCount, err)
	}
	// 第二轮应使用新游标。
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "pull"}); err != nil {
		t.Fatal(err)
	}
	last := fc.changeCalls[len(fc.changeCalls)-1]
	if last != 102 {
		t.Fatalf("second pull should use since=102, got %d", last)
	}
	_ = src
}

func TestPullCursorExpiredFallbackFull(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	fc.changes = &ChangesResponse{OK: true, CursorExpired: true, NextCursor: 0, HasMore: false}
	// 全量对齐阶段会再以 limit=500 拉一次 changes。
	fc.list = &SessionsListResponse{
		OK: true, Total: 1,
		Sessions: []CloudSession{{DeviceID: "dev-x", OriginID: "f1", Title: "全量", AgentType: "codex", Rev: 1, UpdatedAt: 5}},
	}
	fc.messages["dev-x\x00f1"] = &MessagesResponse{
		OK: true, MaxSeq: 1,
		Session:  &CloudSession{DeviceID: "dev-x", OriginID: "f1", Title: "全量", AgentType: "codex", Rev: 1},
		Messages: []CloudMessage{{Seq: 1, Role: "user", Body: "hi", At: 1}},
	}

	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "pull"})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Pull.FallbackFull || res.Pull.PulledSessions != 1 {
		t.Fatalf("expected fallback pull, got %+v", res.Pull)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM mw_cloud_session WHERE key='dev-x:f1'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("fallback mirror missing: n=%d err=%v", n, err)
	}
}

func TestPullCursorStopsAtUnprocessedChangeAndSkips404(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	_, err := db.Exec(`INSERT INTO mw_setting(key,value) VALUES('cloud_pull_cursor','{"since":100,"updatedAt":1}')`)
	if err != nil {
		t.Fatal(err)
	}
	// 121 条唯一变更，单页返回；处理上限 maxSessions*2=120，第 121 条不应被跳过。
	changes := make([]Change, 0, 121)
	for i := int64(1); i <= 121; i++ {
		changes = append(changes, Change{ChangeID: 100 + i, DeviceID: "d", OriginID: "o" + itoa(int(i)), Rev: 1})
	}
	fc.changes = &ChangesResponse{OK: true, NextCursor: 221, HasMore: false, Changes: changes}
	// 所有目标会话在云端均已删除（404），应标记处理并推进到第 120 条（changeId=220）。
	fc.msgErr = &APIError{Status: 404, Message: "session not found"}

	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "pull"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Pull.PulledSessions != 0 {
		t.Fatalf("404 sessions should not count as stored, got %d", res.Pull.PulledSessions)
	}
	if res.Pull.Cursor != 220 {
		t.Fatalf("safe cursor must stop at first unprocessed change (220), got %d", res.Pull.Cursor)
	}
	if got := getSetting(t, db, pullCursorKey); !strings.Contains(got, `"since":220`) {
		t.Fatalf("persisted cursor should be 220, got %s", got)
	}
}

func TestDryRunDoesNotWrite(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	seedSession(t, db, "codex:d1", "codex", "e", "脏会话", "/tmp", 1, 1, false, 0)
	seedMessage(t, db, "codex:d1", 1, "user", "chat", "hi", 1, "")
	fc.changes = &ChangesResponse{OK: true, NextCursor: 5, HasMore: false, Changes: []Change{{ChangeID: 5, DeviceID: "d", OriginID: "o"}}}

	res, err := svc.RunOnce(context.Background(), RunOptions{Direction: "both", DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if !res.DryRun || res.Push == nil || res.Push.PushedSessions != 1 {
		t.Fatalf("dry run push plan wrong: %+v", res.Push)
	}
	if len(fc.pushes) != 0 {
		t.Fatal("dry run must not POST push")
	}
	if getSetting(t, db, goPushStatePrefix+"codex:d1") != "" {
		t.Fatal("dry run must not write push state")
	}
	if getSetting(t, db, pullCursorKey) != "" {
		t.Fatal("dry run must not write pull cursor")
	}
}

func TestImportedLegacyStateConservativeIncremental(t *testing.T) {
	_, db, fc, svc := newTestEnv(t)
	// 旧 Node 状态：maxSeq=20/pushedCount=20，但当前库里只有 2 条（口径收缩）。
	seedSession(t, db, "codex:imp", "codex", "e", "导入", "/tmp", 1000, 2, false, 0)
	seedMessage(t, db, "codex:imp", 1, "user", "chat", "a", 1, "")
	seedMessage(t, db, "codex:imp", 2, "assistant", "chat", "b", 2, "")
	legacy := `{"quickSig":"[\"different\"]","maxSeq":20,"pushedCount":20,"assetV":2,"assetDone":true,"blocksV":1,"pushedAt":1}`
	if _, err := db.Exec(`INSERT INTO mw_setting(key,value) VALUES(?,?)`, legacyPushStatePrefix+"codex:imp", legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RunOnce(context.Background(), RunOptions{Direction: "push"}); err != nil {
		t.Fatal(err)
	}
	if len(fc.pushes) != 1 {
		t.Fatalf("expected one push, got %d", len(fc.pushes))
	}
	if fc.pushes[0].Sessions[0].FullSnapshot {
		t.Fatal("imported state with count shrink should stay incremental (no destructive full snapshot)")
	}
}

func TestPrepareMessagesFiltersAndDedupes(t *testing.T) {
	rows := []SyncMessage{
		{Seq: 1, Role: "user", Kind: "chat", Body: "u1", At: 1},
		{Seq: 2, Role: "assistant", Kind: "progress", Body: "progress", At: 2},
		{Seq: 3, Role: "system", Kind: "chat", Body: "sys", At: 3},
		{Seq: 4, Role: "assistant", Kind: "chat", Body: "a1", At: 4},
		{Seq: 4, Role: "assistant", Kind: "chat", Body: "a1-dup-last", At: 5},
		{Seq: 5, Role: "user", Kind: "chat", Body: "   ", At: 6, Meta: `{"images":[{"src":"/Users/binny/secret.png"}]}`},
		{Seq: 6, Role: "user", Kind: "chat", Body: "img", At: 7, Meta: `{"images":[{"src":"https://cdn.example/x.png","name":"x.png"}]}`},
	}
	out := prepareMessages(rows, true)
	if len(out) != 3 {
		t.Fatalf("expected 3 messages (u1,a1-dup,img), got %d: %+v", len(out), out)
	}
	if out[1].Body != "a1-dup-last" {
		t.Fatalf("duplicate seq should keep last, got %q", out[1].Body)
	}
	if out[2].Meta == nil || !strings.Contains(string(out[2].Meta), "https://cdn.example/x.png") {
		t.Fatalf("safe image meta missing: %+v", out[2].Meta)
	}
	// 本地路径图片应被清洗掉，且纯空白正文 + 无安全图片的消息被丢弃（seq5 已不在）。
	for _, m := range out {
		if strings.Contains(string(m.Meta), "/Users/binny") {
			t.Fatalf("local path leaked into meta: %s", m.Meta)
		}
	}
}

func TestQuickSigNoHTMLEscapeAndNumericPinned(t *testing.T) {
	cwd := "/tmp"
	updated := 1.0
	row := SyncSession{Title: "a<b>&c", Cwd: &cwd, Preview: "p", UpdatedAt: &updated, MessageCount: 2, Pinned: true, Unread: 3, LastReadSeq: 4}
	sig := quickSigOf(row)
	if strings.Contains(sig, `\u003c`) || !strings.Contains(sig, "<b>&c") {
		t.Fatalf("quickSig should keep raw HTML chars: %s", sig)
	}
	// pinned 必须是数字 1（对齐 Node JSON.stringify 原始整数），不能是 true。
	if !strings.Contains(sig, ",2,1,3,4]") {
		t.Fatalf("pinned should be numeric 1 in sig: %s", sig)
	}
	if strings.Contains(sig, "true") {
		t.Fatalf("sig must not contain boolean true: %s", sig)
	}
}

func TestQuickSigNullCwdAndUpdatedAt(t *testing.T) {
	row := SyncSession{Title: "t", Preview: "p", MessageCount: 0, Pinned: false}
	sig := quickSigOf(row)
	// 位置：title,cwd,preview,updatedAt,messageCount,pinned,unread,lastReadSeq
	if !strings.HasPrefix(sig, `["t",null,"p",null,0,0,0,0]`) {
		t.Fatalf("NULL cwd/updatedAt must serialize as null: %s", sig)
	}
}

func TestPreviewForSyncTruncatesTo80Units(t *testing.T) {
	long := strings.Repeat("中", 100) // 每个 BMP 字符 1 个 UTF-16 码元
	got := previewForSync(long)
	runes := []rune(got)
	if len(runes) != 81 || !strings.HasSuffix(got, "…") {
		t.Fatalf("expected 80 chars + ellipsis (81 runes), got %d runes: %q", len(runes), got)
	}
	short := previewForSync("  hello   world\n")
	if short != "hello world" {
		t.Fatalf("whitespace should collapse and trim: %q", short)
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b []byte
	for i > 0 {
		b = append([]byte{byte('0' + i%10)}, b...)
		i /= 10
	}
	return string(b)
}
