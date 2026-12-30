package cloudhttp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/cotton1216/compere-desktop/server-go/internal/store"
)

func newTestServer(t *testing.T) (*httptest.Server, *store.Store, *Handler) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(store.Config{FilePath: dir + "/cloud-sync.sqlite", BlobDir: dir + "/blobs"})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if _, err := st.EnsureAdminAccount("oymy", "admin", "Test12345!", "管理员"); err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	h := New(Options{Store: st, Log: func(string, ...any) {}})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv, st, h
}

func doJSON(t *testing.T, method, url, token string, body any) (int, map[string]any) {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, rdr)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func TestCloudHTTPFullFlow(t *testing.T) {
	srv, _, _ := newTestServer(t)
	base := srv.URL

	// 未带令牌 → 401
	if code, _ := doJSON(t, "GET", base+"/cloud/v1/me", "", nil); code != http.StatusUnauthorized {
		t.Fatalf("me without token = %d, want 401", code)
	}

	// 错误密码 → 401
	if code, _ := doJSON(t, "POST", base+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "wrong",
	}); code != http.StatusUnauthorized {
		t.Fatalf("bad login = %d, want 401", code)
	}

	// 正确登录
	code, login := doJSON(t, "POST", base+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "Test12345!", "deviceLabel": "UnitTest",
	})
	if code != 200 || login["ok"] != true {
		t.Fatalf("login = %d %v", code, login)
	}
	token, _ := login["token"].(string)
	if !strings.HasPrefix(token, "ahcs_") || len(token) != 37 {
		t.Fatalf("unexpected token shape len=%d", len(token))
	}

	// /me
	code, me := doJSON(t, "GET", base+"/cloud/v1/me", token, nil)
	if code != 200 || me["accountId"] != "oymy" || me["role"] != "admin" {
		t.Fatalf("me = %d %v", code, me)
	}

	// 推送一个完整快照会话
	pushBody := map[string]any{
		"device": map[string]any{"deviceId": "dev-test-1", "name": "TestMac", "platform": "darwin"},
		"sessions": []any{map[string]any{
			"originId": "sess-1", "agentType": "codex", "title": "T1 会话",
			"updatedAt": 1798589723391, "fullSnapshot": true,
			"messages": []any{map[string]any{
				"seq": 1, "role": "user", "kind": "chat",
				"body": "hello **world**", "at": 1798589723391,
			}},
		}},
	}
	code, pushed := doJSON(t, "POST", base+"/cloud/v1/push", token, pushBody)
	if code != 200 || pushed["ok"] != true {
		t.Fatalf("push = %d %v", code, pushed)
	}
	if int64(pushed["sessionsUpserted"].(float64)) != 1 {
		t.Fatalf("sessionsUpserted = %v", pushed["sessionsUpserted"])
	}

	// 列表搜索
	code, listed := doJSON(t, "GET", base+"/cloud/v1/sessions?query=T1", token, nil)
	if code != 200 || int64(listed["total"].(float64)) != 1 {
		t.Fatalf("sessions = %d %v", code, listed)
	}

	// 消息附带 html
	code, msgs := doJSON(t, "GET", base+"/cloud/v1/messages?deviceId=dev-test-1&originId=sess-1", token, nil)
	if code != 200 {
		t.Fatalf("messages = %d %v", code, msgs)
	}
	arr := msgs["messages"].([]any)
	if len(arr) != 1 {
		t.Fatalf("messages len = %d", len(arr))
	}
	m0 := arr[0].(map[string]any)
	if html, _ := m0["html"].(string); !strings.Contains(html, "hello") {
		t.Fatalf("message html missing: %v", m0["html"])
	}

	// 变更流水
	code, changes := doJSON(t, "GET", base+"/cloud/v1/changes?since=0", token, nil)
	if code != 200 || int64(changes["nextCursor"].(float64)) < 1 {
		t.Fatalf("changes = %d %v", code, changes)
	}

	// stats
	code, stats := doJSON(t, "GET", base+"/cloud/v1/stats", token, nil)
	if code != 200 {
		t.Fatalf("stats = %d %v", code, stats)
	}
	st := stats["stats"].(map[string]any)
	if int64(st["sessions"].(float64)) < 1 || int64(st["messages"].(float64)) < 1 {
		t.Fatalf("stats unexpected: %v", st)
	}

	// 未知路由（已鉴权）→ 404
	if code, _ := doJSON(t, "GET", base+"/cloud/v1/nope", token, nil); code != 404 {
		t.Fatalf("unknown route = %d, want 404", code)
	}

	// 静态控制台
	resp, err := http.Get(base + "/cloud/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		t.Fatalf("console static = %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatalf("console CSP missing: %q", csp)
	}
}

