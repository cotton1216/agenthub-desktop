package sessioncollect

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

// clipBlockText 先做轻量脱敏再按 rune 截断（对齐 journal-blocks.mjs clipBlockText）。
func clipBlockText(text string, maxChars int) string {
	value := redactBlockSecrets(text)
	if utf8.RuneCountInString(value) > maxChars {
		runes := []rune(value)
		return string(runes[:maxChars]) + "\n…（已截断）"
	}
	return value
}

// toolValueToText 把工具参数/输出（字符串、content block 数组、嵌套对象）转成可读纯文本。
func toolValueToText(value any, maxChars int) string {
	if value == nil {
		return ""
	}
	var raw string
	switch v := value.(type) {
	case string:
		raw = v
	case []any:
		parts := make([]string, 0, len(v))
		for _, item := range v {
			switch x := item.(type) {
			case string:
				parts = append(parts, x)
			case map[string]any:
				if s := asString(x["text"]); s != "" {
					parts = append(parts, s)
				} else if s := asString(x["content"]); s != "" {
					parts = append(parts, s)
				} else {
					parts = append(parts, jsonString(item))
				}
			default:
				parts = append(parts, jsonString(item))
			}
		}
		raw = strings.Join(nonEmpty(parts), "\n")
	case map[string]any:
		if out, ok := v["output"]; ok && (asString(out) != "" || isSlice(out)) {
			raw = toolValueToText(out, maxChars*2)
		} else if content, ok := v["content"]; ok && (asString(content) != "" || isSlice(content)) {
			raw = toolValueToText(content, maxChars*2)
		} else if s := asString(v["text"]); s != "" {
			raw = s
		} else {
			raw = jsonString(v)
		}
	default:
		raw = toString(value)
	}
	return clipBlockText(raw, maxChars)
}

// reasoningSummaryText 提取 Codex reasoning.summary 数组里的文本。
func reasoningSummaryText(summary any) string {
	switch v := summary.(type) {
	case string:
		return strings.TrimSpace(v)
	case []any:
		parts := make([]string, 0, len(v))
		for _, item := range v {
			switch x := item.(type) {
			case string:
				if strings.TrimSpace(x) != "" {
					parts = append(parts, x)
				}
			case map[string]any:
				if s := asString(x["text"]); s != "" {
					parts = append(parts, s)
				}
			}
		}
		return strings.TrimSpace(strings.Join(parts, "\n"))
	default:
		return ""
	}
}

// withChatBlocks 生成 meta.blocks：reasoning 摘要在前、正文在后；保留 images 等既有字段。
func withChatBlocks(existing map[string]any, text, reasoning string) map[string]any {
	meta := map[string]any{}
	for k, v := range existing {
		meta[k] = v
	}
	blocks := make([]map[string]any, 0, 2)
	if strings.TrimSpace(reasoning) != "" {
		blocks = append(blocks, map[string]any{"type": "reasoning", "text": clipBlockText(reasoning, MaxCodexReasoningChars)})
	}
	if strings.TrimSpace(text) != "" {
		blocks = append(blocks, map[string]any{"type": "text", "text": clipBlockText(text, MaxCodexBodyChars)})
	}
	if len(blocks) > 0 {
		meta["blocks"] = blocks
	} else {
		delete(meta, "blocks")
	}
	if len(meta) == 0 {
		return nil
	}
	return meta
}

func jsonString(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return toString(v)
	}
	return string(b)
}

func isSlice(v any) bool {
	_, ok := v.([]any)
	return ok
}

func nonEmpty(parts []string) []string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if strings.TrimSpace(p) != "" {
			out = append(out, p)
		}
	}
	return out
}

// stripWhitespace 删除全部空白字符（用于本地行去重的前缀匹配）。
func stripWhitespace(s string) string {
	var b strings.Builder
	for _, r := range s {
		if !isSpaceRune(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isSpaceRune(r rune) bool {
	switch r {
	case ' ', '\t', '\n', '\r', '\v', '\f', 0x85, 0xA0:
		return true
	}
	return false
}

func truncateRunes(s string, n int, suffix string) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	runes := []rune(s)
	return string(runes[:n]) + suffix
}
