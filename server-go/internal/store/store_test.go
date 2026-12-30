package store

import (
	"errors"
	"path/filepath"
	"testing"
)

// 由 Node 22 crypto.scryptSync('Test12345!', <saltHexString>, 32) 生成，
// 用于证明 Go 移植的密码哈希参数/盐用法与 Node 完全互通。
const nodeScryptVector = "336d62da18faa5624c49fced0458faa0823cafde78e2b169ef6b2e88c8d9c6dd"
const fixedSalt = "0123456789abcdef0123456789abcdef"

func newTestStore(t *testing.T, mutate func(*Config)) (*Store, *int64) {
	t.Helper()
	dir := t.TempDir()
	clock := int64(1_700_000_000_000)
	cfg := Config{
		FilePath: filepath.Join(dir, "cloud-sync.sqlite"),
		BlobDir:  filepath.Join(dir, "blobs"),
		Now:      func() int64 { return clock },
	}
	if mutate != nil {
		mutate(&cfg)
	}
	s, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, &clock
}

func httpStatus(err error) int {
	var he *HTTPError
	if errors.As(err, &he) {
		return he.Status
	}
	return 0
}

func TestPasswordScryptNodeCompat(t *testing.T) {
	stored := "s1:" + fixedSalt + ":" + nodeScryptVector
	if !verifyPassword("Test12345!", stored) {
		t.Fatal("Node 生成的 s1 哈希应能被 Go 校验通过")
	}
	if verifyPassword("wrong-password", stored) {
		t.Fatal("错误密码不应通过")
	}
	// 缺失哈希（用户不存在）也要走 dummy scrypt 且返回 false，不 panic。
	if verifyPassword("anything", "") {
		t.Fatal("空哈希不应通过")
	}
	h, err := hashPassword("Passw0rd!23")
	if err != nil {
		t.Fatal(err)
	}
	if !verifyPassword("Passw0rd!23", h) {
		t.Fatal("Go 生成的哈希应可自校验")
	}
	if len(h) != 3+32+1+64 {
		t.Fatalf("哈希格式长度异常: %d", len(h))
	}
	tok := newToken()
	if len(tok) != 37 || tok[:5] != "ahcs_" {
		t.Fatalf("token 格式异常: len=%d", len(tok))
	}
}

func TestAccountsAndTokens(t *testing.T) {
	s, _ := newTestStore(t, nil)
	acc, err := s.CreateAccount(CreateAccountInput{
		Username: "admin", Password: "Passw0rd!", AccountID: "oymy",
		DisplayName: "管理员", Role: "admin",
	})
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	if acc.Role != "admin" {
		t.Fatalf("role = %s", acc.Role)
	}
	if _, err := s.LoginWithPassword("admin", "bad"); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.LoginWithPassword("admin", "Passw0rd!"); got == nil || got.AccountID != "oymy" {
		t.Fatal("正确密码应登录成功")
	}
	if _, err := s.BootstrapAdmin("oymy", "admin", "Passw0rd!", ""); httpStatus(err) != 409 {
		t.Fatalf("已有管理员时 bootstrap 应 409, got %v", err)
	}

	plain, err := s.IssueToken("oymy", "MacBook", "")
	if err != nil {
		t.Fatal(err)
	}
	auth, err := s.Authenticate(plain)
	if err != nil || auth == nil || auth.AccountID != "oymy" || auth.Role != "admin" {
		t.Fatalf("authenticate: %+v err=%v", auth, err)
	}
	if auth2, _ := s.Authenticate("ahcs_short"); auth2 != nil {
		t.Fatal("过短 token 应拒绝")
	}
	ok, _ := s.RevokeToken(plain)
	if !ok {
		t.Fatal("吊销应返回 true")
	}
	if auth3, _ := s.Authenticate(plain); auth3 != nil {
		t.Fatal("吊销后应鉴权失败")
	}
	tokens, err := s.ListTokens("oymy")
	if err != nil || len(tokens) != 1 || len(tokens[0].TokenPrefix) != 10 {
		t.Fatalf("list tokens: %+v err=%v", tokens, err)
	}

	// 不能降级/停用自己。
	adminRole := "user"
	_, err = s.AdminUpdateAccount(AdminUpdateAccountInput{
		ActorAccountID: "oymy", TargetAccountID: "oymy", Role: &adminRole,
	})
	if httpStatus(err) != 400 {
		t.Fatalf("自降级应 400, got %v", err)
	}
}

