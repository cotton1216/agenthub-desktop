package mobilehost

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
	_ "modernc.org/sqlite"
)

type fakeRuyi struct {
	mu        sync.Mutex
	lastText  string
	lastExt   string
	created   int
	cancelled []string
}

func (f *fakeRuyi) Run(_ context.Context, sessionID, externalID, workdir, text string, _ bool) (*TurnResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastText = text
	f.lastExt = externalID
	return &TurnResult{SessionID: externalID, Text: "上海晴，4℃", ToolCalls: []string{"mcp__ap_test__get_weather"}, StopReason: "end_turn"}, nil
}

func (f *fakeRuyi) CreateSession(_ context.Context, _ string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created++
	return "ruyi-real-1", nil
}

func (f *fakeRuyi) Cancel(sessionID string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancelled = append(f.cancelled, sessionID)
	return true
}

type fakeCodexRunner struct {
	mu  sync.Mutex
	req runner.Request
	res *runner.Result
	err error
}

func (f *fakeCodexRunner) Run(_ context.Context, req runner.Request, _ runner.CodexExecutor) (*runner.Result, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.req = req
	if f.err != nil {
		return nil, f.err
	}
	if f.res != nil {
		return f.res, nil
	}
	return &runner.Result{
		ParentThreadID:    req.ThreadID,
		ExecutionThreadID: req.ThreadID,
		Text:              "已写回原线程",
		WritebackStatus:   "written",
	}, nil
}

