package ruyiacp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestPrepareModelPatchProjectsDesktopRoute(t *testing.T) {
	home := t.TempDir()
	cache := t.TempDir()
	desktopDir := filepath.Join(home, "profiles", "desktop")
	if err := os.MkdirAll(desktopDir, 0o755); err != nil {
		t.Fatal(err)
	}
	patchYAML := `
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      aiServer:
        apiKeyEnv: AI_SERVER_API_KEY
        baseURL: https://ai.example/aiserver
- id: agent-default-model
  config:
    provider: aiServer
    model: gpt-test
    reasoningEffort: medium
`
	if err := os.WriteFile(filepath.Join(desktopDir, "cordis.patch.yml"), []byte(patchYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	path, err := PrepareModelPatch(home, cache)
	if err != nil {
		t.Fatal(err)
	}
	if path == "" {
		t.Fatal("expected patch path")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var items []map[string]any
	if err := json.Unmarshal(raw, &items); err != nil {
		t.Fatalf("patch is not JSON: %v\n%s", err, raw)
	}
	if len(items) != 2 {
		t.Fatalf("expected provider and ACP model items, got %#v", items)
	}
	if items[0]["id"] != "llm-pi-ai" {
		t.Fatalf("unexpected first item: %#v", items[0])
	}
	acpConfig, ok := items[1]["config"].(map[string]any)
	if !ok || acpConfig["provider"] != "aiServer" || acpConfig["model"] != "gpt-test" {
		t.Fatalf("unexpected ACP model item: %#v", items[1])
	}
}

func TestPrepareModelPatchMissingDesktopFile(t *testing.T) {
	path, err := PrepareModelPatch(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if path != "" {
		t.Fatalf("expected empty patch path, got %q", path)
	}
}