func TestPushSyncAndQueries(t *testing.T) {
	s, _ := newTestStore(t, nil)
	account, device := "oymy", "dev-579f"

	// 先上传一个 blob，供产物引用。
	img := []byte("fake-png-bytes-1234567890")
	sha := sha256HexBytes(img)
	if _, err := s.PutBlob(account, sha, "image/png", img); err != nil {
		t.Fatalf("put blob: %v", err)
	}

	meta := `{"k":"v","n":42}`
	blocks := `[{"type":"text","payload":{"text":"在的"}}]`
	push := PushInput{
		Device: PushDevice{DeviceID: device, Name: "小徐的MacBook", Platform: "darwin"},
		Sessions: []PushSession{{
			OriginID: "sess-1", AgentType: "codex", Title: "小通", Cwd: strPtr("/Users/binny/x"),
			Model: "gpt-x", Effort: "high", UpdatedAt: 1700000001000, MessageCount: 2,
			Preview: "你好", Pinned: true, Unread: 3, LastReadSeq: 1, FullSnapshot: true,
			Messages: []PushMessage{
				{Seq: 1, Role: "user", Body: "你好", At: 1700000001000, Meta: raw(meta)},
				{Seq: 2, Role: "assistant", Body: "在的", At: 1700000002000, Blocks: raw(blocks)},
			},
			Artifacts: []PushArtifact{{Sha256: sha, Name: "a.png", Kind: "image", Seq: 2}},
		}},
	}
	res, err := s.PushSessions(account, push)
	if err != nil {
		t.Fatalf("push: %v", err)
	}
	if res.SessionsUpserted != 1 || res.MessagesUpserted != 2 {
		t.Fatalf("unexpected upserts: %+v", res)
	}

	list, err := s.ListSessions(account, "", "", "", 50, 0)
	if err != nil || list.Total != 1 || len(list.Sessions) != 1 {
		t.Fatalf("list: %+v err=%v", list, err)
	}
	got := list.Sessions[0]
	if !got.Pinned || got.ArtifactCount != 1 || got.Cwd == nil || *got.Cwd != "/Users/binny/x" || got.Unread != 3 {
		t.Fatalf("session mapping wrong: %+v", got)
	}
	if search, _ := s.ListSessions(account, "小通", "", "", 50, 0); search.Total != 1 {
		t.Fatal("标题搜索应命中")
	}
	if search, _ := s.ListSessions(account, "你好", "", "", 50, 0); search.Total != 1 {
		t.Fatal("消息正文搜索应命中")
	}
	if search, _ := s.ListSessions(account, "不存在的关键词xyz", "", "", 50, 0); search.Total != 0 {
		t.Fatal("无关关键词不应命中")
	}
	accountForDevice, err := s.AccountIDForDevice(device)
	if err != nil || accountForDevice != account {
		t.Fatalf("AccountIDForDevice = %q, %v; want %q", accountForDevice, err, account)
	}

	msgs, err := s.GetMessages(account, device, "sess-1", 0, 500)
	if err != nil || msgs == nil || len(msgs.Messages) != 2 || msgs.MaxSeq != 2 {
		t.Fatalf("messages: %+v err=%v", msgs, err)
	}
	if msgs.Messages[0].Meta == nil {
		t.Fatal("meta 应被解析")
	}
	if arr, ok := msgs.Messages[1].Blocks.([]any); !ok || len(arr) != 1 {
		t.Fatalf("blocks 应解析为数组: %#v", msgs.Messages[1].Blocks)
	}

	arts, err := s.ListArtifacts(account, "", "", "", "", 100, 0)
	if err != nil || arts.Total != 1 || arts.Artifacts[0].SessionTitle != "小通" {
		t.Fatalf("artifacts: %+v err=%v", arts, err)
	}
	prev, err := s.GetArtifactPreview(account, sha, nil)
	if err != nil || prev == nil || prev.Kind != "binary" {
		t.Fatalf("image preview: %+v err=%v", prev, err)
	}

	ch, err := s.PullChanges(account, 0, 200)
	if err != nil || len(ch.Changes) != 1 || ch.Changes[0].Rev != 1 {
		t.Fatalf("changes: %+v err=%v", ch, err)
	}
	cursor := ch.NextCursor

	// 完全相同的二次推送：不应产生新变更。
	if _, err := s.PushSessions(account, push); err != nil {
		t.Fatal(err)
	}
	ch2, _ := s.PullChanges(account, cursor, 200)
	if len(ch2.Changes) != 0 {
		t.Fatalf("相同推送不应产生变更: %+v", ch2.Changes)
	}

	// 增量新增 seq3：rev+1。
	push2 := PushInput{Device: push.Device, Sessions: []PushSession{{
		OriginID: "sess-1", AgentType: "codex", Title: "小通", Cwd: strPtr("/Users/binny/x"),
		UpdatedAt: 1700000003000, MessageCount: 3, FullSnapshot: false,
		Messages: []PushMessage{{Seq: 3, Role: "user", Body: "继续", At: 1700000003000}},
	}}}
	if _, err := s.PushSessions(account, push2); err != nil {
		t.Fatal(err)
	}
	ch3, _ := s.PullChanges(account, cursor, 200)
	if len(ch3.Changes) != 1 || ch3.Changes[0].Rev != 2 {
		t.Fatalf("增量应产生 rev2: %+v", ch3.Changes)
	}
	if msgs2, _ := s.GetMessages(account, device, "sess-1", 0, 500); len(msgs2.Messages) != 3 {
		t.Fatal("增量后应有 3 条消息")
	}

	// 全量快照只保留 seq1：删除旧消息。
	push3 := PushInput{Device: push.Device, Sessions: []PushSession{{
		OriginID: "sess-1", AgentType: "codex", Title: "小通", Cwd: strPtr("/Users/binny/x"),
		UpdatedAt: 1700000004000, MessageCount: 1, FullSnapshot: true,
		Messages: []PushMessage{{Seq: 1, Role: "user", Body: "你好", At: 1700000001000, Meta: raw(meta)}},
	}}}
	if _, err := s.PushSessions(account, push3); err != nil {
		t.Fatal(err)
	}
	msgs3, _ := s.GetMessages(account, device, "sess-1", 0, 500)
	if len(msgs3.Messages) != 1 || msgs3.MaxSeq != 1 {
		t.Fatalf("全量快照应替换为 1 条: %+v", msgs3.Messages)
	}

	st, err := s.Stats(account)
	if err != nil || st.Sessions != 1 || st.Messages != 1 || st.Artifacts != 1 {
		t.Fatalf("stats: %+v err=%v", st, err)
	}
}

