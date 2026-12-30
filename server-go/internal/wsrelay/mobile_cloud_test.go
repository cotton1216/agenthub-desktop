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
	if data["cloudSessionsMerged"].(float64) != 1 || cloud.listCalls != 1 {
		t.Fatalf("merge metadata/calls wrong: %v calls=%d", data, cloud.listCalls)
	}
	if cloud.lastDevice != testDeviceID {
		t.Fatalf("cloud query not scoped to host device: %s", cloud.lastDevice)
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
