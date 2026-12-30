package cloudmarkdown

import (
	"sort"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
)

// linkifyTransformer 在 AST 文本节点上做裸链/邮箱自动链接，对齐 markdown-it 的
// linkify 后处理（它在 inline 解析产出的 text token 上扫描，而不是在触发字符处前向搜索）。
//
// 为什么不能用“行首/空格触发 + 向后找 URL”的内联解析器：
// 当一行以中文等非 ASCII 字符开头时，goldmark 只在虚拟的行首触发位查询解析器，
// 前向搜索会把同一段后面 Markdown 链接 [文字](https://...) 的目标 URL 当成裸链劫持，
// 输出字面量 “[文字](<a href=...>url</a>)”。改为在已解析的文本游程上扫描后，
// Markdown 链接的目标只存在于 ast.Link.Destination（不是文本节点），链接标签文本位于
// ast.Link/AutoLink 子树内（整体跳过），因此结构上不可能误吞链接语法。
type linkifyTransformer struct{}

type linkReplacement struct {
	parent ast.Node
	old    []*ast.Text
	nodes  []ast.Node
}

func (linkifyTransformer) Transform(doc *ast.Document, reader text.Reader, pc parser.Context) {
	source := reader.Source()
	var replacements []linkReplacement

	// 每个节点只处理它的“直接子节点中连续的 *ast.Text 游程”。
	// 必须合并相邻 Text：goldmark 的内联分发在遇到 _ ~ * 等触发字节时会先 flush 文本，
	// 即使强调/删除线解析器最终返回 nil（单个下划线、单个波浪线），也会把一个 URL 切成
	// 多个相邻 Text 节点（如 copy_link%E7… 被截成 copy_ 与 link%E7…）。这些碎片之间没有
	// 任何真实内联节点，且源码区间连续，合并后再扫描才能完整识别 URL。
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		// 链接/自动链接/图片/代码子树整体跳过：
		//   - Link 目标只存在于 Destination（不是文本节点），标签文本在 Link 子树内，不能二次链接；
		//   - AutoLink 标签是 URL 本身；图片 alt 只进 alt 属性；代码内 URL 必须原样保留。
		switch n.(type) {
		case *ast.Link, *ast.AutoLink, *ast.Image,
			*ast.CodeSpan, *ast.FencedCodeBlock, *ast.CodeBlock:
			return ast.WalkSkipChildren, nil
		}

		var run []*ast.Text
		flush := func() {
			if len(run) > 0 {
				replacements = append(replacements, buildRunReplacements(run, source)...)
			}
			run = nil
		}
		for c := n.FirstChild(); c != nil; c = c.NextSibling() {
			if tx, ok := c.(*ast.Text); ok {
				run = append(run, tx)
				continue
			}
			flush()
		}
		flush()
		return ast.WalkContinue, nil
	})

	// 遍历结束后再统一替换，避免在 Walk 过程中改动兄弟节点。
	for _, r := range replacements {
		if r.parent == nil || len(r.old) == 0 {
			continue
		}
		first := r.old[0]
		for _, nn := range r.nodes {
			r.parent.InsertBefore(r.parent, first, nn)
		}
		for _, old := range r.old {
			r.parent.RemoveChild(r.parent, old)
		}
	}
}

// buildRunReplacements 处理一个同父相邻 Text 游程。
//
// goldmark 会在 _ * ~ [ ] 等触发字节处先 flush 文本，即使定界符最终没有配对成
// 强调/链接节点，也会把同一行 URL 切成多个零空隙相邻的 Text；而段落内的软/硬换行
// 会在相邻 Text 之间留下一个 "\n" 空隙。因此不能用“整段必须完全连续”的全有全无
// 判定（否则多行段落会退化为逐节点扫描，下划线/方括号后的 URL 碎片全部丢失）。
// 这里按空隙分组：空空隙或仅含未配对定界符字节的空隙可桥接合并；换行等其它空隙
// 作为分组边界，每组独立扫描并携带本组末尾的换行标志。
func buildRunReplacements(run []*ast.Text, source []byte) []linkReplacement {
	var out []linkReplacement
	var group []*ast.Text
	flushGroup := func() {
		if len(group) == 0 {
			return
		}
		out = append(out, processTextGroup(group, source)...)
		group = nil
	}
	for i, tx := range run {
		if i > 0 {
			gap := source[run[i-1].Segment.Stop:tx.Segment.Start]
			if !bridgeableGap(gap) {
				flushGroup()
			}
		}
		group = append(group, tx)
	}
	flushGroup()
	return out
}

// bridgeableGap 判断相邻 Text 段之间的源码空隙是否可跨段合并。
// 空空隙（定界符仍包含在段尾）或仅含未配对的强调/链接定界符字节时可桥接；
// 换行/空白及其它真实内容字节不可桥接（换行由 HardLineBreak 标志表达）。
func bridgeableGap(gap []byte) bool {
	for _, b := range gap {
		switch b {
		case '_', '*', '~', '[', ']':
		default:
			return false
		}
	}
	return true
}

func processTextGroup(group []*ast.Text, source []byte) []linkReplacement {
	first, last := group[0], group[len(group)-1]
	base, end := first.Segment.Start, last.Segment.Stop
	if base < 0 || end > len(source) || end < base {
		return nil
	}
	merged := source[base:end]
	spans := findLinkSpans(merged, base, source)
	if len(spans) == 0 {
		return nil
	}
	soft, hard := runBreakFlags(group)
	if rep, ok := makeReplacement(first.Parent(), group, merged, base, spans, soft, hard); ok {
		return []linkReplacement{rep}
	}
	return nil
}

