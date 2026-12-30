package cloudmarkdown

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// cloudInlineExt 用自定义双波浪删除线解析器替换 goldmark 默认的 extension.Strikethrough：
// goldmark 默认接受单个 ~ 作为定界符，会把 ~/worktrees、67~68 误配成 <s>；
// markdown-it 只认长度恰好为 2 的 ~~。
//
// 裸链/邮箱自动链接不在内联解析器里做，而是在 AST 文本节点上由 linkifyTransformer 完成，
// 见 linkify_transform.go（避免前向搜索劫持 Markdown 链接目标）。
type cloudInlineExt struct{}

func (cloudInlineExt) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithInlineParsers(
			util.Prioritized(doubleTildeParser{}, 500),
		),
	)
}

// ---------------- 自动链接（http(s) 与邮箱）共享扫描助手 ----------------

// 仅识别 http(s)：markdown-it linkify 命中 ftp 后会被 md.validateLink 拒绝而原样保留为文本
// （validateLink = isSafeHref || isSafeImageSrc，ftp 两者都不满足）。scheme 大小写不敏感，
// 但匹配到的原文（含大写）原样保留进 href/label。
var urlSchemeRe = regexp.MustCompile(`(?i)https?://`)

// emailFindRe 匹配邮箱（不锚定行首，便于在窗口内搜索）。
// 允许前导单引号（Python dict 中 'zhang3@x.com' 会把开头引号一并链入，对齐 linkify-it）；
// 本地部分允许 * 以兼容脱敏邮箱 z***@example.com；域名至少一个点，标签允许单字符
// （a@b.c 与 IP 形态 root@10.10.117.5 都可匹配）；“邮箱:数字端口”由调用方另行拒绝。
var emailFindRe = regexp.MustCompile(`'?[A-Za-z0-9._%+\-*]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)+`)

// urlTailAllowedASCII 判断 ASCII 字节是否可作为 URL 组成部分（RFC3986 常见字符）。
func urlTailAllowedASCII(b byte) bool {
	switch {
	case b >= 'a' && b <= 'z', b >= 'A' && b <= 'Z', b >= '0' && b <= '9':
		return true
	}
	switch b {
	case '-', '.', '_', '~', ':', '/', '?', '#', '[', ']', '@', '!', '$', '&',
		'\'', '(', ')', '*', '+', ',', ';', '=', '%', '|', '{', '}':
		return true
	}
	return false
}

// trimBalancedDelimiters 按 linkify-it 的括号/花括号配对规则截断候选 URL：
// 未匹配的闭合符（如 a)bc、a]配置、a}b）在该字符处结束；存在未闭合开符时
// （如 a(bc、a{hook）在最早一个未闭合开符处结束。配对完整的括号（Wikipedia
// 的 Foo_(bar)、IPv6 [::1]:8080、模板 {hook_id}）原样保留。
func trimBalancedDelimiters(raw string) string {
	type openPos struct {
		ch  byte
		pos int
	}
	var stack []openPos
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		switch c {
		case '(', '[', '{':
			stack = append(stack, openPos{c, i})
		case ')', ']', '}':
			want := map[byte]byte{')': '(', ']': '[', '}': '{'}[c]
			if len(stack) == 0 || stack[len(stack)-1].ch != want {
				return raw[:i]
			}
			stack = stack[:len(stack)-1]
		}
	}
	if len(stack) > 0 {
		return raw[:stack[0].pos]
	}
	return raw
}

// scanURLRun 从 line[s:] 的 scheme 起点扫描最长 URL 主体，返回字节长度（含 scheme）。
// Unicode 字母/数字（含中文路径）计入；Unicode 标点/符号（全角逗号、句号、括号等）与空白、
// ASCII 引号/尖括号/反引号/花括号/竖线/反斜杠作为边界停止。
func scanURLRun(line []byte) int {
	i := 0
	for i < len(line) {
		b := line[i]
		if b == '&' && entityBoundaryAt(line, i) {
			break
		}
		if b < 0x80 {
			if !urlTailAllowedASCII(b) {
				break
			}
			i++
			continue
		}
		r, size := utf8.DecodeRune(line[i:])
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) {
			i += size
			continue
		}
		break
	}
	return i
}

