package mobilehost

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestHostRelayTunnelHelloAndRPC(t *testing.T) {
	svc, _, _ := newTestService(t)
	access := svc.Access
	serverDone := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(serverDone)
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "done")
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()

		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Errorf("read host-auth: %v", err)
			return
		}
		var auth map[string]any
		if err := json.Unmarshal(raw, &auth); err != nil || auth["type"] != "host-auth" {
			t.Errorf("bad host-auth: %s", raw)
			return
		}
		if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{"type": "host-auth-ok"})); err != nil {
			t.Errorf("write auth ok: %v", err)
			return
		}
		if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{"type": "tun-open", "connId": "c1"})); err != nil {
			t.Errorf("write tun-open: %v", err)
			return
		}
		if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{
			"type": "tun-msg", "connId": "c1",
			"data": map[string]any{"type": "hello", "token": "token-12345678901234567890123456789012"},
		})); err != nil {
			t.Errorf("write hello: %v", err)
			return
		}

		gotHello := false
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			_, raw, err := conn.Read(ctx)
			if err != nil {
				t.Errorf("read hello response: %v", err)
				return
			}
			var outer map[string]any
			if err := json.Unmarshal(raw, &outer); err != nil {
				t.Errorf("unmarshal outer: %v", err)
				return
			}
			if outer["type"] != "tun-send" || outer["connId"] != "c1" {
				continue
			}
			data, _ := outer["data"].(map[string]any)
			if data["type"] == "hello-ok" {
				gotHello = true
				break
			}
		}
		if !gotHello {
			t.Error("did not receive hello-ok through tunnel")
			return
		}

		if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{
			"type": "tun-msg", "connId": "c1",
			"data": map[string]any{"type": "rpc", "id": "rpc-1", "method": "mwAgentSessions", "params": map[string]any{}},
		})); err != nil {
			t.Errorf("write rpc: %v", err)
			return
		}

		deadline = time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			_, raw, err := conn.Read(ctx)
			if err != nil {
				t.Errorf("read rpc response: %v", err)
				return
			}
			var outer map[string]any
			if err := json.Unmarshal(raw, &outer); err != nil {
				t.Errorf("unmarshal rpc outer: %v", err)
				return
			}
			if outer["type"] != "tun-send" {
				continue
			}
			data, _ := outer["data"].(map[string]any)
			if data["type"] != "rpc-res" || data["id"] != "rpc-1" {
				continue
			}
			payload, _ := data["data"].(map[string]any)
			sessions, _ := payload["sessions"].([]any)
			if len(sessions) != 2 {
				t.Errorf("expected 2 sessions through relay, got %#v", payload)
			}
			return
		}
		t.Error("did not receive rpc-res through relay")
	}))
	defer srv.Close()

	host := NewHost(svc, access, strings.Replace(srv.URL, "http://", "ws://", 1), "test-key")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = host.Run(ctx) }()

	select {
	case <-serverDone:
	case <-time.After(8 * time.Second):
		t.Fatal("relay test server did not finish")
	}
	host.Stop()
	cancel()
}
