package wsrelay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const testDeviceID = "12345678-1234-1234-1234-123456789012"
const testSecret = "0123456789abcdef0123456789abcdef"

func newTestHub(t *testing.T, key string) (string, *Hub) {
	t.Helper()
	hub := NewHub(key, time.Minute, 8<<20, func(string, ...any) {})
	srv := httptest.NewServer(hub)
	t.Cleanup(func() {
		hub.CloseAll()
		srv.Close()
	})
	return strings.Replace(srv.URL, "http://", "ws://", 1), hub
}

func dial(t *testing.T, base, path string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, base+path, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", path, err)
	}
	t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

func sendJSON(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	b, _ := json.Marshal(v)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatalf("write: %v", err)
	}
}

// readMsg 读取一帧 JSON；若对端关闭则返回 CloseError。
func readMsg(t *testing.T, c *websocket.Conn) (map[string]any, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, data, err := c.Read(ctx)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("bad json %q: %v", string(data), err)
	}
	return m, nil
}

func closeCode(t *testing.T, err error) websocket.StatusCode {
	t.Helper()
	var ce websocket.CloseError
	if errors.As(err, &ce) {
		return ce.Code
	}
	t.Fatalf("expected CloseError, got %v", err)
	return 0
}

func authHost(t *testing.T, base, key string) *websocket.Conn {
	t.Helper()
	c := dial(t, base, "/ws/host")
	sendJSON(t, c, map[string]any{
		"type": "host-auth", "deviceId": testDeviceID, "secret": testSecret, "key": key,
	})
	m, err := readMsg(t, c)
	if err != nil || m["type"] != "host-auth-ok" {
		t.Fatalf("host auth: %v %v", m, err)
	}
	return c
}

func TestHostAuthAndTunnel(t *testing.T) {
	base, _ := newTestHub(t, "k")
	host := authHost(t, base, "k")

	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})

	open, err := readMsg(t, host)
	if err != nil || open["type"] != "tun-open" {
		t.Fatalf("host tun-open: %v %v", open, err)
	}
	connID, _ := open["connId"].(string)
	if connID == "" {
		t.Fatal("empty connId")
	}

	// mobile -> host
	sendJSON(t, mobile, map[string]any{"type": "hello", "x": 1})
	msg, err := readMsg(t, host)
	if err != nil || msg["type"] != "tun-msg" {
		t.Fatalf("host tun-msg: %v %v", msg, err)
	}
	if msg["connId"] != connID {
		t.Fatalf("connId mismatch %v vs %s", msg["connId"], connID)
	}
	data, _ := msg["data"].(map[string]any)
	if data["type"] != "hello" || data["x"].(float64) != 1 {
		t.Fatalf("forwarded data wrong: %v", data)
	}

	// host -> mobile：mobile 直接收到内层 data 对象
	sendJSON(t, host, map[string]any{
		"type": "tun-send", "connId": connID,
		"data": map[string]any{"type": "reply", "ok": true},
	})
	reply, err := readMsg(t, mobile)
	if err != nil || reply["type"] != "reply" || reply["ok"] != true {
		t.Fatalf("mobile reply: %v %v", reply, err)
	}

	// mobile 关闭 -> host 收到 tun-close
	_ = mobile.Close(1000, "bye")
	closeMsg, err := readMsg(t, host)
	if err != nil || closeMsg["type"] != "tun-close" || closeMsg["connId"] != connID {
		t.Fatalf("host tun-close: %v %v", closeMsg, err)
	}
}

func TestAppPingBeforeAuth(t *testing.T) {
	base, _ := newTestHub(t, "")
	c := dial(t, base, "/ws/host")
	sendJSON(t, c, map[string]any{"type": "ping", "t": 42})
	m, err := readMsg(t, c)
	if err != nil || m["type"] != "pong" || m["t"].(float64) != 42 {
		t.Fatalf("pong: %v %v", m, err)
	}
}

