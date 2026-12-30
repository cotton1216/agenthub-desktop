package ruyiacp

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyimcp"
)

const fakeACPAgent = `import json, os, sys
log = os.environ["FAKE_RUYI_LOG"]
with open(log + ".argv", "w", encoding="utf-8") as f:
    f.write("\n".join(sys.argv))
with open(log + ".env", "w", encoding="utf-8") as f:
    f.write("AI_SERVER_API_KEY=" + os.environ.get("AI_SERVER_API_KEY", "") + "\n")
    f.write("DSH_HOME=" + os.environ.get("DSH_HOME", "") + "\n")
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize":
        result = {"protocolVersion": 1}
    elif method == "session/new":
        with open(log + ".params", "w", encoding="utf-8") as f:
            json.dump(msg.get("params"), f)
        result = {"sessionId": "sess-1", "configOptions": []}
    else:
        result = {}
    response = {"jsonrpc": "2.0", "id": msg.get("id"), "result": result}
    sys.stdout.write(json.dumps(response) + "\n")
    sys.stdout.flush()
`

func TestNewSessionInjectsMCPAndModelRuntime(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 is required for fake ACP process test")
	}

	home := t.TempDir()
	cache := t.TempDir()
	workdir := t.TempDir()
	logPath := filepath.Join(t.TempDir(), "acp")
	t.Setenv("FAKE_RUYI_LOG", logPath)
	t.Setenv("AI_SERVER_API_KEY", "")

	if err := os.WriteFile(filepath.Join(home, ".credentials.yaml"), []byte("refs:\n  AI_SERVER_API_KEY: secret-ai-key\nrecords: {}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	desktopDir := filepath.Join(home, "profiles", "desktop")
	if err := os.MkdirAll(desktopDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(desktopDir, "cordis.patch.yml"), []byte(`
- id: llm-pi-ai
  config:
    providers:
      aiServer: {}
- id: agent-default-model
  config:
    provider: aiServer
    model: gpt-test
`), 0o600); err != nil {
		t.Fatal(err)
	}

	script := filepath.Join(t.TempDir(), "fake-dsh.py")
	if err := os.WriteFile(script, []byte(fakeACPAgent), 0o700); err != nil {
		t.Fatal(err)
	}

	client, err := NewClient(context.Background(), Config{
		NodeBin:  python,
		Entry:    script,
		RuyiHome: home,
		Workdir:  workdir,
		CacheDir: cache,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	servers := []ruyimcp.ServerConfig{{
		Type: "http",
		Name: "ap_test",
		URL:  "https://example.invalid/mcp",
		Headers: []ruyimcp.Header{{
			Name:  "Authorization",
			Value: "Bearer platform-token",
		}},
	}}
	result, err := client.NewSession(context.Background(), workdir, servers)
	if err != nil {
		t.Fatal(err)
	}
	if got := SessionID(result); got != "sess-1" {
		t.Fatalf("unexpected session id %q", got)
	}

	rawParams, err := os.ReadFile(logPath + ".params")
	if err != nil {
		t.Fatal(err)
	}
	var params struct {
		Cwd        string                 `json:"cwd"`
		MCPServers []ruyimcp.ServerConfig `json:"mcpServers"`
	}
	if err := json.Unmarshal(rawParams, &params); err != nil {
		t.Fatal(err)
	}
	if params.Cwd != workdir || len(params.MCPServers) != 1 {
		t.Fatalf("unexpected session params: %s", rawParams)
	}
	if params.MCPServers[0].Name != "ap_test" || params.MCPServers[0].Headers[0].Value != "Bearer platform-token" {
		t.Fatalf("MCP config was not injected: %#v", params.MCPServers[0])
	}

	argv, err := os.ReadFile(logPath + ".argv")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(argv), "--patch") {
		t.Fatalf("expected model patch argument, got %s", argv)
	}
	envText, err := os.ReadFile(logPath + ".env")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(envText), "AI_SERVER_API_KEY=secret-ai-key") || !strings.Contains(string(envText), "DSH_HOME="+home) {
		t.Fatalf("unexpected child environment: %s", envText)
	}
}