// entityBoundaryAt 判断从 i 开始的 HTML 字符引用（如 &quot;、&#34;、&#x22;）
// 解码后是否为 URL 终止字符（引号/尖括号/空白/反引号等）。markdown-it 在 linkify
// 之前先做实体解码，因此工具输出里的 `http://x&quot;` 会在引号处结束；而 &amp;
// 解码为合法的 &，不应截断。未知命名实体保持原样（markdown-it 也不识别）。
func entityBoundaryAt(line []byte, i int) bool {
	if i >= len(line) || line[i] != '&' {
		return false
	}
	j := i + 1
	if j >= len(line) {
		return false
	}
	var cp rune
	if line[j] == '#' {
		j++
		base := 10
		if j < len(line) && (line[j] == 'x' || line[j] == 'X') {
			base = 16
			j++
		}
		start := j
		for j < len(line) {
			c := line[j]
			ok := (base == 10 && c >= '0' && c <= '9') ||
				(base == 16 && ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')))
			if !ok {
				break
			}
			j++
		}
		if j == start || j >= len(line) || line[j] != ';' {
			return false
		}
		n, err := strconv.ParseUint(string(line[start:j]), base, 32)
		if err != nil {
			return false
		}
		cp = rune(n)
	} else {
		start := j
		for j < len(line) && isASCIIAlpha(line[j]) {
			j++
		}
		if j == start || j >= len(line) || line[j] != ';' {
			return false
		}
		switch string(line[start:j]) {
		case "amp":
			cp = '&'
		case "quot":
			cp = '"'
		case "apos":
			cp = '\''
		case "lt":
			cp = '<'
		case "gt":
			cp = '>'
		case "nbsp":
			cp = ' '
		default:
			return false
		}
	}
	if cp < 0x80 {
		return !urlTailAllowedASCII(byte(cp))
	}
	return !unicode.IsLetter(cp) && !unicode.IsDigit(cp) && !unicode.IsMark(cp)
}

func isASCIIAlpha(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

// trimTrailingPunct 按 linkify-it 规则修剪 URL 尾部的句读标点，括号需配对。
func trimTrailingPunct(raw string) string {
	for len(raw) > 0 {
		last := raw[len(raw)-1]
		switch last {
		// 对齐 linkify-it 实测：尾 . , ; ! ? ' * 修剪；冒号/下划线/波浪线是合法 URL 字符，保留。
		case '?', '!', '.', ',', ';', '\'', '*':
			raw = raw[:len(raw)-1]
		case ')':
			if strings.Count(raw, ")") <= strings.Count(raw, "(") {
				return raw
			}
			raw = raw[:len(raw)-1]
		case ']':
			if strings.Count(raw, "]") <= strings.Count(raw, "[") {
				return raw
			}
			raw = raw[:len(raw)-1]
		case ':':
			// 仅当冒号前紧跟单引号（git/shell 报错里的 “<url>':”）时随引号一起剥除；
			// 紧跟单词的尾冒号（a:b:、a/b:）与 “a,:” 按 linkify-it 实测保留。
			if len(raw) >= 2 && raw[len(raw)-2] == '\'' {
				raw = raw[:len(raw)-1]
				continue
			}
			return raw
		default:
			return raw
		}
	}
	return raw
}

// validURLAuthority 做最小主机校验：scheme:// 后必须有非空 host（允许 IP、localhost、单标签）。
func validURLAuthority(raw string) bool {
	rest := raw
	if idx := strings.Index(rest, "://"); idx >= 0 {
		rest = rest[idx+3:]
	}
	if end := strings.IndexAny(rest, "/?#"); end >= 0 {
		rest = rest[:end]
	}
	if at := strings.LastIndex(rest, "@"); at >= 0 {
		rest = rest[at+1:]
	}
	if colon := strings.LastIndex(rest, ":"); colon >= 0 && !strings.Contains(rest[colon+1:], "]") {
		rest = rest[:colon]
	}
	if rest == "" {
		return false
	}
	// linkify-it 主机标签只允许字母/数字/连字符：authority 主机含下划线（如
	// http://agent_ssrf_proxy:3128、http://a_b:8080）不链接。路径/查询里的下划线
	// 已在上面按 /?# 截断，不受影响；userinfo 也已在 @ 处剥除；IPv6 不含下划线。
	if strings.Contains(rest, "_") {
		return false
	}
	// authority 主机里出现编码斜杠/反斜杠（如 http://%2Fvar%2Frun%2Fdocker.sock/_ping，
	// 实为把 Unix socket 路径编码进主机）linkify-it 不链接。
	lower := strings.ToLower(rest)
	if strings.Contains(lower, "%2f") || strings.Contains(lower, "%5c") {
		return false
	}
	// linkify-it 主机校验拒绝空标签/连续点（如 client-...gin.oray.com）；
	// 但保留不完整 IPv4（http://10.10.11 实测仍链接）与 localhost/单标签主机。
	if strings.Contains(rest, "..") || strings.HasPrefix(rest, ".") || strings.HasSuffix(rest, ".") {
		return false
	}
	for _, label := range strings.Split(rest, ".") {
		if label == "" {
			return false
		}
		// DNS 标签不能以连字符开头/结尾（client-... 回退后的 client- 因此仍不链接）。
		if strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return false
		}
	}
	return true
}

// trimMalformedPort 处理 http://host:后缀 形式：端口必须是纯数字；若冒号后到
// authority 结束为非数字（工具输出截断的 http://localhost:...ol），linkify-it 只
// 链接到主机，丢弃冒号及其后内容。IPv6 字面量（含 '['）不做处理。
func trimMalformedPort(raw string) string {
	schemeEnd := strings.Index(raw, "://")
	if schemeEnd < 0 {
		return raw
	}
	authStart := schemeEnd + 3
	authEnd := len(raw)
	if i := strings.IndexAny(raw[authStart:], "/?#"); i >= 0 {
		authEnd = authStart + i
	}
	auth := raw[authStart:authEnd]
	if strings.Contains(auth, "[") {
		return raw
	}
	colon := strings.LastIndex(auth, ":")
	if colon < 0 {
		return raw
	}
	port := auth[colon+1:]
	if port == "" {
		// 空端口（http://host:）linkify-it 只保留到主机，剥掉尾冒号。
		return raw[:authStart+colon]
	}
	for i := 0; i < len(port); i++ {
		if port[i] < '0' || port[i] > '9' {
			return raw[:authStart+colon]
		}
	}
	return raw
}

// resolveURLCandidate 校验 URL 主机；当主机因工具输出截断出现连续点（如
// https://www.kuwo...kw_token=0、https://git...silk-video）而非法时，回退截断到
// 第一个 ".." 之前的合法主机前缀（对齐 linkify-it 的实测行为）。路径中的 ".."
// （如 compare/main...pingdotgg:main）主机本身合法，不会触发回退。
func resolveURLCandidate(raw string) (string, bool) {
	if validURLAuthority(raw) {
		return raw, true
	}
	schemeEnd := strings.Index(raw, "://")
	if schemeEnd < 0 {
		return "", false
	}
	authStart := schemeEnd + 3
	authEnd := len(raw)
	if i := strings.IndexAny(raw[authStart:], "/?#"); i >= 0 {
		authEnd = authStart + i
	}
	auth := raw[authStart:authEnd]
	dot := strings.Index(auth, "..")
	if dot < 0 {
		return "", false
	}
	prefix := raw[:authStart+dot]
	if !validURLAuthority(prefix) {
		return "", false
	}
	return prefix, true
}

// boundaryOK 判断候选起点前一个字节是否为 JS \w 单词字符（字母/数字/下划线）；
// 若是则处于标识符内部，不链接。实测 linkify-it 仅把 [A-Za-z0-9_] 视为阻断前缀，
// '.' 与 '-' 不阻断（如 “a.http://x”“a-http://x”“${X:-http://x}” 仍链接）。
func boundaryOK(line []byte, start int) bool {
	if start == 0 {
		return true
	}
	c := line[start-1]
	if c < 0x80 && isASCIIWordByte(c) {
		return false
	}
	return true
}

func isASCIIWordByte(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		return true
	}
	return c == '_'
}