func TestAuthenticatedPingRefreshesHostIdle(t *testing.T) {
	base, hub := newTestHub(t, "")
	now := time.Now()
	hub.now = func() time.Time { return now }

	host := authHost(t, base, "")
	now = now.Add(2 * time.Minute)
	sendJSON(t, host, map[string]any{"type": "ping", "t": 7})
	pong, err := readMsg(t, host)
	if err != nil || pong["type"] != "pong" || pong["t"].(float64) != 7 {
		t.Fatalf("pong after auth: %v %v", pong, err)
	}

	hub.mu.Lock()
	lastSeen := hub.hosts[testDeviceID].lastSeen
	hub.mu.Unlock()
	if !lastSeen.Equal(now) {
		t.Fatalf("ping did not refresh lastSeen: got %v want %v", lastSeen, now)
	}

	// 心跳后仍超过 idle 且没有新消息时，扫描器应正常回收；防止修复变成永不踢除。
	now = now.Add(2 * time.Minute)
	hub.sweep()
	if _, err := readMsg(t, host); err == nil {
		t.Fatal("expected idle host to be terminated after sweep")
	}
}

func TestBadKeyRejected4403(t *testing.T) {
	base, _ := newTestHub(t, "right-key")
	c := dial(t, base, "/ws/host")
	sendJSON(t, c, map[string]any{
		"type": "host-auth", "deviceId": testDeviceID, "secret": testSecret, "key": "wrong",
	})
	m, err := readMsg(t, c)
	if err != nil || m["type"] != "host-auth-error" {
		t.Fatalf("expected auth-error, got %v %v", m, err)
	}
	_, err = readMsg(t, c)
	if code := closeCode(t, err); code != 4403 {
		t.Fatalf("close code = %d, want 4403", code)
	}
}

func TestInvalidDeviceRejected4403(t *testing.T) {
	base, _ := newTestHub(t, "")
	c := dial(t, base, "/ws/host")
	sendJSON(t, c, map[string]any{
		"type": "host-auth", "deviceId": "short", "secret": testSecret,
	})
	m, err := readMsg(t, c)
	if err != nil || m["type"] != "host-auth-error" {
		t.Fatalf("expected error, got %v %v", m, err)
	}
	_, err = readMsg(t, c)
	if code := closeCode(t, err); code != 4403 {
		t.Fatalf("close code = %d, want 4403", code)
	}
}

func TestMobileOffline4404(t *testing.T) {
	base, _ := newTestHub(t, "")
	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	m, err := readMsg(t, mobile)
	if err != nil || m["type"] != "host-offline" {
		t.Fatalf("expected host-offline, got %v %v", m, err)
	}
	_, err = readMsg(t, mobile)
	if code := closeCode(t, err); code != 4404 {
		t.Fatalf("close code = %d, want 4404", code)
	}
}

func TestReplacementKicksOldHostAndMobile(t *testing.T) {
	base, hub := newTestHub(t, "")
	hostA := authHost(t, base, "")

	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	if _, err := readMsg(t, hostA); err != nil { // tun-open
		t.Fatal(err)
	}

	hostB := authHost(t, base, "")

	// 旧 host 被 4009 顶替
	_, err := readMsg(t, hostA)
	if code := closeCode(t, err); code != 4009 {
		t.Fatalf("old host code = %d, want 4009", code)
	}

	// 旧 mobile 先收 host-offline 再被 1013 关闭
	m, err := readMsg(t, mobile)
	if err != nil || m["type"] != "host-offline" {
		t.Fatalf("mobile offline frame: %v %v", m, err)
	}
	_, err = readMsg(t, mobile)
	if code := closeCode(t, err); code != 1013 {
		t.Fatalf("mobile code = %d, want 1013", code)
	}

	// 新 host 仍在线且计数为 1
	_ = hostB
	if h, c := hub.Stats(); h != 1 || c != 0 {
		t.Fatalf("stats after replace = hosts %d clients %d, want 1/0", h, c)
	}
}

func TestHostOfflineClosesMobile1013(t *testing.T) {
	base, hub := newTestHub(t, "")
	host := authHost(t, base, "")

	mobile := dial(t, base, "/ws/mobile")
	sendJSON(t, mobile, map[string]any{"type": "connect-host", "deviceId": testDeviceID})
	if _, err := readMsg(t, host); err != nil { // tun-open
		t.Fatal(err)
	}
	if h, c := hub.Stats(); h != 1 || c != 1 {
		t.Fatalf("stats = %d/%d want 1/1", h, c)
	}

	_ = host.Close(1000, "bye")

	m, err := readMsg(t, mobile)
	if err != nil || m["type"] != "host-offline" {
		t.Fatalf("mobile offline: %v %v", m, err)
	}
	_, err = readMsg(t, mobile)
	if code := closeCode(t, err); code != 1013 {
		t.Fatalf("mobile code = %d, want 1013", code)
	}
	if _, c := hub.Stats(); c != 0 {
		t.Fatalf("clients after offline = %d, want 0", c)
	}
}