func TestCloudHTTPOriginRejected(t *testing.T) {
	srv, _, _ := newTestServer(t)
	req, _ := http.NewRequest("GET", srv.URL+"/cloud/v1/me", nil)
	req.Host = "127.0.0.1:43830"
	req.Header.Set("Origin", "http://evil.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin = %d, want 403", resp.StatusCode)
	}
}

func TestBlobUploadDownload(t *testing.T) {
	srv, _, _ := newTestServer(t)
	_, login := doJSON(t, "POST", srv.URL+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "Test12345!",
	})
	token := login["token"].(string)

	payload := []byte("PNG-FAKE-BYTES-COMPERE")
	sum := sha256.Sum256(payload)
	sha := hex.EncodeToString(sum[:])

	req, _ := http.NewRequest("POST", srv.URL+"/cloud/v1/blobs", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Content-Sha256", sha)
	req.Header.Set("Content-Type", "image/png")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("upload = %d %s", resp.StatusCode, raw)
	}

	req2, _ := http.NewRequest("GET", srv.URL+"/cloud/v1/blobs/"+sha, nil)
	req2.Header.Set("Authorization", "Bearer "+token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	got, _ := io.ReadAll(resp2.Body)
	if resp2.StatusCode != 200 || !bytes.Equal(got, payload) {
		t.Fatalf("download = %d %q", resp2.StatusCode, got)
	}
	if csp := resp2.Header.Get("Content-Security-Policy"); csp != "default-src 'none'; sandbox" {
		t.Fatalf("blob CSP = %q", csp)
	}
}

func TestSendTaskFlow(t *testing.T) {
	srv, _, _ := newTestServer(t)
	_, login := doJSON(t, "POST", srv.URL+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "Test12345!",
	})
	token := login["token"].(string)

	pushBody := map[string]any{
		"device": map[string]any{"deviceId": "dev-send", "name": "Mac"},
		"sessions": []any{map[string]any{
			"originId": "sess-send", "agentType": "codex", "title": "S",
			"updatedAt": 1798589723391, "fullSnapshot": true,
			"messages": []any{map[string]any{"seq": 1, "role": "user", "kind": "chat", "body": "hi", "at": 1}},
		}},
	}
	if code, r := doJSON(t, "POST", srv.URL+"/cloud/v1/push", token, pushBody); code != 200 {
		t.Fatalf("push %d %v", code, r)
	}

	code, enq := doJSON(t, "POST", srv.URL+"/cloud/v1/send", token, map[string]any{
		"deviceId": "dev-send", "originId": "sess-send", "body": "你好", "clientMsgId": "cmid-12345678",
	})
	if code != 200 || enq["ok"] != true {
		t.Fatalf("enqueue = %d %v", code, enq)
	}
	task := enq["task"].(map[string]any)
	id := task["id"].(string)
	if task["status"] != "queued" {
		t.Fatalf("task status = %v", task["status"])
	}

	code, claimed := doJSON(t, "POST", srv.URL+"/cloud/v1/send-tasks/claim", token, map[string]any{
		"deviceId": "dev-send", "limit": 3,
	})
	if code != 200 || len(claimed["tasks"].([]any)) != 1 {
		t.Fatalf("claim = %d %v", code, claimed)
	}

	code, done := doJSON(t, "POST", srv.URL+"/cloud/v1/send-tasks/complete", token, map[string]any{
		"id": id, "ok": true, "result": "done",
	})
	if code != 200 || done["ok"] != true {
		t.Fatalf("complete = %d %v", code, done)
	}
}

func TestSSEEventOnPush(t *testing.T) {
	srv, _, h := newTestServer(t)
	_, login := doJSON(t, "POST", srv.URL+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "Test12345!",
	})
	token := login["token"].(string)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/cloud/v1/events", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("sse status/type = %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}

	buf := make([]byte, 4096)
	// 读取首帧 connected。
	n, err := resp.Body.Read(buf)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(buf[:n]), ": connected") {
		t.Fatalf("first frame = %q", string(buf[:n]))
	}

	// 触发一次事件广播。
	h.Hub().Publish("oymy", map[string]any{"at": 1, "reason": "push", "deviceId": "d", "deviceName": "n", "sessionCount": 1, "pushed": 0})

	// 读取事件帧（可能与首帧同包，循环读到为止）。
	deadline := time.Now().Add(3 * time.Second)
	var acc string
	for time.Now().Before(deadline) {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			acc += string(buf[:n])
			if strings.Contains(acc, "event: sync") && strings.Contains(acc, `"reason":"push"`) {
				return
			}
		}
		if err != nil {
			if ctx.Err() != nil {
				t.Fatalf("timeout waiting event, got %q: %v", acc, err)
			}
			t.Fatal(err)
		}
	}
	t.Fatalf("did not receive sync event: %q", acc)
}