// isMailNameByte 对齐 linkify-it get_mail_name 字符集（本地部分允许的 ASCII 标点）。
func isMailNameByte(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		return true
	}
	switch c {
	case '-', '!', '#', '$', '%', '&', '\'', '*', '+', '/', '=', '?', '^', '_', '`', '{', '|', '}', '~', '.':
		return true
	}
	return false
}

// emailPrefixStart 对齐 linkify-it mail_name_validator 的前导边界：
// 先向前回吞连续的 mail-name 字符（兼容 **脱敏/强调星号、引号、路径斜杠、等号等
// 位于 Text 节点外或同段内的前缀，如 oymy/487008159@qq.com、
// /tmp/ruyi-icon/icon_128x128@2x.png、email='zhang3@x.com），再要求前一字符为
// 行首、>、<、｜(U+FF5C)、双引号、ASCII 左括号，或 Unicode 分隔符/控制符。
// 返回回吞后的绝对起点；边界不合法返回 -1。
func emailPrefixStart(source []byte, start int) int {
	i := start
	for i > 0 && isMailNameByte(source[i-1]) {
		i--
	}
	if i == 0 {
		return 0
	}
	r, _ := utf8.DecodeLastRune(source[:i])
	switch r {
	case '>', '<', '｜', '"', '(':
		return i
	}
	if unicode.Is(unicode.Zs, r) || unicode.Is(unicode.Zl, r) ||
		unicode.Is(unicode.Zp, r) || unicode.Is(unicode.Cc, r) {
		return i
	}
	return -1
}

