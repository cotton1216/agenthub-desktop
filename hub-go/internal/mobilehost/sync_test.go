package mobilehost

import (
	"context"
	"sync"
	"testing"
)

type fakeSyncer struct {
	mu      sync.Mutex
	all     int
	targets []string
	forces  []bool
	allErr  error
	sessErr error
}

func (f *fakeSyncer) SyncAll(_ context.Context) (map[string]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.all++
	if f.allErr != nil {
		return nil, f.allErr
	}
	return map[string]any{"syncedCount": 1, "syncedIds": []string{"codex:c1"}}, nil
}

func (f *fakeSyncer) SyncSession(_ context.Context, sessionID string, force bool) (map[string]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.targets = append(f.targets, sessionID)
	f.forces = append(f.forces, force)
	if f.sessErr != nil {
		return nil, f.sessErr
	}
	return map[string]any{"synced": true, "syncedCount": 1}, nil
}

func TestSyncAllRPCCallsCollector(t *testing.T) {
	svc, _, _ := newTestService(t)
	fake := &fakeSyncer{}
	svc.Syncer = fake
	ctx := context.Background()

	raw, err := svc.Call(ctx, "mwAgentSessionsSync", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	data := raw.(map[string]any)
	if data["ok"] != true || data["synced"] != true {
		t.Fatalf("unexpected sync response: %#v", data)
	}
	if fake.all != 1 {
		t.Fatalf("SyncAll calls=%d", fake.all)
	}

	// 未装配采集器时必须明确报错，不能再假成功。
	svc2, _, _ := newTestService(t)
	_, err = svc2.Call(ctx, "mwAgentSessionsSync", map[string]any{})
	var rpcErr *RPCError
	if !asRPCError(err, &rpcErr) || rpcErr.Code != -32003 {
		t.Fatalf("expected -32003 not-ready, got %v", err)
	}
}

func TestDetailRefreshTriggersTargetedSyncAndAnchorRewrite(t *testing.T) {
	svc, store, _ := newTestService(t)
	fake := &fakeSyncer{}
	svc.Syncer = fake
	ctx := context.Background()

	if _, err := store.AppendMessage(ctx, "codex:c1", "user", "你好", "ext-u1", "chat", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppendMessage(ctx, "codex:c1", "assistant", "在的", "ext-a1", "chat", nil); err != nil {
		t.Fatal(err)
	}

	// 1) refresh=true + 错误 anchor：触发定向同步，且判定历史被重写，回退全量。
	raw, err := svc.Call(ctx, "mwAgentSession", map[string]any{
		"id": "codex:c1", "fromSeq": 2, "includeTools": true,
		"anchorExternalId": "stale-anchor", "refresh": true,
	})
	if err != nil {
		t.Fatal(err)
	}
	detail := raw.(map[string]any)
	if detail["historyRewritten"] != true || detail["incremental"] != false {
		t.Fatalf("expected full fallback after anchor mismatch: %#v", detail)
	}
	if msgs := detail["messages"].([]map[string]any); len(msgs) != 2 {
		t.Fatalf("expected 2 full messages, got %d", len(msgs))
	}
	if blocks, ok := detail["toolBlocks"].([]map[string]any); !ok || len(blocks) != 0 {
		t.Fatalf("includeTools should expose empty toolBlocks array: %#v", detail["toolBlocks"])
	}
	fake.mu.Lock()
	if len(fake.targets) != 1 || fake.targets[0] != "codex:c1" || fake.forces[0] {
		fake.mu.Unlock()
		t.Fatalf("targeted sync not invoked as expected: %#v %#v", fake.targets, fake.forces)
	}
	fake.mu.Unlock()

	// 2) 正确 anchor：增量只回 seq>=2。
	raw, err = svc.Call(ctx, "mwAgentSession", map[string]any{
		"id": "codex:c1", "fromSeq": 2, "anchorExternalId": "ext-a1",
	})
	if err != nil {
		t.Fatal(err)
	}
	detail = raw.(map[string]any)
	if detail["historyRewritten"] != false || detail["incremental"] != true {
		t.Fatalf("expected incremental page: %#v", detail)
	}
	if msgs := detail["messages"].([]map[string]any); len(msgs) != 1 || msgs[0]["seq"].(int64) != 2 {
		t.Fatalf("expected only seq 2, got %#v", detail["messages"])
	}

	// 3) forceRefresh 透传 force=true。
	if _, err := svc.Call(ctx, "mwAgentSession", map[string]any{
		"id": "codex:c1", "refresh": true, "forceRefresh": true,
	}); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	if len(fake.forces) != 2 || !fake.forces[1] {
		fake.mu.Unlock()
		t.Fatalf("forceRefresh should force sync: %#v", fake.forces)
	}
	fake.mu.Unlock()

	// 4) 工具块以 camelCase 输出。
	if _, err := store.WriteDB().ExecContext(ctx,
		`INSERT INTO mw_agent_tool_block(session,seq,block_type,call_id,name,content,is_error,at)
		 VALUES('codex:c1',1,'tool-call','call-1','shell','ls',0,123)`); err != nil {
		t.Fatal(err)
	}
	raw, err = svc.Call(ctx, "mwAgentSession", map[string]any{
		"id": "codex:c1", "includeTools": true,
	})
	if err != nil {
		t.Fatal(err)
	}
	blocks := raw.(map[string]any)["toolBlocks"].([]map[string]any)
	if len(blocks) != 1 {
		t.Fatalf("expected one tool block, got %#v", blocks)
	}
	b := blocks[0]
	if b["blockType"] != "tool-call" || b["name"] != "shell" || b["content"] != "ls" || b["isError"] != false || b["callId"] != "call-1" {
		t.Fatalf("bad tool block shape: %#v", b)
	}
}

func TestToggleWritesBothSyncKeys(t *testing.T) {
	svc, store, _ := newTestService(t)
	ctx := context.Background()

	if _, err := svc.Call(ctx, "mwAgentSessionsToggle", map[string]any{"enabled": true}); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"agent_sync:codex:enabled", "agent_sessions_enabled"} {
		var v string
		if err := store.WriteDB().QueryRowContext(ctx, `SELECT value FROM mw_setting WHERE key=?`, key).Scan(&v); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		if v != "1" {
			t.Fatalf("%s=%q want 1", key, v)
		}
	}

	if _, err := svc.Call(ctx, "mwAgentSessionsToggle", map[string]any{"enabled": false}); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"agent_sync:codex:enabled", "agent_sessions_enabled"} {
		var v string
		if err := store.WriteDB().QueryRowContext(ctx, `SELECT value FROM mw_setting WHERE key=?`, key).Scan(&v); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		if v != "0" {
			t.Fatalf("%s=%q want 0", key, v)
		}
	}
}

func TestDetailRefreshOnlyTargetsCodex(t *testing.T) {
	svc, _, _ := newTestService(t)
	fake := &fakeSyncer{}
	svc.Syncer = fake
	ctx := context.Background()

	if _, err := svc.Call(ctx, "mwAgentSession", map[string]any{
		"id": "ruyi:r1", "refresh": true,
	}); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.targets) != 0 {
		t.Fatalf("ruyi refresh must not invoke codex collector: %#v", fake.targets)
	}
}