func TestBlobQuotaAndHash(t *testing.T) {
	s, _ := newTestStore(t, func(c *Config) { c.QuotaBytesPerAccount = 100 })
	account := "oymy"
	b1 := []byte("0123456789012345678901234567890123456789012345678901234567890123") // 64
	sha1 := sha256HexBytes(b1)
	if _, err := s.PutBlob(account, sha1, "application/octet-stream", b1); err != nil {
		t.Fatalf("first blob: %v", err)
	}
	bad := []byte("different")
	if _, err := s.PutBlob(account, sha1, "application/octet-stream", bad); httpStatus(err) != 400 {
		t.Fatalf("哈希不一致应 400, got %v", err)
	}
	b2 := []byte("01234567890123456789012345678901234567890123456789012345678901234567890") // 70
	sha2 := sha256HexBytes(b2)
	if _, err := s.PutBlob(account, sha2, "application/octet-stream", b2); httpStatus(err) != 507 {
		t.Fatalf("超配额应 507, got %v", err)
	}
}

func TestSendTaskQueue(t *testing.T) {
	s, clock := newTestStore(t, nil)
	account, device := "oymy", "dev-1"
	push := PushInput{Device: PushDevice{DeviceID: device}, Sessions: []PushSession{
		{OriginID: "sess-codex", AgentType: "codex", Title: "c", FullSnapshot: true,
			Messages: []PushMessage{{Seq: 1, Role: "user", Body: "hi", At: 1}}},
		{OriginID: "sess-wb", AgentType: "workbuddy", Title: "w", FullSnapshot: true,
			Messages: []PushMessage{{Seq: 1, Role: "user", Body: "hi", At: 1}}},
	}}
	if _, err := s.PushSessions(account, push); err != nil {
		t.Fatal(err)
	}

	enq, err := s.EnqueueSendTask(EnqueueSendInput{
		AccountID: account, DeviceID: device, OriginID: "sess-codex",
		Body: "帮我看下", ClientMsgID: "cmid-12345678",
	})
	if err != nil || enq.Deduped || enq.Task.Status != "queued" {
		t.Fatalf("enqueue: %+v err=%v", enq, err)
	}
	dup, _ := s.EnqueueSendTask(EnqueueSendInput{
		AccountID: account, DeviceID: device, OriginID: "sess-codex",
		Body: "帮我看下", ClientMsgID: "cmid-12345678",
	})
	if !dup.Deduped {
		t.Fatal("相同 clientMsgId 应幂等去重")
	}
	if _, err := s.EnqueueSendTask(EnqueueSendInput{
		AccountID: account, DeviceID: device, OriginID: "sess-wb",
		Body: "x", ClientMsgID: "cmid-87654321",
	}); httpStatus(err) != 400 {
		t.Fatalf("workbuddy 应拒绝发信 400, got %v", err)
	}

	claim, err := s.ClaimSendTasks(account, device, 3)
	if err != nil || len(claim.Tasks) != 1 {
		t.Fatalf("claim: %+v err=%v", claim, err)
	}
	if claim2, _ := s.ClaimSendTasks(account, device, 3); len(claim2.Tasks) != 0 {
		t.Fatal("running 任务不应被重复认领")
	}
	comp, err := s.CompleteSendTask(CompleteSendInput{
		AccountID: account, ID: claim.Tasks[0].ID, OK: true, Result: "done",
	})
	if err != nil || comp.Task.Status != "completed" {
		t.Fatalf("complete: %+v err=%v", comp, err)
	}

	// 重排：requeue 后 notBefore +12s，推进时钟再认领。
	enq2, _ := s.EnqueueSendTask(EnqueueSendInput{
		AccountID: account, DeviceID: device, OriginID: "sess-codex",
		Body: "再试", ClientMsgID: "cmid-abcdef12",
	})
	c2, _ := s.ClaimSendTasks(account, device, 3)
	if len(c2.Tasks) != 1 {
		t.Fatal("应认领第二条")
	}
	rq, err := s.CompleteSendTask(CompleteSendInput{
		AccountID: account, ID: c2.Tasks[0].ID, Requeue: true,
	})
	if err != nil || !rq.Requeued {
		t.Fatalf("requeue: %+v err=%v", rq, err)
	}
	*clock += 13000
	c3, _ := s.ClaimSendTasks(account, device, 3)
	if len(c3.Tasks) != 1 || c3.Tasks[0].Attempts != 2 {
		t.Fatalf("延迟后应再次认领且 attempts=2: %+v", c3.Tasks)
	}
	_ = enq2
}