// emailTrailingOK 对齐 linkify-it host_terminator：邮箱主机后若紧跟下划线
// （如 npm 包路径 prisma+client@6.19.3_prisma@…）则不是独立邮箱，不链接。
func emailTrailingOK(source []byte, absEnd int) bool {
	if absEnd >= len(source) {
		return true
	}
	return source[absEnd] != '_'
}

// ---------------- 双波浪删除线（只认 ~~） ----------------

type doubleTildeParser struct{}

func (doubleTildeParser) Trigger() []byte { return []byte{'~'} }

func (doubleTildeParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	before := block.PrecendingCharacter()
	line, segment := block.PeekLine()
	node := parser.ScanDelimiter(line, before, 2, doubleTildeProcessor{})
	if node == nil || node.OriginalLength != 2 || before == '~' {
		return nil
	}
	node.Segment = segment.WithStop(segment.Start + node.OriginalLength)
	block.Advance(node.OriginalLength)
	pc.PushDelimiter(node)
	return node
}

func (doubleTildeParser) CloseBlock(parent ast.Node, pc parser.Context) {}

type doubleTildeProcessor struct{}

func (doubleTildeProcessor) IsDelimiter(b byte) bool { return b == '~' }

func (doubleTildeProcessor) CanOpenCloser(opener, closer *parser.Delimiter) bool {
	return opener.Char == closer.Char
}

func (doubleTildeProcessor) OnMatch(consumes int) ast.Node {
	return extast.NewStrikethrough()
}
