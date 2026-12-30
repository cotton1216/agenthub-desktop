package wsrelay

import (
	"testing"

	"github.com/cotton1216/compere-desktop/server-go/internal/store"
)

type fakeMobileCloudStore struct {
	account      string
	sessions     []store.Session
	messages     *store.MessagesResult
	listCalls    int
	messageCalls int
	lastDevice   string
	lastOrigin   string
}

func (f *fakeMobileCloudStore) AccountIDForDevice(deviceID string) (string, error) {
	f.lastDevice = deviceID
	return f.account, nil
}

func (f *fakeMobileCloudStore) ListSessions(_, _, _, deviceID string, _, _ int64) (*store.SessionListResult, error) {
	f.listCalls++
	f.lastDevice = deviceID
	return &store.SessionListResult{Sessions: f.sessions, Total: int64(len(f.sessions))}, nil
}

func (f *fakeMobileCloudStore) GetMessages(_, deviceID, originID string, _, _ int64) (*store.MessagesResult, error) {
	f.messageCalls++
	f.lastDevice = deviceID
	f.lastOrigin = originID
	return f.messages, nil
}

func TestMobileCloudListMergesMissingSessionAfterHostRPC(t *testing.T) {
	base, hub := newTestHub(t, "k")
	cloud := &fakeMobileCloudStore{
		account: "oymy",
		sessions: []store.Session{
			{
				OriginID: "codex:cloud-258", AgentType: "codex", Title: "ADP｜项目统筹",
				UpdatedAt: 200, MessageCount: 258, Preview: "258 条云端消息",
			},
			{
				OriginID: "codex:local", AgentType: "codex", Title: "本地已有",
				UpdatedAt: 190, MessageCount: 10,
			},
		},
	}
	hub.SetMobileCloudStore(cloud)

	host := authHost(t, base, "k")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	open, _ := readMsg(t, host)
	connID, _ := open["connId"].(string)
	sendJSON(t, mobile, map[string]any{"type": "hello"})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "hello-ok", "deviceId": testDeviceID},
	})
	_, _ = readMsg(t, mobile)

	sendJSON(t, mobile, map[string]any{
		"type": "rpc", "id": float64(1), "method": "mwAgentSessions",
		"params": map[string]any{"agentType": "codex", "hideEmpty": true},
	})
	hostReq, err := readMsg(t, host)
	if err != nil || hostReq["type"] != "tun-msg" {
		t.Fatalf("host rpc: %v %v", hostReq, err)
	}
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{
			"type": "rpc-res", "id": float64(1),
			"data": map[string]any{"sessions": []any{
				map[string]any{"id": "codex:local", "title": "本地已有", "updated_at": float64(100)},
			}},
		},
	})

	res, err := readMsg(t, mobile)
	if err != nil {
		t.Fatalf("mobile rpc-res: %v", err)
	}
	if res["type"] != "rpc-res" || res["id"].(float64) != 1 {
		t.Fatalf("bad rpc envelope: %v", res)
	}
	data, _ := res["data"].(map[string]any)
	rows, _ := data["sessions"].([]any)
	if len(rows) != 2 {
		t.Fatalf("expected local + one cloud-only row, got %d: %v", len(rows), data)
	}
	first, _ := rows[0].(map[string]any)
	if first["id"] != "codex:cloud-258" || first["cloudOnly"] != true {
		t.Fatalf("cloud session should be sorted first and marked: %v", first)
	}
	if data["cloudSessionsMerged"].(float64) != 1 || data["cloudSessionsAdded"].(float64) != 1 || data["cloudSessionsUpdated"].(float64) != 1 || cloud.listCalls != 1 {
		t.Fatalf("merge metadata/calls wrong: %v calls=%d", data, cloud.listCalls)
	}
	local, _ := rows[1].(map[string]any)
	if local["message_count"].(float64) != 10 || local["updated_at"].(float64) != 190 || local["cloudSynced"] != true {
		t.Fatalf("existing host row should receive newer cloud metadata: %v", local)
	}
	if cloud.lastDevice != testDeviceID {
		t.Fatalf("cloud query not scoped to host device: %s", cloud.lastDevice)
	}
}