func newTestService(t *testing.T) (*Service, *Store, *fakeRuyi) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "agenthub.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	schema := `
CREATE TABLE mw_agent_session(
 id TEXT PRIMARY KEY, provider TEXT NOT NULL, external_id TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT,
 model_provider TEXT, originator TEXT, cli_version TEXT, source_path TEXT NOT NULL,
 source_mtime INTEGER NOT NULL, source_size INTEGER NOT NULL, started_at INTEGER, updated_at INTEGER,
 message_count INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL, agent_type TEXT NOT NULL DEFAULT 'codex',
 pinned INTEGER NOT NULL DEFAULT 0, pin_manual INTEGER NOT NULL DEFAULT 0, source_pinned INTEGER NOT NULL DEFAULT 0,
 last_read_seq INTEGER NOT NULL DEFAULT 0, source_signature TEXT NOT NULL DEFAULT '',
 title_manual INTEGER NOT NULL DEFAULT 0, title_source TEXT NOT NULL DEFAULT ''
);
CREATE TABLE mw_agent_message(
 id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, seq INTEGER, role TEXT,
 body TEXT, at INTEGER, external_id TEXT, kind TEXT, meta TEXT
);
CREATE TABLE mw_agent_tool_block(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, seq INTEGER, block_type TEXT, call_id TEXT, name TEXT, content TEXT, is_error INTEGER, at INTEGER);
CREATE TABLE mw_setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO mw_agent_session(id,provider,external_id,title,cwd,source_path,source_mtime,source_size,agent_type,pinned,last_read_seq,message_count,started_at,updated_at,synced_at,title_manual)
VALUES('ruyi:r1','ruyi','r1','如意测试','/tmp','/tmp/r1.jsonl',1,1,'ruyi',0,0,0,1,1,1,0);
INSERT INTO mw_agent_session(id,provider,external_id,title,cwd,source_path,source_mtime,source_size,agent_type,pinned,last_read_seq,message_count,started_at,updated_at,synced_at,title_manual)
VALUES('codex:c1','codex','c1','ADP｜总统筹','/tmp','/tmp/c1.jsonl',1,1,'codex',1,0,0,1,2,1,0);`
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	access := &AccessConfig{
		DeviceID:     "device-1",
		DeviceSecret: strings.Repeat("s", 43),
		now:          time.Now,
		Devices: []Device{{
			ID: "phone-1", Name: "Pixel", TokenHash: hashToken("token-12345678901234567890123456789012"),
		}},
	}
	ruyi := &fakeRuyi{}
	svc := NewService(store, access, ruyi, nil, nil)
	return svc, store, ruyi
}

func TestListAndDetailLegacySessions(t *testing.T) {
	svc, _, _ := newTestService(t)
	ctx := context.Background()
	raw, err := svc.Call(ctx, "mwAgentSessions", map[string]any{"agentType": "all"})
	if err != nil {
		t.Fatal(err)
	}
	list := raw.(map[string]any)
	sessions := list["sessions"].([]map[string]any)
	if len(sessions) != 2 {
		t.Fatalf("expected 2 sessions, got %d: %#v", len(sessions), list)
	}
	if sessions[0]["id"] != "codex:c1" || sessions[0]["pinned"] != true {
		t.Fatalf("pinned session should sort first: %#v", sessions[0])
	}

	raw, err = svc.Call(ctx, "mwAgentSession", map[string]any{"id": "codex:c1"})
	if err != nil {
		t.Fatal(err)
	}
	detail := raw.(map[string]any)
	session := detail["session"].(map[string]any)
	if session["title"] != "ADP｜总统筹" {
		t.Fatalf("unexpected title: %#v", session)
	}
}

func TestCreateRuyiSessionMatchesLegacyNotNullSchema(t *testing.T) {
	svc, store, ruyi := newTestService(t)
	ctx := context.Background()
	raw, err := svc.Call(ctx, "mwAgentSessionCreate", map[string]any{
		"agentType": "ruyi",
		"title":     "手机新建如意",
		"workdir":   "/tmp",
	})
	if err != nil {
		t.Fatal(err)
	}
	created := raw.(map[string]any)["session"].(map[string]any)
	if created["id"] != "ruyi:ruyi-real-1" || created["provider"] != "ruyi" {
		t.Fatalf("unexpected created session: %#v", created)
	}
	if ruyi.created != 1 {
		t.Fatalf("expected one ACP create, got %d", ruyi.created)
	}
	if err := store.UpdateExternalID(ctx, "ruyi:ruyi-real-1", "ruyi-real-2"); err != nil {
		t.Fatal(err)
	}
	row, err := store.queryOne(ctx, `SELECT provider, external_id FROM mw_agent_session WHERE id=?`, "ruyi:ruyi-real-1")
	if err != nil {
		t.Fatal(err)
	}
	if row["provider"] != "ruyi" || row["external_id"] != "ruyi-real-2" {
		t.Fatalf("external id update must not change provider: %#v", row)
	}
}

func TestCodexSendQueuesOriginalThreadAndRequestsWriteback(t *testing.T) {
	svc, store, _ := newTestService(t)
	codex := &fakeCodexRunner{}
	svc.Codex = codex
	svc.NewCodexExec = func(_ context.Context, _ string) (runner.CodexExecutor, func(), error) {
		return nil, func() {}, nil
	}
	ctx := context.Background()
	raw, err := svc.Call(ctx, "mwAgentSessionSend", map[string]any{
		"id":          "codex:c1",
		"body":        "继续总统筹",
		"clientMsgId": "codex-msg-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	result := raw.(map[string]any)
	if result["ok"] != true {
		t.Fatalf("unexpected result: %#v", result)
	}
	codex.mu.Lock()
	req := codex.req
	codex.mu.Unlock()
	if req.ThreadID != "c1" || req.Workdir != "/tmp" || req.Prompt != "继续总统筹" {
		t.Fatalf("unexpected runner request: %#v", req)
	}
	if req.Policy != codexroute.PolicyQueue || req.WaitTimeout != 15000 {
		t.Fatalf("mobile send must use bounded queue policy: %#v", req)
	}
	if req.Writeback == nil || !*req.Writeback {
		t.Fatalf("writeback must be enabled: %#v", req.Writeback)
	}
	var count int
	if err := store.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE session='codex:c1'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected user+assistant rows, got %d", count)
	}
}

func TestRuyiSendPersistsTurnAndDeduplicates(t *testing.T) {
	svc, store, ruyi := newTestService(t)
	ctx := context.Background()
	params := map[string]any{"id": "ruyi:r1", "body": "查天气", "clientMsgId": "msg-1"}
	raw, err := svc.Call(ctx, "mwAgentSessionSend", params)
	if err != nil {
		t.Fatal(err)
	}
	if result := raw.(map[string]any); result["ok"] != true {
		t.Fatalf("unexpected result: %#v", result)
	}
	if ruyi.lastText != "查天气" || ruyi.lastExt != "r1" {
		t.Fatalf("fake ruyi did not receive expected turn: %+v", ruyi)
	}
	var count int
	if err := store.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE session='ruyi:r1'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected user+assistant rows, got %d", count)
	}

	// Retry with same client message must not execute or duplicate.
	raw, err = svc.Call(ctx, "mwAgentSessionSend", params)
	if err != nil {
		t.Fatal(err)
	}
	if result := raw.(map[string]any); result["deduplicated"] != true {
		t.Fatalf("expected dedupe result, got %#v", result)
	}
	if err := store.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE session='ruyi:r1'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("dedupe wrote rows, count=%d", count)
	}
}

func TestTunnelHelloAndRPC(t *testing.T) {
	svc, _, _ := newTestService(t)
	var mu sync.Mutex
	var sent []map[string]any
	ch := make(chan map[string]any, 16)
	tunnel := newTunnel(svc, "conn-1", func(v any) error {
		msg := v.(map[string]any)
		mu.Lock()
		sent = append(sent, msg)
		mu.Unlock()
		ch <- msg
		return nil
	}, func() {})
	tunnel.startAuthTimer()

	tunnel.handleIncoming(map[string]any{"type": "hello", "token": "token-12345678901234567890123456789012"})
	select {
	case msg := <-ch:
		if msg["type"] != "hello-ok" {
			t.Fatalf("expected hello-ok, got %#v", msg)
		}
	case <-time.After(time.Second):
		t.Fatal("missing hello-ok")
	}

	tunnel.handleIncoming(map[string]any{
		"type": "rpc", "id": "r1", "method": "mwAgentSessions", "params": map[string]any{},
	})
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case msg := <-ch:
			if msg["type"] == "rpc-res" && msg["id"] == "r1" {
				data := msg["data"].(map[string]any)
				if len(data["sessions"].([]map[string]any)) != 2 {
					t.Fatalf("unexpected rpc data: %#v", data)
				}
				return
			}
		case <-time.After(20 * time.Millisecond):
		}
	}
	t.Fatal("missing rpc-res")
}

func TestTunnelRejectsBadToken(t *testing.T) {
	svc, _, _ := newTestService(t)
	ch := make(chan map[string]any, 4)
	tunnel := newTunnel(svc, "conn-2", func(v any) error {
		ch <- v.(map[string]any)
		return nil
	}, func() {})
	tunnel.handleIncoming(map[string]any{"type": "hello", "token": "bad"})
	select {
	case msg := <-ch:
		if msg["type"] != "auth-error" {
			t.Fatalf("expected auth-error, got %#v", msg)
		}
	case <-time.After(time.Second):
		t.Fatal("missing auth-error")
	}
}

func TestRPCErrorShape(t *testing.T) {
	svc, _, _ := newTestService(t)
	_, err := svc.Call(context.Background(), "mwUnknown", map[string]any{})
	if err == nil || err.Error() == "" {
		t.Fatal("expected error")
	}
	var rpcErr *RPCError
	if !asRPCError(err, &rpcErr) || rpcErr.Code != -32601 {
		t.Fatalf("unexpected error: %#v", err)
	}
}

func asRPCError(err error, target **RPCError) bool {
	for err != nil {
		if e, ok := err.(*RPCError); ok {
			*target = e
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

func TestAccessPairPersistsTokenHash(t *testing.T) {
	path := filepath.Join(t.TempDir(), "remote-access.json")
	cfg := &AccessConfig{
		DeviceID:     "device-1",
		DeviceSecret: strings.Repeat("s", 43),
		PairCodes:    map[string]PairCode{},
		path:         path,
		now:          time.Now,
	}
	code := "123456"
	cfg.PairCodes[hashToken(code)] = PairCode{ExpiresAt: time.Now().Add(time.Minute).UnixMilli()}
	token, device, err := cfg.PairWithCode(code, "Android")
	if err != nil {
		t.Fatal(err)
	}
	if len(token) < 32 || device.ID == "" {
		t.Fatalf("bad pair result: %#v", device)
	}
	loaded, err := LoadAccess(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := loaded.Authenticate(token); err != nil {
		t.Fatalf("persisted token should authenticate: %v", err)
	}
	raw, _ := json.Marshal(loaded)
	if strings.Contains(string(raw), token) {
		t.Fatal("plaintext token leaked into access config")
	}
}
