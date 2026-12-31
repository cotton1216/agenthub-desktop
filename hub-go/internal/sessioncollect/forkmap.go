package sessioncollect

import (
	"encoding/json"
	"os"
	"strings"
)

const knownForkIDsKey = "__knownForkIds"

// loadKnownForkIDs 读取 codex-fork-branches.json 中的代跑 fork 黑名单：
// 同时收集 __knownForkIds 数组与各映射条目的 forkId 字段。
func loadKnownForkIDs(mapFile string) map[string]bool {
	ids := map[string]bool{}
	if strings.TrimSpace(mapFile) == "" {
		return ids
	}
	raw, err := os.ReadFile(mapFile)
	if err != nil {
		return ids
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return ids
	}
	if arr, ok := data[knownForkIDsKey].([]any); ok {
		for _, item := range arr {
			if id := strings.ToLower(strings.TrimSpace(asString(item))); id != "" {
				ids[id] = true
			}
		}
	}
	for key, value := range data {
		if strings.HasPrefix(key, "__") {
			continue
		}
		entry := asMap(value)
		if entry == nil {
			continue
		}
		if id := strings.ToLower(strings.TrimSpace(asString(entry["forkId"]))); id != "" {
			ids[id] = true
		}
	}
	return ids
}