func TestMobileCloudListUpdatesExistingHostRow(t *testing.T) {
	base, hub := newTestHub(t, "k")
	cloud := &fakeMobileCloudStore{
		account: "oymy",
		sessions: []store.Session{{
			OriginID: "codex:c6c1", AgentType: "codex", Title: "ADP｜总统筹（接管）",
			UpdatedAt: 200, MessageCount: 69, Preview: "云端最新摘要", Pinned: true, LastReadSeq: 69,
		}},
	}
	hub.SetMobileCloudStore(cloud)

	host := authHost(t, base, "k")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	open, _ := readMsg(t, host)
	connID, _ := open["connId"].(string)
	sendJSON(t, mobile, map[string]any{"type": "hello"})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "hello-ok", "deviceId": testDeviceID},
	})
	_, _ = readMsg(t, mobile)

	sendJSON(t, mobile, map[string]any{
		"type": "rpc", "id": float64(4), "method": "mwAgentSessions",
		"params": map[string]any{"agentType": "codex"},
	})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{
			"type": "rpc-res", "id": float64(4),
			"data": map[string]any{"sessions": []any{
				map[string]any{
					"id": "codex:c6c1", "title": "旧标题", "updated_at": float64(100),
					"message_count": float64(47), "preview": "旧摘要", "pinned": false,
				},
			}},
		},
	})

	res, err := readMsg(t, mobile)
	if err != nil {
		t.Fatalf("mobile list: %v", err)
	}
	data, _ := res["data"].(map[string]any)
	rows, _ := data["sessions"].([]any)
	if len(rows) != 1 {
		t.Fatalf("existing session must not be duplicated: %v", rows)
	}
	row, _ := rows[0].(map[string]any)
	if row["message_count"].(float64) != 69 || row["preview"] != "云端最新摘要" || row["pinned"] != true || row["last_read_seq"].(float64) != 69 {
		t.Fatalf("cloud metadata was not merged into host row: %v", row)
	}
	if row["title"] != "旧标题" {
		t.Fatalf("local title should win over cloud title: %v", row)
	}
	if data["cloudSessionsAdded"].(float64) != 0 || data["cloudSessionsUpdated"].(float64) != 1 {
		t.Fatalf("bad update metadata: %v", data)
	}
}

func TestMobileCloudDetailMergesMissingMessagesIntoHostData(t *testing.T) {
	base, hub := newTestHub(t, "k")
	cloud := &fakeMobileCloudStore{
		account: "oymy",
		messages: &store.MessagesResult{
			Session: &store.Session{
				OriginID: "codex:c6c1", AgentType: "codex", Title: "ADP｜总统筹（接管）",
				UpdatedAt: 200, MessageCount: 3,
			},
			Messages: []store.Message{
				{Seq: 1, Role: "user", Body: "第一条", ExternalID: "m1", At: 100},
				{Seq: 2, Role: "assistant", Body: "第二条", ExternalID: "m2", At: 101},
				{Seq: 3, Role: "assistant", Body: "云端补齐的第三条", ExternalID: "m3", At: 102},
			},
			MaxSeq: 3,
		},
	}
	hub.SetMobileCloudStore(cloud)

	host := authHost(t, base, "k")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	open, _ := readMsg(t, host)
	connID, _ := open["connId"].(string)
	sendJSON(t, mobile, map[string]any{"type": "hello"})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "hello-ok", "deviceId": testDeviceID},
	})
	_, _ = readMsg(t, mobile)

	sendJSON(t, mobile, map[string]any{
		"type": "rpc", "id": float64(5), "method": "mwAgentSession",
		"params": map[string]any{"id": "codex:c6c1"},
	})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{
			"type": "rpc-res", "id": float64(5),
			"data": map[string]any{
				"session": map[string]any{"id": "codex:c6c1", "title": "ADP｜总统筹（接管）", "message_count": float64(2)},
				"messages": []any{
					map[string]any{"seq": float64(1), "role": "user", "body": "第一条", "external_id": "m1"},
					map[string]any{"seq": float64(2), "role": "assistant", "body": "第二条", "external_id": "m2"},
				},
				"totalMessages": float64(2), "maxSeq": float64(2), "minSeq": float64(1),
			},
		},
	})

	res, err := readMsg(t, mobile)
	if err != nil {
		t.Fatalf("mobile detail merge: %v", err)
	}
	data, _ := res["data"].(map[string]any)
	messages, _ := data["messages"].([]any)
	if len(messages) != 3 || data["totalMessages"].(float64) != 3 || data["maxSeq"].(float64) != 3 {
		t.Fatalf("missing cloud messages were not merged: %v", data)
	}
	third, _ := messages[2].(map[string]any)
	if third["seq"].(float64) != 3 || third["body"] != "云端补齐的第三条" {
		t.Fatalf("bad appended message: %v", third)
	}
	if data["cloudOnly"] != nil || data["cloudMerged"] != true || data["cloudMessagesAdded"].(float64) != 1 {
		t.Fatalf("expected in-place merge rather than cloud-only replacement: %v", data)
	}
}