// runBreakFlags 汇总一个 Text 游程的行尾换行标志。连续游程来自同一源码行，
// 只有最后一个片段携带标志；这里做 OR 以兼容碎片拆分。
func runBreakFlags(run []*ast.Text) (soft, hard bool) {
	for _, tx := range run {
		if tx.SoftLineBreak() {
			soft = true
		}
		if tx.HardLineBreak() {
			hard = true
		}
	}
	return soft, hard
}

// makeReplacement 依据合并文本与区间生成普通文本/自动链接/邮箱链接节点序列。
// soft/hard 是原游程行尾的换行标志，必须挂到替换序列末尾，否则含链接的行尾 <br> 会丢失。
func makeReplacement(parent ast.Node, old []*ast.Text, merged []byte, base int, spans []linkSpan, soft, hard bool) (linkReplacement, bool) {
	var nodes []ast.Node
	prev := 0
	for _, sp := range spans {
		if sp.start > prev {
			nodes = append(nodes, &ast.Text{
				Segment: text.Segment{Start: base + prev, Stop: base + sp.start},
			})
		}
		seg := text.NewSegment(base+sp.start, base+sp.end)
		if sp.email {
			email := string(merged[sp.start:sp.end])
			link := ast.NewLink()
			link.Destination = []byte("mailto:" + email)
			link.AppendChild(link, ast.NewTextSegment(seg))
			nodes = append(nodes, link)
		} else {
			nodes = append(nodes, ast.NewAutoLink(ast.AutoLinkURL, ast.NewTextSegment(seg)))
		}
		prev = sp.end
	}
	if prev < len(merged) {
		nodes = append(nodes, &ast.Text{
			Segment: text.Segment{Start: base + prev, Stop: base + len(merged)},
		})
	}
	if len(nodes) == 0 {
		return linkReplacement{}, false
	}
	if soft || hard {
		// 换行必须在链接/自动链接节点之外（与 markdown-it 一致：<a>…</a><br>）。
		// 若末尾已是普通 Text，直接挂标志；否则补一个零长度 Text 作为 <br> 载体。
		if last, ok := nodes[len(nodes)-1].(*ast.Text); ok {
			last.SetSoftLineBreak(soft)
			last.SetHardLineBreak(hard)
		} else {
			sentinel := &ast.Text{Segment: text.Segment{Start: base + len(merged), Stop: base + len(merged)}}
			sentinel.SetSoftLineBreak(soft)
			sentinel.SetHardLineBreak(hard)
			nodes = append(nodes, sentinel)
		}
	}
	return linkReplacement{parent: parent, old: old, nodes: nodes}, true
}

type linkSpan struct {
	start, end int
	email      bool
}

// findLinkSpans 在单个 Text 游程的字节 raw 内找出所有互不重叠的自动链接区间。
// absBase 是 raw[0] 在整篇 source 中的绝对偏移，用于读取候选前一个字符与邮箱端口后缀。
func findLinkSpans(raw []byte, absBase int, source []byte) []linkSpan {
	type candidate struct {
		start, end int
		email      bool
	}
	var candidates []candidate

	// http(s) URL 候选
	for _, loc := range urlSchemeRe.FindAllIndex(raw, -1) {
		s := loc[0]
		run := scanURLRun(raw[s:])
		if run <= len("http://") {
			continue
		}
		trimmed := trimBalancedDelimiters(string(raw[s : s+run]))
		trimmed = trimTrailingPunct(trimmed)
		trimmed = trimMalformedPort(trimmed)
		resolved, ok := resolveURLCandidate(trimmed)
		if !ok {
			continue
		}
		// 对齐 markdown-it validateLink：不安全协议（如 ftp）不生成链接，整段保留为文本。
		if !IsSafeHref(resolved) && !IsSafeImageSrc(resolved) {
			continue
		}
		if !boundaryOK(source, absBase+s) {
			continue
		}
		candidates = append(candidates, candidate{s, s + len(resolved), false})
	}

	// 邮箱候选
	for _, loc := range emailFindRe.FindAllIndex(raw, -1) {
		s, e := loc[0], loc[1]
		email := trimTrailingPunct(string(raw[s:e]))
		if !containsByte(email, '@') {
			continue
		}
		end := s + len(email)
		absEnd := absBase + end
		// linkify-it 规则：邮箱后紧跟 “:数字”（host:port，如 root@10.10.117.5:22）时不按邮箱链接。
		if absEnd < len(source) && source[absEnd] == ':' &&
			absEnd+1 < len(source) && source[absEnd+1] >= '0' && source[absEnd+1] <= '9' {
			continue
		}
		if !emailTrailingOK(source, absEnd) {
			continue
		}
		// 向前回吞路径/等号/引号等前缀（oymy/487@…、/tmp/…@2x.png、email='…）。
		extAbs := emailPrefixStart(source, absBase+s)
		if extAbs < 0 {
			continue
		}
		extStart := extAbs - absBase
		if extStart < 0 || extStart > end {
			continue
		}
		candidates = append(candidates, candidate{extStart, end, true})
	}

	// 同一起点时优先更长的匹配（URL 通常覆盖其中的邮箱子串）；再按起点升序贪心去重叠。
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].start != candidates[j].start {
			return candidates[i].start < candidates[j].start
		}
		return candidates[i].end > candidates[j].end
	})
	var spans []linkSpan
	lastEnd := 0
	for _, c := range candidates {
		if c.start < lastEnd {
			continue
		}
		spans = append(spans, linkSpan{c.start, c.end, c.email})
		lastEnd = c.end
	}
	return spans
}

func containsByte(s string, b byte) bool {
	for i := 0; i < len(s); i++ {
		if s[i] == b {
			return true
		}
	}
	return false
}