func TestLoginRateLimit(t *testing.T) {
	srv, _, _ := newTestServer(t)
	// 登录桶：同一 IP+用户名 8 次/分；连续错误登录应在第 9 次返回 429。
	var last int
	for i := 0; i < 12; i++ {
		last, _ = doJSON(t, "POST", srv.URL+"/cloud/v1/auth/login", "", map[string]any{
			"username": "admin", "password": fmt.Sprintf("bad-%d", i),
		})
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("login rate limit last status = %d, want 429", last)
	}
}

func TestMarkdownRenderedOverHTTP(t *testing.T) {
	srv, _, _ := newTestServer(t)
	base := srv.URL
	_, login := doJSON(t, "POST", base+"/cloud/v1/auth/login", "", map[string]any{
		"username": "admin", "password": "Test12345!",
	})
	token := login["token"].(string)

	rawBody := "## 标题\n\n**加粗** 与 `code`\n\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>"
	pushBody := map[string]any{
		"device": map[string]any{"deviceId": "dev-md-1", "name": "MDMac", "platform": "darwin"},
		"sessions": []any{map[string]any{
			"originId": "sess-md", "agentType": "codex", "title": "MD",
			"updatedAt": 1798589723391, "fullSnapshot": true,
			"messages": []any{map[string]any{
				"seq": 1, "role": "assistant", "kind": "chat", "body": rawBody, "at": 1798589723391,
			}},
		}},
	}
	if code, pushed := doJSON(t, "POST", base+"/cloud/v1/push", token, pushBody); code != 200 || pushed["ok"] != true {
		t.Fatalf("push = %d %v", code, pushed)
	}

	code, msgs := doJSON(t, "GET", base+"/cloud/v1/messages?deviceId=dev-md-1&originId=sess-md", token, nil)
	if code != 200 {
		t.Fatalf("messages = %d %v", code, msgs)
	}
	m0 := msgs["messages"].([]any)[0].(map[string]any)
	if gotBody, _ := m0["body"].(string); gotBody != rawBody {
		t.Fatalf("原始 body 必须原样返回\n got %q\nwant %q", gotBody, rawBody)
	}
	html, _ := m0["html"].(string)
	if !strings.Contains(html, "<h2>标题</h2>") || !strings.Contains(html, "<strong>加粗</strong>") {
		t.Fatalf("html 未正确渲染: %s", html)
	}
	if strings.Contains(html, "<script") || strings.Contains(html, "<img src=x") {
		t.Fatalf("html 存在活动 XSS 标签: %s", html)
	}
	if !strings.Contains(html, "&lt;script&gt;") || !strings.Contains(html, "&lt;img") {
		t.Fatalf("原始 HTML 应被转义: %s", html)
	}

	// markdown 产物预览走同一渲染器。
	markdown := []byte("# 报告标题\n\n**正文**\n\n<img src=x onerror=alert(1)>")
	sum := sha256.Sum256(markdown)
	sha := hex.EncodeToString(sum[:])
	req, _ := http.NewRequest("POST", base+"/cloud/v1/blobs", bytes.NewReader(markdown))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Content-Sha256", sha)
	req.Header.Set("Content-Type", "text/markdown")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("upload markdown blob = %d", resp.StatusCode)
	}

	code, prev := doJSON(t, "GET", base+"/cloud/v1/artifact-preview?sha="+sha, token, nil)
	if code != 200 {
		t.Fatalf("artifact-preview = %d %v", code, prev)
	}
	if prev["kind"] != "markdown" {
		t.Fatalf("preview kind = %v, want markdown", prev["kind"])
	}
	previewHTML, _ := prev["html"].(string)
	if !strings.Contains(previewHTML, "<h1>报告标题</h1>") || !strings.Contains(previewHTML, "<strong>正文</strong>") {
		t.Fatalf("预览 html 渲染错误: %s", previewHTML)
	}
	if strings.Contains(previewHTML, "<script") || strings.Contains(previewHTML, "<img src=x") {
		t.Fatalf("预览存在活动 XSS 标签: %s", previewHTML)
	}
	if !strings.Contains(previewHTML, "&lt;img") {
		t.Fatalf("预览中的原始 img 应被转义: %s", previewHTML)
	}
}
