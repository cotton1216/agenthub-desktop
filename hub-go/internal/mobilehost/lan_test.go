package mobilehost

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestLANServerHelloAndRPC(t *testing.T) {
	svc, _, _ := newTestService(t)
	srv := httptest.NewServer(NewLANServer(svc, nil).Handler())
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "done")

	if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{
		"type": "hello", "token": "token-12345678901234567890123456789012",
	})); err != nil {
		t.Fatal(err)
	}
	_, raw, err := conn.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var hello map[string]any
	if err := json.Unmarshal(raw, &hello); err != nil || hello["type"] != "hello-ok" {
		t.Fatalf("bad hello response: %s %v", raw, err)
	}

	if err := conn.Write(ctx, websocket.MessageText, mustJSON(map[string]any{
		"type": "rpc", "id": "lan-1", "method": "mwAgentSessions", "params": map[string]any{},
	})); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var res map[string]any
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatal(err)
		}
		if res["type"] != "rpc-res" || res["id"] != "lan-1" {
			continue
		}
		data := res["data"].(map[string]any)
		if len(data["sessions"].([]any)) != 2 {
			t.Fatalf("unexpected sessions: %#v", data)
		}
		return
	}
	t.Fatal("missing LAN rpc response")
}

func TestLANServerServesMobileH5(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<html>app</html>`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app.js"), []byte(`console.log("mobile")`), 0o600); err != nil {
		t.Fatal(err)
	}
	svc, _, _ := newTestService(t)
	srv := httptest.NewServer(NewLANServer(svc, nil, dir).Handler())
	defer srv.Close()

	for _, path := range []string{"/", "/m/", "/index.html"} {
		res, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("%s status=%d", path, res.StatusCode)
		}
	}
	res, err := http.Get(srv.URL + "/app.js")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || !strings.Contains(res.Header.Get("Content-Type"), "javascript") {
		t.Fatalf("app.js status=%d type=%q", res.StatusCode, res.Header.Get("Content-Type"))
	}
}
