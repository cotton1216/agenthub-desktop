package cloudsync

import (
	"regexp"
	"strings"
)

// 脱敏规则逐字对齐 src/cloud/redact.mjs：宁可多掩码疑似凭据，也不让真实
// Token / 私钥上传到服务器；保留键名与上下文可读性。

type redactRule struct {
	name string
	re   *regexp.Regexp
	// tmpl 非空时用 ReplaceAllString 模板替换；否则使用 fn 自定义替换。
	tmpl string
	fn   func(match string, groups []string) string
}

var redactRules = []redactRule{
	{
		name: "private-key",
		re:   regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----`),
		tmpl: "[已脱敏私钥块]",
	},
	{
		name: "jwt",
		re:   regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`),
		tmpl: "<REDACTED_JWT>",
	},
	{
		name: "sk",
		re:   regexp.MustCompile(`\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b`),
		tmpl: "sk-<REDACTED>",
	},
	{
		name: "gh",
		re:   regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{20,}\b`),
		tmpl: "gh_<REDACTED>",
	},
	{
		name: "slack",
		re:   regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
		tmpl: "xox-<REDACTED>",
	},
	{
		name: "aws-ak",
		re:   regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
		tmpl: "AKIA<REDACTED>",
	},
	{
		name: "ah-token",
		re:   regexp.MustCompile(`\bahcs_[A-Za-z0-9_-]{20,}\b`),
		tmpl: "ahcs_<REDACTED>",
	},
	{
		name: "bearer",
		re:   regexp.MustCompile(`\b(Bearer\s+)[A-Za-z0-9._~+-]{20,}\b`),
		tmpl: "${1}<REDACTED>",
	},
	// JSON 风格键名："api_key":"value"（Node 原版因键名闭合引号位于冒号前而漏匹配，这里补强）。
	{
		name: "kv-secret-json",
		re:   regexp.MustCompile(`(?i)"(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|token|secret)"\s*:\s*"([^"]{10,})"`),
		tmpl: `"$1":"<REDACTED>"`,
	},
	// 键值型凭据：双引号值（RE2 不支持反向引用，故引号类型拆成两条）。
	{
		name: "kv-secret-dq",
		re:   regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|token|secret)\b(\s*[=:]\s*)"([^"]{10,})"`),
		fn:   kvSecretReplace,
	},
	{
		name: "kv-secret-sq",
		re:   regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|token|secret)\b(\s*[=:]\s*)'([^']{10,})'`),
		fn:   kvSecretReplace,
	},
	// 无引号值：引号规则先跑，已消费的引号值不会落到这里；遇到 & ? ; 等 URL/语句分隔符停止，避免吞掉后续参数。
	{
		name: "kv-secret-bare",
		re:   regexp.MustCompile(`(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|token|secret)\b(\s*[=:]\s*)([^\s"'` + "`" + `&?;]{10,})`),
		fn:   kvSecretReplace,
	},
}

var placeholderPrefixes = []string{"<", "your-", "xxx", "*", "${"}

func isPlaceholderValue(v string) bool {
	lower := strings.ToLower(v)
	for _, p := range placeholderPrefixes {
		if strings.HasPrefix(lower, p) {
			return true
		}
	}
	return false
}

// kvSecretReplace 对齐 Node 回调：已是占位符（<...、your-、xxx、*、${...}）的值保持原样。
func kvSecretReplace(match string, groups []string) string {
	// groups: [full, key, sep, value]
	if len(groups) < 4 {
		return match
	}
	key, sep, val := groups[1], groups[2], groups[3]
	if isPlaceholderValue(val) {
		return match
	}
	quote := ""
	if strings.HasPrefix(match, key) {
		// 保留原引号：根据匹配文本中分隔符后一个字符判断。
		rest := match[len(key)+len(sep):]
		if strings.HasPrefix(rest, `"`) || strings.HasPrefix(rest, `'`) {
			quote = string(rest[0])
		}
	}
	return key + sep + quote + "<REDACTED>" + quote
}

// RedactSecretsWithCount 返回脱敏后文本与命中条数。
func RedactSecretsWithCount(input string) (string, int) {
	text := input
	count := 0
	for _, rule := range redactRules {
		matches := rule.re.FindAllStringIndex(text, -1)
		if len(matches) == 0 {
			continue
		}
		count += len(matches)
		if rule.fn != nil {
			text = rule.re.ReplaceAllStringFunc(text, func(match string) string {
				groups := rule.re.FindStringSubmatch(match)
				return rule.fn(match, groups)
			})
		} else {
			text = rule.re.ReplaceAllString(text, rule.tmpl)
		}
	}
	return text, count
}

// RedactSecrets 返回脱敏后文本。
func RedactSecrets(input string) string {
	out, _ := RedactSecretsWithCount(input)
	return out
}
