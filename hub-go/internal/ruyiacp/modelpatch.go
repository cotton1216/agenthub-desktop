package ruyiacp

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"gopkg.in/yaml.v3"
)

type desktopPatchEntry struct {
	ID     string         `yaml:"id"`
	Name   string         `yaml:"name,omitempty"`
	Config map[string]any `yaml:"config,omitempty"`
}

// PrepareModelPatch projects the desktop profile's aiServer model route into
// the standalone ACP profile. The patch contains provider/baseURL/model
// metadata only; the API key is passed through the process environment.
func PrepareModelPatch(ruyiHome, cacheDir string) (string, error) {
	desktopPatch := filepath.Join(ruyiHome, "profiles", "desktop", "cordis.patch.yml")
	raw, err := os.ReadFile(desktopPatch)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read Ruyi desktop model patch: %w", err)
	}
	var entries []desktopPatchEntry
	if err := yaml.Unmarshal(raw, &entries); err != nil {
		return "", fmt.Errorf("parse Ruyi desktop model patch: %w", err)
	}

	items := make([]map[string]any, 0, 2)
	var defaultProvider, defaultModel string
	for _, entry := range entries {
		switch entry.ID {
		case "llm-pi-ai":
			if len(entry.Config) > 0 {
				item := map[string]any{"id": entry.ID, "config": entry.Config}
				if entry.Name != "" {
					item["name"] = entry.Name
				}
				items = append(items, item)
			}
		case "agent-default-model":
			if entry.Config != nil {
				defaultProvider, _ = entry.Config["provider"].(string)
				defaultModel, _ = entry.Config["model"].(string)
			}
		}
	}
	if defaultProvider != "" && defaultModel != "" {
		items = append(items, map[string]any{
			"id": "acp",
			"config": map[string]any{
				"provider": defaultProvider,
				"model":    defaultModel,
			},
		})
	}
	if len(items) == 0 {
		return "", nil
	}
	if cacheDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		cacheDir = filepath.Join(home, ".compere", "cache", "ruyi-acp")
	}
	if err := os.MkdirAll(cacheDir, 0o700); err != nil {
		return "", fmt.Errorf("create Ruyi ACP cache dir: %w", err)
	}
	patchPath := filepath.Join(cacheDir, "acp-model-patch.json")
	encoded, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(patchPath, encoded, 0o600); err != nil {
		return "", fmt.Errorf("write Ruyi ACP model patch: %w", err)
	}
	return patchPath, nil
}