func TestMobileCloudDetailFallbackOnHost404(t *testing.T) {
	base, hub := newTestHub(t, "k")
	cloud := &fakeMobileCloudStore{
		account: "oymy",
		messages: &store.MessagesResult{
			Session: &store.Session{
				OriginID: "codex:cloud-258", AgentType: "codex", Title: "ADP｜项目统筹",
				UpdatedAt: 200, MessageCount: 2,
			},
			Messages: []store.Message{
				{Seq: 1, Role: "user", Body: "项目统筹", At: 100},
				{Seq: 2, Role: "assistant", Body: "收到", At: 101},
			},
			MaxSeq: 2,
		},
	}
	hub.SetMobileCloudStore(cloud)

	host := authHost(t, base, "k")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	open, _ := readMsg(t, host)
	connID, _ := open["connId"].(string)
	sendJSON(t, mobile, map[string]any{"type": "hello"})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "hello-ok", "deviceId": testDeviceID},
	})
	_, _ = readMsg(t, mobile)

	sendJSON(t, mobile, map[string]any{
		"type": "rpc", "id": float64(2), "method": "mwAgentSession",
		"params": map[string]any{"id": "codex:cloud-258"},
	})
	_, _ = readMsg(t, host)
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{
			"type": "rpc-res", "id": float64(2), "status": float64(404),
			"error": "Agent 会话不存在或已清空",
		},
	})

	res, err := readMsg(t, mobile)
	if err != nil {
		t.Fatalf("mobile detail: %v", err)
	}
	data, _ := res["data"].(map[string]any)
	if data == nil {
		t.Fatalf("expected cloud fallback data, got %v", res)
	}
	messages, _ := data["messages"].([]any)
	if len(messages) != 2 || data["incremental"] != false || data["cloudOnly"] != true {
		t.Fatalf("bad fallback detail: %v", data)
	}
	session, _ := data["session"].(map[string]any)
	if session["id"] != "codex:cloud-258" || session["title"] != "ADP｜项目统筹" {
		t.Fatalf("bad fallback session: %v", session)
	}
	if cloud.messageCalls != 1 || cloud.lastOrigin != "codex:cloud-258" {
		t.Fatalf("cloud messages not queried correctly: %d %s", cloud.messageCalls, cloud.lastOrigin)
	}
}

func TestMobileCloudRPCNotServedBeforeHostAuth(t *testing.T) {
	base, hub := newTestHub(t, "k")
	cloud := &fakeMobileCloudStore{account: "oymy"}
	hub.SetMobileCloudStore(cloud)

	host := authHost(t, base, "k")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	open, _ := readMsg(t, host)
	connID, _ := open["connId"].(string)

	sendJSON(t, mobile, map[string]any{
		"type": "rpc", "id": float64(3), "method": "mwAgentSessions", "params": map[string]any{},
	})
	hostReq, err := readMsg(t, host)
	if err != nil || hostReq["type"] != "tun-msg" {
		t.Fatalf("rpc should still be forwarded before auth: %v %v", hostReq, err)
	}
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "rpc-res", "id": float64(3), "status": float64(401), "error": "未认证"},
	})
	res, err := readMsg(t, mobile)
	if err != nil || res["status"].(float64) != 401 {
		t.Fatalf("expected host 401 passthrough: %v %v", res, err)
	}
	if cloud.listCalls != 0 {
		t.Fatal("cloud store must not be queried before host authentication")
	}
}