func TestRawLayer(t *testing.T) {
	s, _ := newTestStore(t, nil)
	account := "oymy"
	sid := "raw:codex:abcdef12345678"
	prep, err := s.PrepareRawSources(account, []map[string]any{{
		"sourceId": sid, "agentType": "codex", "format": "jsonl",
		"sourceName": "rollout.jsonl", "eventCount": 2,
	}})
	if err != nil || len(prep.Sources) != 1 || prep.Sources[0].Exists {
		t.Fatalf("prepare: %+v err=%v", prep, err)
	}
	put, err := s.PutRawEvents(account, sid, []map[string]any{
		{"lineNo": 1, "payload": "alpha", "eventKind": "message"},
		{"lineNo": 2, "payload": map[string]any{"x": 1}},
	})
	if err != nil || put.Inserted != 2 {
		t.Fatalf("put events: %+v err=%v", put, err)
	}
	dup, _ := s.PutRawEvents(account, sid, []map[string]any{
		{"lineNo": 1, "payload": "alpha"},
		{"lineNo": 2, "payload": map[string]any{"x": 1}},
	})
	if dup.Inserted != 0 {
		t.Fatal("同 line_no 应幂等忽略")
	}
	list, _ := s.ListRawSources(account, 200)
	if len(list.Sources) != 1 || list.Sources[0].EventCount != 2 || list.Sources[0].SourceName != "rollout.jsonl" {
		t.Fatalf("sources: %+v", list.Sources)
	}
	page1, err := s.GetRawEvents(account, sid, 0, 1)
	if err != nil || len(page1.Events) != 1 || page1.NextAfterLine != 1 || !page1.HasMore {
		t.Fatalf("page1: %+v err=%v", page1, err)
	}
	page2, _ := s.GetRawEvents(account, sid, 1, 10)
	if len(page2.Events) != 1 || page2.Events[0].LineNo != 2 || page2.HasMore {
		t.Fatalf("page2: %+v", page2)
	}
	if _, err := s.PutRawEvents(account, "raw:bad:id", []map[string]any{{"lineNo": 1}}); httpStatus(err) != 400 {
		t.Fatalf("非法 sourceId 应 400, got %v", err)
	}
	if _, err := s.PutRawEvents(account, "raw:codex:zzzzzzzzzzzzzzzz", []map[string]any{{"lineNo": 1}}); httpStatus(err) != 404 {
		t.Fatalf("未注册源应 404, got %v", err)
	}
}

func TestReopenIdempotent(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "cloud-sync.sqlite")
	open := func() *Store {
		s, err := Open(Config{FilePath: path, BlobDir: filepath.Join(dir, "blobs"), Now: func() int64 { return 1 }})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	if _, err := s.CreateAccount(CreateAccountInput{Username: "admin", Password: "Passw0rd!", AccountID: "oymy", Role: "admin"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := open()
	defer s2.Close()
	if got, _ := s2.LoginWithPassword("admin", "Passw0rd!"); got == nil {
		t.Fatal("重开后账号应持久化，且迁移应幂等")
	}
}

func strPtr(s string) *string { return &s }
func raw(s string) []byte     { return []byte(s) }
