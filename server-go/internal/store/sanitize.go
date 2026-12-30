package store

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

// CleanMessage 是清洗后待落库的消息（meta/blocks 为可空 JSON 字符串）。
type CleanMessage struct {
	Seq        int64
	Role       string
	Kind       string
	Body       string
	At         int64
	ExternalID string
	MetaJSON   *string
	BlocksJSON *string
	Hash       string
}

type cleanBlock struct {
	Idx       int    `json:"idx"`
	BlockType string `json:"block_type"`
	Role      string `json:"role"`
	Name      string `json:"name"`
	CallID    string `json:"call_id"`
	Status    string `json:"status"`
	Payload   any    `json:"payload"`
}

func marshalNoEscape(v any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	return strings.TrimRight(buf.String(), "\n"), nil
}

// capStrings 递归把字符串截到 maxStr，限制数组/对象规模，深度超过 6 直接置空。
// 对齐 Node cleanBlocks 内的 capStrings。
func capStrings(v any, depth, maxStr int) any {
	if depth > 6 {
		return ""
	}
	switch t := v.(type) {
	case string:
		return clip(t, maxStr)
	case json.Number:
		return t
	case nil, bool, float64, int64, int:
		return v
	case []any:
		if len(t) > 60 {
			t = t[:60]
		}
		out := make([]any, len(t))
		for i, item := range t {
			out[i] = capStrings(item, depth+1, maxStr)
		}
		return out
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		// Go map 遍历无序；排序保证输出稳定（语义不变，客户端按字段名渲染）。
		sortStrings(keys)
		if len(keys) > 30 {
			keys = keys[:30]
		}
		out := make(map[string]any, len(keys))
		for _, k := range keys {
			out[k] = capStrings(t[k], depth+1, maxStr)
		}
		return out
	default:
		return v
	}
}

func sortStrings(s []string) {
	// 轻量插入排序，避免为小切片引入 sort 包的视觉噪音。
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j-1] > s[j]; j-- {
			s[j-1], s[j] = s[j], s[j-1]
		}
	}
}

// cleanBlocks 校验并清洗 canonical blocks；非数组/空数组返回 nil。
func cleanBlocks(raw json.RawMessage) *string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return nil
	}
	var parsed any
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&parsed); err != nil {
		return nil
	}
	arr, ok := parsed.([]any)
	if !ok || len(arr) == 0 {
		return nil
	}
	if len(arr) > 200 {
		arr = arr[:200]
	}
	allowed := map[string]bool{
		"text": true, "thinking": true, "attachment": true, "progress": true,
		"system_note": true, "tool_call": true, "tool_result": true,
	}
	out := make([]cleanBlock, 0, len(arr))
	for i, item := range arr {
		b, ok := item.(map[string]any)
		if !ok {
			continue
		}
		typeStr := ""
		if s, ok := b["block_type"].(string); ok && s != "" {
			typeStr = s
		} else if s, ok := b["type"].(string); ok {
			typeStr = s
		}
		if !allowed[typeStr] {
			continue
		}
		var payload any = map[string]any{}
		if p, ok := b["payload"]; ok {
			switch p.(type) {
			case map[string]any, []any:
				payload = capStrings(p, 0, 6000)
			}
		}
		ps, _ := marshalNoEscape(payload)
		if utf16Len(ps) > 12000 {
			payload = capStrings(payload, 0, 1200)
			ps, _ = marshalNoEscape(payload)
		}
		if utf16Len(ps) > 12000 {
			if pm, ok := payload.(map[string]any); ok && len(pm) > 8 {
				keys := make([]string, 0, len(pm))
				for k := range pm {
					keys = append(keys, k)
				}
				sortStrings(keys)
				if len(keys) > 8 {
					keys = keys[:8]
				}
				small := make(map[string]any, 8)
				for _, k := range keys {
					small[k] = pm[k]
				}
				payload = small
			}
		}
		out = append(out, cleanBlock{
			Idx:       i,
			BlockType: typeStr,
			Role:      clip(asString(b["role"]), 40),
			Name:      clip(asString(b["name"]), 200),
			CallID:    clip(asString(b["call_id"]), 200),
			Status:    clip(asString(b["status"]), 40),
			Payload:   payload,
		})
	}
	if len(out) == 0 {
		return nil
	}
	s, err := marshalNoEscape(out)
	if err != nil {
		return nil
	}
	return &s
}

func compactRawObjectOrArray(raw json.RawMessage) *string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return nil
	}
	first := trimmed[0]
	if first != '{' && first != '[' {
		return nil
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, trimmed); err != nil {
		return nil
	}
	s := buf.String()
	if utf16Len(s) > 20_000 {
		return nil
	}
	return &s
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// cleanMessage 对齐 Node cleanMessage。
func cleanMessage(m PushMessage) (*CleanMessage, error) {
	seq := int64(0)
	if m.Seq > 0 {
		seq = int64(m.Seq)
	}
	if seq < 1 {
		seq = 1
	}

	roleCmp := clip(firstNonEmpty(m.Role, "user"), 20)
	role := roleCmp
	if roleCmp != "assistant" && roleCmp != "user" {
		role = clip(m.Role, 20)
	}

	body := m.Body
	if utf16Len(body) > 200_000 {
		return nil, fail(413, "单条消息正文超过 20 万字符上限")
	}

	var metaJSON *string
	if len(bytes.TrimSpace(m.Meta)) > 0 {
		metaJSON = compactRawObjectOrArray(m.Meta)
	}
	blocksJSON := cleanBlocks(m.Blocks)

	kind := clip(firstNonEmpty(m.Kind, "chat"), 24)
	if kind == "" {
		kind = "chat"
	}
	at := int64(0)
	if m.At > 0 {
		at = int64(m.At)
	}
	ext := clip(firstNonEmpty(m.ExternalID, m.ExternalID2), 200)

	metaStr, blocksStr := "", ""
	if metaJSON != nil {
		metaStr = *metaJSON
	}
	if blocksJSON != nil {
		blocksStr = *blocksJSON
	}
	hash := sha256HexString(fmt.Sprintf("%d\x00%s\x00%s\x00%s\x00%d\x00%s\x00%s",
		seq, role, kind, body, at, metaStr, blocksStr))

	return &CleanMessage{
		Seq: seq, Role: role, Kind: kind, Body: body, At: at,
		ExternalID: ext, MetaJSON: metaJSON, BlocksJSON: blocksJSON, Hash: hash,
	}, nil
}
