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
