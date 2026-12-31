package sessioncollect

import (
	"regexp"
)

const secretMask = "[已隐藏]"

var (
	// 完整脱敏规则，对齐 src/codex-sessions.mjs redactSecrets。
	reBearer = regexp.MustCompile(`(?i)\b(bearer\s+)[a-z0-9._~+/=-]{12,}`)
	reSk     = regexp.MustCompile(`\bsk-[a-z0-9_-]{16,}\b`)
	reGH     = regexp.MustCompile(`\b(?:ghp|gho|ghu|ghs|ghr)_[a-z0-9]{20,}\b`)
	reGHPAT  = regexp.MustCompile(`\bgithub_pat_[a-z0-9_]{20,}\b`)
	reSlack  = regexp.MustCompile(`\bxox[baprs]-[a-z0-9-]{10,}\b`)
	reQuery  = regexp.MustCompile(`([?&](?:token|key|secret|password|access_token)=)[^&\s#]+`)
	reKV     = regexp.MustCompile(`(?i)\b((?:api[_-]?key|access[_-]?token|secret|password|passwd|token)\s*[:=]\s*)(?:"[^"]+"|'[^']+'|[^\s,;]+)`)

	// 工具内容使用的轻量脱敏，对齐 journal-blocks.mjs redactBlockSecrets。
	reBlockSk     = regexp.MustCompile(`\b(sk-[A-Za-z0-9_-]{16,})\b`)
	reBlockBearer = regexp.MustCompile(`(?i)(Bearer\s+)([A-Za-z0-9._~-]{12,})`)
	reBlockKV     = regexp.MustCompile(`(?i)((?:api[_-]?key|access[_-]?token|secret|password|authorization)\s*[:=]\s*["']?)([^\s"']{12,})`)
)

// redactSecrets 脱敏聊天正文/标题中的凭据。
func redactSecrets(input string) string {
	if input == "" {
		return ""
	}
	input = reBearer.ReplaceAllString(input, "${1}"+secretMask)
	input = reSk.ReplaceAllString(input, secretMask)
	input = reGH.ReplaceAllString(input, secretMask)
	input = reGHPAT.ReplaceAllString(input, secretMask)
	input = reSlack.ReplaceAllString(input, secretMask)
	input = reQuery.ReplaceAllString(input, "${1}"+secretMask)
	input = reKV.ReplaceAllString(input, "${1}"+secretMask)
	return input
}

func redactBlockSecrets(input string) string {
	if input == "" {
		return ""
	}
	input = reBlockSk.ReplaceAllString(input, secretMask)
	input = reBlockBearer.ReplaceAllString(input, "${1}"+secretMask)
	input = reBlockKV.ReplaceAllString(input, "${1}"+secretMask)
	return input
}
