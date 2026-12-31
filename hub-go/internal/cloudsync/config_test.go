package cloudsync

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultConfig(t *testing.T) {
	cfg := DefaultConfig()
	if cfg.ServerURL != DefaultServerURL {
		t.Fatalf("server url = %q", cfg.ServerURL)
	}
	if cfg.IntervalSec != 60 || !cfg.Enabled || !cfg.AutoPush || !cfg.AutoPull {
		t.Fatalf("bad defaults: %+v", cfg)
	}
	if !cfg.RedactSecrets {
		t.Fatal("redact should default to true")
	}
	if cfg.Configured() {
		t.Fatal("empty token must not be configured")
	}
}

func TestConfigSaveLoadRoundTripAndMode(t *testing.T) {
	home := t.TempDir()
	cfg := DefaultConfig()
	cfg.Token = "ahcs_roundtrip_token_0123456789"
	cfg.DeviceID = "dev-roundtrip"
	cfg.DeviceName = "Mac RT"
	cfg.AccountID = "oymy"
	cfg.IntervalSec = 45
	cfg.LastPushAt = 1798649182026
	if err := cfg.Save(home); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, ConfigFileName)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("config mode = %o, want 0600", info.Mode().Perm())
	}

	loaded, err := LoadConfig(home)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Token != cfg.Token || loaded.DeviceID != cfg.DeviceID || loaded.IntervalSec != 45 || loaded.LastPushAt != cfg.LastPushAt {
		t.Fatalf("roundtrip mismatch: %+v", loaded)
	}
	if !loaded.Configured() {
		t.Fatal("loaded config should be configured")
	}
}

func TestConfigPreservesUnknownFieldsOnSave(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, ConfigFileName)
	raw := `{"token":"ahcs_keepme_0123456789abcdef","customX":12345,"nested":{"a":[1,2]}}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig(home)
	if err != nil {
		t.Fatal(err)
	}
	cfg.IntervalSec = 30
	if err := cfg.Save(home); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(after, &m); err != nil {
		t.Fatal(err)
	}
	if m["customX"].(float64) != 12345 {
		t.Fatalf("unknown field customX lost: %s", after)
	}
	nested, ok := m["nested"].(map[string]any)
	if !ok || len(nested["a"].([]any)) != 2 {
		t.Fatalf("nested unknown field lost: %s", after)
	}
}

func TestConfigEnvOverride(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTHUB_CLOUD_TOKEN", "ahcs_env_token_0123456789ab")
	t.Setenv("AGENTHUB_CLOUD_DEVICE_ID", "dev-env")
	t.Setenv("AGENTHUB_CLOUD_SERVER_URL", "https://cloud.example.test")
	cfg, err := LoadConfig(home)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Token != "ahcs_env_token_0123456789ab" || cfg.DeviceID != "dev-env" || cfg.ServerURL != "https://cloud.example.test" {
		t.Fatalf("env override failed: %+v", cfg)
	}
}

func TestConfigNormalizeClampsInterval(t *testing.T) {
	cfg := &Config{IntervalSec: 1}
	cfg.Normalize()
	if cfg.IntervalSec != 15 {
		t.Fatalf("interval should clamp to 15, got %d", cfg.IntervalSec)
	}
	cfg2 := &Config{IntervalSec: 999999}
	cfg2.Normalize()
	if cfg2.IntervalSec != 600 {
		t.Fatalf("interval should clamp to 600, got %d", cfg2.IntervalSec)
	}
}
