package codexadapter

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"testing"
	"time"
)

type closeFunc func() error

func (f closeFunc) Close() error { return f() }

func TestClientInitializeResumeAndNotification(t *testing.T) {
	clientStdinR, clientStdinW := io.Pipe()
	serverStdoutR, serverStdoutW := io.Pipe()
	closer := closeFunc(func() error {
		_ = clientStdinW.Close()
		_ = serverStdoutW.Close()
		return nil
	})
	client := NewStreamClient(clientStdinW, serverStdoutR, nil, closer)
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		scanner := bufio.NewScanner(clientStdinR)
		for scanner.Scan() {
			var msg wireMessage
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
				return
			}
			if msg.ID == nil {
				continue
			}
			switch msg.Method {
			case "initialize":
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{"protocolVersion": "2025-06-18"})
			case "thread/resume":
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{"thread": map[string]string{"id": "thread-1"}})
				writeTestNotification(t, serverStdoutW, "thread/started", map[string]any{"threadId": "thread-1"})
			default:
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{})
			}
		}
	}()

	notifications := make(chan Notification, 1)
	off := client.OnNotification(func(n Notification) { notifications <- n })
	defer off()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := client.Initialize(ctx); err != nil {
		t.Fatal(err)
	}
	if err := client.ResumeThread(ctx, "01a2c6c1-d386-7202-a68e-a7cbcbab4e98", "/tmp/demo", ""); err != nil {
		t.Fatal(err)
	}
	select {
	case n := <-notifications:
		if n.Method != "thread/started" {
			t.Fatalf("unexpected notification: %+v", n)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting notification")
	}

	_ = client.Close()
	select {
	case <-serverDone:
	case <-time.After(time.Second):
		t.Fatal("fake server did not stop")
	}
}

func TestRunTurnReceivesFastCompletion(t *testing.T) {
	clientStdinR, clientStdinW := io.Pipe()
	serverStdoutR, serverStdoutW := io.Pipe()
	client := NewStreamClient(clientStdinW, serverStdoutR, nil, closeFunc(func() error { return nil }))
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	go func() {
		scanner := bufio.NewScanner(clientStdinR)
		for scanner.Scan() {
			var msg wireMessage
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil || msg.ID == nil {
				continue
			}
			switch msg.Method {
			case "initialize":
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{})
			case "turn/start":
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{"turn": map[string]string{"id": "turn-1"}})
				writeTestNotification(t, serverStdoutW, "turn/completed", map[string]any{
					"threadId": "thread-1",
					"turn": map[string]any{
						"id":     "turn-1",
						"status": "completed",
						"items":  []map[string]string{{"type": "agentMessage", "text": "go-hub-ok"}},
					},
				})
			case "thread/unsubscribe":
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{})
			default:
				writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{})
			}
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := client.Initialize(ctx); err != nil {
		t.Fatal(err)
	}
	text, err := client.RunTurn(ctx, "thread-1", "/tmp/demo", "hi", "", "", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if !contains(text, "go-hub-ok") {
		t.Fatalf("unexpected text: %q", text)
	}
}

func TestInjectItemsUsesOfficialThreadMethod(t *testing.T) {
	clientStdinR, clientStdinW := io.Pipe()
	serverStdoutR, serverStdoutW := io.Pipe()
	client := NewStreamClient(clientStdinW, serverStdoutR, nil, closeFunc(func() error { return nil }))
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	gotParams := make(chan map[string]any, 1)
	go func() {
		scanner := bufio.NewScanner(clientStdinR)
		for scanner.Scan() {
			var msg wireMessage
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil || msg.ID == nil {
				continue
			}
			if msg.Method == "thread/inject_items" {
				var params map[string]any
				_ = json.Unmarshal(msg.Params, &params)
				gotParams <- params
			}
			writeTestResponse(t, serverStdoutW, *msg.ID, map[string]any{})
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	items := []map[string]any{AssistantHistoryItem("done")}
	if err := client.InjectItems(ctx, "thread-1", items); err != nil {
		t.Fatal(err)
	}
	select {
	case params := <-gotParams:
		if params["threadId"] != "thread-1" {
			t.Fatalf("unexpected params: %+v", params)
		}
		raw, _ := json.Marshal(params["items"])
		if !contains(string(raw), `"output_text"`) || !contains(string(raw), "done") {
			t.Fatalf("unexpected items: %s", raw)
		}
	case <-time.After(time.Second):
		t.Fatal("timeout waiting inject_items")
	}
}

func TestClientRPCError(t *testing.T) {
	clientStdinR, clientStdinW := io.Pipe()
	serverStdoutR, serverStdoutW := io.Pipe()
	client := NewStreamClient(clientStdinW, serverStdoutR, nil, closeFunc(func() error { return nil }))
	if err := client.Start(); err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	go func() {
		scanner := bufio.NewScanner(clientStdinR)
		for scanner.Scan() {
			var msg wireMessage
			if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil || msg.ID == nil {
				continue
			}
			writeTestError(t, serverStdoutW, *msg.ID, -32000, "already has an active writer")
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, err := client.Call(ctx, "thread/resume", map[string]any{}, time.Second)
	if err == nil || !contains(err.Error(), "active writer") {
		t.Fatalf("expected rpc error, got %v", err)
	}
}

func writeTestResponse(t *testing.T, w io.Writer, id int64, result any) {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	b = append(b, '\n')
	_, _ = w.Write(b)
}

func writeTestNotification(t *testing.T, w io.Writer, method string, params any) {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
	b = append(b, '\n')
	_, _ = w.Write(b)
}

func writeTestError(t *testing.T, w io.Writer, id int64, code int, message string) {
	t.Helper()
	b, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"error":   map[string]any{"code": code, "message": message},
	})
	b = append(b, '\n')
	_, _ = w.Write(b)
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
