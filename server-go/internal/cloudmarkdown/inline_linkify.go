package cloudmarkdown

import (
	"regexp"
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

// cloudInlineExt 用对齐 markdown-it 15 + linkify-it 6 的自定义解析器替换
// goldmark 默认的 extension.Linkify 与 extension.Strikethrough：
//
//   - linkify：goldmark 默认只在空格/(*) _ ~ ( 之后触发，且要求 URL 紧接触发字符，
//     全角标点（：，）或 ASCII 引号后紧贴的 http(s) 链接不会被识别；默认 URL 正则还要求
//     字母 TLD，不匹配 127.0.0.1 等 IP。goldmark 内联分发只在空白/ASCII 标点/行首查询
//     解析器（句中字母触发字节不会被查询），因此这里在空格/行首触发后，于当前行一个有界
//     窗口内向后查找第一个合法 URL/邮箱，并把触发字符与中间的普通文本作为 Text 节点输出。
//   - 删除线：goldmark 默认接受单个 ~ 作为定界符，会把 ~/worktrees、67~68 误配成 <s>；
//     markdown-it 只认长度恰好为 2 的 ~~。
type cloudInlineExt struct{}

func (cloudInlineExt) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithInlineParsers(
			util.Prioritized(autoLinkParser{}, 990),
			util.Prioritized(doubleTildeParser{}, 500),
		),
	)
}

// autoLinkSearchWindow 限制每次触发向后搜索的字节数，避免长行上每个空格都全量扫描（O(n²)）。
// 触发空格到 URL/邮箱之间通常只有很短的中文标签或 JSON 转义前缀。
const autoLinkSearchWindow = 1024

// stopInGapBytes 是“触发位置到候选链接之间”一旦出现就放弃本次搜索的语法起始字节：
// 这些位置由优先级更高的代码/数学/链接/HTML/强调解析器负责，不能越界吞掉。
var stopInGapBytes = []byte{'`', '$', '<', '!', '*', '_', '~', '\\'}

// ---------------- 自动链接（http(s) 与邮箱） ----------------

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
		'\'', '(', ')', '*', '+', ',', ';', '=', '%', '|':
		return true
	}
	return false
}

// scanURLRun 从 line[s:] 的 scheme 起点扫描最长 URL 主体，返回字节长度（含 scheme）。
// Unicode 字母/数字（含中文路径）计入；Unicode 标点/符号（全角逗号、句号、括号等）与空白、
// ASCII 引号/尖括号/反引号/花括号/竖线/反斜杠作为边界停止。
func scanURLRun(line []byte) int {
	i := 0
	for i < len(line) {
		b := line[i]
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
	if rest == "" {
		return false
	}
	if colon := strings.LastIndex(rest, ":"); colon >= 0 && !strings.Contains(rest[colon+1:], "]") {
		rest = rest[:colon]
	}
	return rest != ""
}

// boundaryOK 判断候选起点前一个字节是否为 ASCII 单词字符（若是则处于标识符内部，不链接）。
func boundaryOK(line []byte, start int) bool {
	if start == 0 {
		return true
	}
	c := line[start-1]
	if c < 0x80 && (isASCIIWordByte(c)) {
		return false
	}
	return true
}

func isASCIIWordByte(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		return true
	}
	return c == '_' || c == '.' || c == '-'
}

func gapHasStop(line []byte, start int) bool {
	if start <= 0 {
		return false
	}
	gap := line[:start]
	for _, b := range stopInGapBytes {
		if strings.IndexByte(string(gap), b) >= 0 {
			return true
		}
	}
	return false
}

type autoLinkParser struct{}

func (autoLinkParser) Trigger() []byte {
	// ' ' 表示任意空白与行首（goldmark 分发约定）；其余为常见的、可紧贴 URL 之前的开引号/括号/分隔符，
	// 覆盖行首直接是 "https://、(http://、{&quot;url&quot;:&quot;https:// 等无空格场景。
	return []byte{' ', '"', '\'', '(', '[', '{', ':', ';', ',', '='}
}

func (autoLinkParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	if pc.IsInLinkLabel() {
		return nil
	}
	line, segment := block.PeekLine()
	if len(line) == 0 {
		return nil
	}
	limit := len(line)
	if limit > autoLinkSearchWindow {
		limit = autoLinkSearchWindow
	}

	type candidate struct {
		start, end int
		email      bool
	}
	var best *candidate

	consider := func(start, end int, email bool) {
		if start < 0 || end <= start || end > len(line) {
			return
		}
		if !boundaryOK(line, start) || gapHasStop(line, start) {
			return
		}
		if best == nil || start < best.start || (start == best.start && end > best.end) {
			best = &candidate{start: start, end: end, email: email}
		}
	}

	// URL 候选
	for _, loc := range urlSchemeRe.FindAllIndex(line[:limit], -1) {
		s := loc[0]
		run := scanURLRun(line[s:])
		if run <= len("http://") {
			continue
		}
		raw := trimTrailingPunct(string(line[s : s+run]))
		if !validURLAuthority(raw) {
			continue
		}
		// 对齐 markdown-it md.validateLink：不安全的自动链接（如未来加入的 ftp）不生成 token，
		// 整段按普通文本保留，而不是渲染成 md-text-link span。
		if !IsSafeHref(raw) && !IsSafeImageSrc(raw) {
			continue
		}
		consider(s, s+len(raw), false)
	}
	// 邮箱候选
	for _, loc := range emailFindRe.FindAllIndex(line[:limit], -1) {
		s, e := loc[0], loc[1]
		raw := trimTrailingPunct(string(line[s:e]))
		if !strings.Contains(raw, "@") {
			continue
		}
		end := s + len(raw)
		// linkify-it 规则：邮箱后紧跟 “:数字”（如 host:port，root@1.2.3.4:22）时不按邮箱链接，
		// 整段保留为文本（与线上部署版 cloud-markdown 输出一致）。
		if end < len(line) && line[end] == ':' && end+1 < len(line) &&
			line[end+1] >= '0' && line[end+1] <= '9' {
			continue
		}
		consider(s, end, true)
	}

	if best == nil {
		return nil
	}

	// 输出触发字符到候选之间的普通文本前缀（调度器已合并触发位置之前的文本）。
	if best.start > 0 {
		prefix := text.NewSegment(segment.Start, segment.Start+best.start)
		ast.MergeOrAppendTextSegment(parent, prefix)
	}

	absStart := segment.Start + best.start
	absEnd := segment.Start + best.end
	block.Advance(best.end)

	if best.email {
		email := string(line[best.start:best.end])
		link := ast.NewLink()
		link.Destination = []byte("mailto:" + email)
		link.AppendChild(link, ast.NewTextSegment(text.NewSegment(absStart, absEnd)))
		return link
	}
	return ast.NewAutoLink(ast.AutoLinkURL, ast.NewTextSegment(text.NewSegment(absStart, absEnd)))
}

func (autoLinkParser) CloseBlock(parent ast.Node, pc parser.Context) {}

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
