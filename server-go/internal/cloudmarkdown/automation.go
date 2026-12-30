package cloudmarkdown

import (
	"regexp"
	"strings"
)

// AutomationMessage 是 Codex 自动规划指令 / 心跳回执的结构化结果。
type AutomationMessage struct {
	Kind         string // "instruction" | "heartbeat"
	Instructions string // instruction
	Before       string // heartbeat 前置说明（已 trim）
	Decision     string
	Message      string
}

var (
	heartbeatRe = regexp.MustCompile(`(?s)<heartbeat>(.*?)</heartbeat>`)
	tagValueRe  = map[string]*regexp.Regexp{}
	fenceRe     = regexp.MustCompile("(?m)^[ \t]*```")
)

func init() {
	for _, tag := range []string{"instructions", "decision", "message"} {
		tagValueRe[tag] = regexp.MustCompile(`(?s)<` + tag + `>(.*?)</` + tag + `>`)
	}
}

func decodeXMLEntities(s string) string {
	s = strings.ReplaceAll(s, "&lt;", "<")
	s = strings.ReplaceAll(s, "&gt;", ">")
	s = strings.ReplaceAll(s, "&quot;", "\"")
	s = strings.ReplaceAll(s, "&apos;", "'")
	s = strings.ReplaceAll(s, "&amp;", "&")
	return s
}

func tagValue(inner, tag string) string {
	re := tagValueRe[tag]
	m := re.FindStringSubmatch(inner)
	if m == nil {
		return ""
	}
	return strings.TrimSpace(decodeXMLEntities(m[1]))
}

func isInsideCodeFence(textBefore string) bool {
	return len(fenceRe.FindAllStringIndex(textBefore, -1))%2 == 1
}

// ParseAutomationMessage 移植 parseAutomationMessage；普通消息返回 nil。
func ParseAutomationMessage(input string) *AutomationMessage {
	raw := strings.TrimSpace(input)
	if raw == "" {
		return nil
	}

	const instrOpen = "<external_automation_run>"
	const instrClose = "</external_automation_run>"
	if strings.HasPrefix(raw, instrOpen) && strings.HasSuffix(raw, instrClose) {
		inner := raw[len(instrOpen) : len(raw)-len(instrClose)]
		instructions := tagValue(inner, "instructions")
		if instructions == "" {
			return nil
		}
		return &AutomationMessage{Kind: "instruction", Instructions: instructions}
	}

	if !strings.Contains(raw, "<heartbeat>") || !strings.HasSuffix(raw, "</heartbeat>") {
		return nil
	}

	found := (*AutomationMessage)(nil)
	// 手工遍历以获得每个匹配的起止位置（FindAllStringSubmatchIndex）。
	matches := heartbeatRe.FindAllStringSubmatchIndex(raw, -1)
	for _, loc := range matches {
		mStart, mEnd := loc[0], loc[1]
		lineStart := strings.LastIndexByte(raw[:mStart], '\n') + 1
		linePrefix := raw[lineStart:mStart]
		if strings.TrimSpace(linePrefix) != "" {
			continue
		}
		if strings.TrimSpace(raw[mEnd:]) != "" {
			continue
		}
		if isInsideCodeFence(raw[:mStart]) {
			continue
		}
		inner := raw[loc[2]:loc[3]]
		decision := tagValue(inner, "decision")
		message := tagValue(inner, "message")
		if decision == "" || message == "" {
			continue
		}
		found = &AutomationMessage{
			Kind:     "heartbeat",
			Before:   strings.TrimSpace(raw[:mStart]),
			Decision: decision,
			Message:  message,
		}
	}
	return found
}

// DecisionBadge 移植 decisionBadge。
func DecisionBadge(decision string) string {
	upper := strings.ToUpper(strings.TrimSpace(decision))
	switch upper {
	case "DONT_NOTIFY":
		return `<span class="md-auto-pill is-silent">静默</span>`
	case "NOTIFY":
		return `<span class="md-auto-pill is-notify">需通知</span>`
	default:
		label := strings.TrimSpace(decision)
		if label == "" {
			label = "已记录"
		}
		return `<span class="md-auto-pill">` + escapeHTML(label) + `</span>`
	}
}
