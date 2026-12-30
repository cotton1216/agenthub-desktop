package cloudmarkdown

import (
	"bytes"
	"regexp"
	"strings"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
)

// 自定义内联节点 Kind。
var (
	KindMath     = ast.NewNodeKind("CloudMath")
	KindImageTag = ast.NewNodeKind("CloudImageTag")
	KindFileChip = ast.NewNodeKind("CloudFileChip")
	KindTaskBox  = ast.NewNodeKind("CloudTaskBox")
)

type mathNode struct {
	ast.BaseInline
	content string
	block   bool
}

func (n *mathNode) Kind() ast.NodeKind { return KindMath }
func (*mathNode) Dump([]byte, int)     {}

type imageTagNode struct {
	ast.BaseInline
	src string
	alt string
}

func (n *imageTagNode) Kind() ast.NodeKind { return KindImageTag }
func (*imageTagNode) Dump([]byte, int)     {}

type fileChipNode struct {
	ast.BaseInline
	sha   string
	label string
}

func (n *fileChipNode) Kind() ast.NodeKind { return KindFileChip }
func (*fileChipNode) Dump([]byte, int)     {}

type taskBoxNode struct {
	ast.BaseInline
	checked bool
}

func (n *taskBoxNode) Kind() ast.NodeKind { return KindTaskBox }
func (*taskBoxNode) Dump([]byte, int)     {}

var (
	singleMathRe = regexp.MustCompile(`^\$([^\s$](?:[^\n$]*?[^\s$])?)\$`)
	imageTagRe   = regexp.MustCompile(`(?i)^<image\s+[^<>]*?(?:url|src)\s*=\s*("([^"]+)"|'([^']+)')[^<>]*?\/?\s*>`)
	imageTagFind = regexp.MustCompile(`(?i)<image\s+[^<>]*?(?:url|src)\s*=\s*("([^"]+)"|'([^']+)')[^<>]*?\/?\s*>`)
	taskPrefixRe = regexp.MustCompile(`^\[([ xX])\]\s+`)
)

// ---------------- 行内解析器：数学公式（优先级 150，介于 code span 100 与 link 200 之间） ----------------

type mathParser struct{}

func (mathParser) Trigger() []byte { return []byte{'$'} }

func (mathParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	source := block.Source()
	rest, _ := block.PeekLine()
	if len(rest) == 0 || rest[0] != '$' {
		return nil
	}
	// markdown-it 中 linkify 规则先于 cloud_math 执行：裸 URL（含 $ref 等）整体被
	// linkify-it 吞为链接，不会触发数学公式。Go 侧 linkify 是 AST 后置转换，若这里
	// 先把 URL 内的 $...$ 切成 math 节点，URL 会被截断。检测到当前 $ 位于一个
	// http(s) URL 连续字符段内时放弃数学解析，交给后续 linkifyTransformer 整链化。
	_, seg := block.Position()
	if mathInsideURL(source, seg.Start) {
		return nil
	}
	if len(rest) >= 2 && rest[1] == '$' {
		// 对齐 markdown-it cloud_math：$$ 块数学用 indexOf 从当前段全文（含段落内换行）
		// 查找闭合 $$，因此允许公式跨多行（break 硬换行段落里的 $$\n...\n$$）。
		if node, ok := parseBlockMath(block, source, rest, seg); ok {
			return node
		}
		return nil
	}
	m := singleMathRe.FindSubmatch(rest)
	if m == nil {
		return nil
	}
	block.Advance(len(m[0]))
	return &mathNode{content: string(m[1])}
}

// parseBlockMath 解析从当前位置 “$$” 开始的块数学，闭合 “$$” 允许出现在后续行。
//
// 不能用一次性 block.Advance(源码偏移) 跨换行：内联解析拿到的是 *text.blockReader，
// 它的 Advance 跨行时通过 AdvanceLine 跳到下一个段落 segment，而续行行首被 goldmark
// 当作缩进剥除的空格不属于任何 segment。按原始字节数一次性推进时，这些被跳过的缩进
// 不消耗推进额度，剩余额度会在新行 segment 内多走，吞掉闭合 “$$” 之后的正文（实测
// 两行缩进场景会丢 “{B”）。因此这里逐行 PeekLine，只在当前行 segment 内定位闭合，
// 并用 SetPosition 精确落到闭合 “$$” 之后。找不到闭合时返回 ok=false，由 goldmark
// 内联主循环把位置恢复到 Parse 调用前。
func parseBlockMath(block text.Reader, source, firstLine []byte, firstSeg text.Segment) (ast.Node, bool) {
	const maxContent = 20_000
	const maxLines = 200
	mathClose := []byte("$$")

	// closeAbs 为闭合 “$$” 首字节在 source 中的绝对偏移；content 始终直接从原始
	// source 切片，以保留续行行首缩进与换行（goldmark 的行 segment 会剥除缩进）。
	closeAbs := -1
	closeSeg := firstSeg
	closeLine, _ := block.Position()

	// 1) 闭合在当前行：firstLine 从开头的 “$$” 起。
	if j := bytes.Index(firstLine[2:], mathClose); j >= 0 {
		closeAbs = firstSeg.Start + 2 + j
		closeSeg = firstSeg
	} else {
		// 2) 闭合在后续行：逐行推进，只在当前行 segment 内定位闭合。
		for lines := 0; lines < maxLines && closeAbs < 0; lines++ {
			block.AdvanceLine()
			next, nseg := block.PeekLine()
			if next == nil {
				return nil, false
			}
			if j := bytes.Index(next, mathClose); j >= 0 {
				closeAbs = nseg.Start + j
				closeSeg = nseg
				closeLine, _ = block.Position()
			}
		}
		if closeAbs < 0 {
			return nil, false
		}
	}

	if closeAbs < firstSeg.Start+2 || closeAbs+2 > len(source) {
		return nil, false
	}
	content := strings.TrimSpace(string(source[firstSeg.Start+2 : closeAbs]))
	if content == "" || len(content) > maxContent {
		return nil, false
	}

	// 精确落到闭合 “$$” 之后，避免 blockReader.Advance 跨行时的缩进跳段问题。
	end := closeSeg
	end.Start = closeAbs + 2
	block.SetPosition(closeLine, end)
	return &mathNode{content: content, block: true}, true
}

// mathInsideURL 判断 pos 处的 '$' 是否处于一个 http(s) URL 的连续字符段内，
// 且该 URL 段在当前 '$' 之后还包含另一个 '$'（即会被误判为 $...$ 数学区间）。
func mathInsideURL(source []byte, pos int) bool {
	if pos <= 0 || pos >= len(source) || source[pos] != '$' {
		return false
	}
	s := pos
	for s > 0 && urlTailAllowedASCII(source[s-1]) {
		s--
	}
	prefix := source[s:pos]
	hasScheme := bytes.Contains(prefix, []byte("http://")) || bytes.Contains(prefix, []byte("https://"))
	if !hasScheme {
		return false
	}
	end := pos
	for end < len(source) && urlTailAllowedASCII(source[end]) {
		end++
	}
	// pos 自身是第一个 '$'，其后到 URL 段结束之间还需出现第二个 '$'。
	return bytes.IndexByte(source[pos+1:end], '$') >= 0
}

// ---------------- 行内解析器：<image url="..."/> 标签（优先级 170，先于 RawHTML 400） ----------------

type imageTagParser struct{}

func (imageTagParser) Trigger() []byte { return []byte{'<'} }

func (imageTagParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	rest, _ := block.PeekLine()
	if len(rest) == 0 || rest[0] != '<' {
		return nil
	}
	m := imageTagRe.FindSubmatch(rest)
	if m == nil {
		return nil
	}
	url := string(m[2])
	if url == "" {
		url = string(m[3])
	}
	if !IsSafeImageSrc(url) {
		return nil
	}
	block.Advance(len(m[0]))
	return &imageTagNode{src: url, alt: "图片"}
}

// ---------------- AST 转换器：[Image](url) 提升为图片、cloud-blob 链接转附件芯片、任务框 ----------------

type cloudTransformer struct{}

func (cloudTransformer) Transform(doc *ast.Document, reader text.Reader, pc parser.Context) {
	source := reader.Source()

	type replacement struct {
		parent ast.Node
		old    ast.Node
		neu    ast.Node
	}
	var replacements []replacement

	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		// 同时处理显式 [text](url) 链接与 linkify 裸 URL（AutoLink）：
		// Node cloud_post_tokens 对 link_open（含 linkify 产物）执行同一套附件/图片转换。
		var href, inner string
		switch x := n.(type) {
		case *ast.Link:
			href = string(x.Destination)
			inner = strings.TrimSpace(nodeText(x, source))
		case *ast.AutoLink:
			href = string(x.URL(source))
			// markdown-it linkify 生成的链接标签是 decodeURI 后的可见文本（href 仍百分号编码），
			// 裸 URL 被提升为图片/附件芯片时 alt/label 必须与之一致，否则 CJK 会显示成 %XX。
			inner = strings.TrimSpace(decodeURILabel(string(x.Label(source))))
		default:
			return ast.WalkContinue, nil
		}
		// 对齐 Node markdown-it 解析期 md.validateLink：不安全且非安全图片源的链接
		// （如本地绝对路径 /Users/.../x.png、file:、javascript:）根本不会生成 link token，
		// 因此这里不得把它提升为图片/附件节点；保留 ast.Link 交给 renderLink 的 literal
		// 分支按字面量 [text](href) 输出。
		if !IsSafeHref(href) && !IsSafeImageSrc(href) {
			return ast.WalkContinue, nil
		}
		if sha := CloudBlobSHA(href); sha != "" {
			label := inner
			if label == "" {
				label = "云端附件"
			}
			replacements = append(replacements, replacement{n.Parent(), n, &fileChipNode{sha: sha, label: label}})
			return ast.WalkContinue, nil
		}
		if IsImageLinkSource(href) || (IsImageLinkText(inner) && IsSafeImageSrc(href)) {
			alt := inner
			if alt == "" {
				alt = "图片"
			}
			replacements = append(replacements, replacement{n.Parent(), n, &imageTagNode{src: href, alt: alt}})
		}
		return ast.WalkContinue, nil
	})
	for _, r := range replacements {
		if r.parent != nil {
			r.parent.ReplaceChild(r.parent, r.old, r.neu)
		}
	}

	// goldmark 会把独立成行的 <image .../> 识别为 HTMLBlock（Node markdown-it 在
	// html:false 下不识别块级 HTML，仍走行内规则）。这里把其中的图片标签还原成图片节点，
	// 其余原始 HTML 交给渲染器转义，避免输出活动标签。
	var htmlRepls []replacement
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch h := n.(type) {
		case *ast.HTMLBlock:
			if para := convertHTMLBlock(h, source); para != nil {
				htmlRepls = append(htmlRepls, replacement{h.Parent(), h, para})
			}
		case *ast.RawHTML:
			if img := convertRawHTML(h, source); img != nil {
				htmlRepls = append(htmlRepls, replacement{h.Parent(), h, img})
			}
		}
		return ast.WalkContinue, nil
	})
	for _, r := range htmlRepls {
		if r.parent != nil {
			r.parent.ReplaceChild(r.parent, r.old, r.neu)
		}
	}

	// 安全模式下 goldmark 可能把 <image/> 整体保留为普通 Text 节点，这里在 Text 层面还原。
	// 行内代码（CodeSpan）与代码围栏（FencedCodeBlock）不含 *ast.Text 子节点，不会被误伤。
	type textRepl struct {
		parent ast.Node
		old    *ast.Text
		nodes  []ast.Node
	}
	var textRepls []textRepl
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		tx, ok := n.(*ast.Text)
		if !ok || insideCode(tx) {
			return ast.WalkContinue, nil
		}
		raw := tx.Text(source)
		if !bytes.Contains(raw, []byte("<image")) {
			return ast.WalkContinue, nil
		}
		matches := imageTagFind.FindAllSubmatchIndex(raw, -1)
		if len(matches) == 0 {
			return ast.WalkContinue, nil
		}
		base := tx.Segment.Start
		var nodes []ast.Node
		prev := 0
		for _, loc := range matches {
			a, b := loc[0], loc[1]
			src := imageTagSrc(raw, loc)
			if a > prev {
				nodes = append(nodes, &ast.Text{Segment: text.Segment{Start: base + prev, Stop: base + a}})
			}
			if IsSafeImageSrc(src) {
				nodes = append(nodes, &imageTagNode{src: src, alt: "图片"})
			} else {
				// 不安全图源：保留原始标签文本（渲染时转义）。
				nodes = append(nodes, &ast.Text{Segment: text.Segment{Start: base + a, Stop: base + b}})
			}
			prev = b
		}
		if prev < len(raw) {
			nodes = append(nodes, &ast.Text{Segment: text.Segment{Start: base + prev, Stop: base + len(raw)}})
		}
		textRepls = append(textRepls, textRepl{tx.Parent(), tx, nodes})
		return ast.WalkContinue, nil
	})
	for _, r := range textRepls {
		if r.parent == nil {
			continue
		}
		for _, nn := range r.nodes {
			r.parent.InsertBefore(r.parent, r.old, nn)
		}
		r.parent.RemoveChild(r.parent, r.old)
	}

	// 任务列表：列表项首段文本以 [ ] / [x] 开头时插入勾选框并给 <li> 加 class。
	// goldmark 可能把 "[x] 文本" 拆成多个 Text 节点，因此按源码偏移统一剔除标记字节。
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		li, ok := n.(*ast.ListItem)
		if !ok {
			return ast.WalkContinue, nil
		}
		container := li.FirstChild()
		if container == nil {
			return ast.WalkContinue, nil
		}
		firstText := firstTextNode(container)
		if firstText == nil || insideCode(firstText) {
			return ast.WalkContinue, nil
		}
		start := firstText.Segment.Start
		if start < 0 || start >= len(source) {
			return ast.WalkContinue, nil
		}
		m := taskPrefixRe.FindStringSubmatch(string(source[start:]))
		if m == nil {
			return ast.WalkContinue, nil
		}
		markerEnd := start + len(m[0])
		checked := strings.ToLower(m[1]) == "x"

		// 先在容器最前插入勾选框，再删除/裁剪覆盖标记区间的文本节点。
		box := &taskBoxNode{checked: checked}
		container.InsertBefore(container, container.FirstChild(), box)
		removeMarkerBytes(container, start, markerEnd)

		li.SetAttributeString("class", "md-task-item")
		return ast.WalkContinue, nil
	})
}

// insideCode 判断节点是否位于行内代码或代码围栏内（这些位置的文本不得做语法改写）。
func insideCode(n ast.Node) bool {
	for p := n.Parent(); p != nil; p = p.Parent() {
		switch p.Kind() {
		case ast.KindCodeSpan, ast.KindFencedCodeBlock, ast.KindCodeBlock:
			return true
		}
	}
	return false
}

// firstTextNode 返回容器内文档顺序第一个 Text 节点。
func firstTextNode(n ast.Node) *ast.Text {
	var found *ast.Text
	ast.Walk(n, func(x ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering || found != nil {
			return ast.WalkContinue, nil
		}
		if tx, ok := x.(*ast.Text); ok {
			found = tx
		}
		return ast.WalkContinue, nil
	})
	return found
}

// removeMarkerBytes 删除容器内源码区间 [start,end) 覆盖的文本：
// 完全落在区间内的 Text 节点移除，跨区间的首/尾节点裁剪 Segment。
func removeMarkerBytes(container ast.Node, start, end int) {
	var texts []*ast.Text
	ast.Walk(container, func(x ast.Node, entering bool) (ast.WalkStatus, error) {
		if entering {
			if tx, ok := x.(*ast.Text); ok {
				texts = append(texts, tx)
			}
		}
		return ast.WalkContinue, nil
	})
	for _, tx := range texts {
		s, e := tx.Segment.Start, tx.Segment.Stop
		if e <= start || s >= end {
			continue
		}
		if s >= start && e <= end {
			if p := tx.Parent(); p != nil {
				p.RemoveChild(p, tx)
			}
			continue
		}
		if s < start && e > end {
			tx.Segment.Start = e
			tx.Segment.Stop = e
			continue
		}
		if s < start {
			tx.Segment.Stop = start
			continue
		}
		tx.Segment.Start = end
	}
}

// nodeText 收集节点内所有 Text/Code 的可见文本（用于链接文案与图片 alt）。
func nodeText(n ast.Node, source []byte) string {
	var b strings.Builder
	ast.Walk(n, func(x ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch t := x.(type) {
		case *ast.Text:
			b.Write(t.Text(source))
		case *ast.CodeSpan:
			// CodeSpan 的文本是其子节点 Text；写完必须跳过子树，否则同一段代码会被计数两次。
			b.Write(t.Text(source))
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	return b.String()
}

// imageTagSrc 从 FindAllSubmatchIndex 的位置数组中取出引号内的 URL：
// group1 是含引号的外层值，group2 为双引号内容，group3 为单引号内容。
func imageTagSrc(raw []byte, loc []int) string {
	if len(loc) >= 6 && loc[4] >= 0 {
		return string(raw[loc[4]:loc[5]])
	}
	if len(loc) >= 8 && loc[6] >= 0 {
		return string(raw[loc[6]:loc[7]])
	}
	return ""
}

// matchImageTag 若整段文本就是一个 <image .../> 标签且图源安全，返回 src。
func matchImageTag(s string) (string, bool) {
	loc := imageTagRe.FindStringSubmatchIndex(s)
	if loc == nil || loc[0] != 0 || loc[1] != len(s) {
		return "", false
	}
	src := imageTagSrc([]byte(s), loc)
	if !IsSafeImageSrc(src) {
		return "", false
	}
	return src, true
}

// convertRawHTML 把内联的完整 <image/> 原始 HTML 节点替换为图片节点。
func convertRawHTML(rh *ast.RawHTML, source []byte) ast.Node {
	raw := strings.TrimSpace(string(rh.Text(source)))
	if src, ok := matchImageTag(raw); ok {
		return &imageTagNode{src: src, alt: "图片"}
	}
	return nil
}

// convertHTMLBlock 把块级 HTML 中的 <image/> 行还原为段落图片；其它内容保留为文本节点（渲染时转义）。
func convertHTMLBlock(hb *ast.HTMLBlock, source []byte) ast.Node {
	lines := hb.Lines()
	if lines == nil || lines.Len() == 0 {
		return nil
	}
	para := ast.NewParagraph()
	last := lines.Len() - 1
	for i := 0; i <= last; i++ {
		seg := lines.At(i)
		line := strings.TrimSpace(string(seg.Value(source)))
		if line == "" && i == last {
			break
		}
		if src, ok := matchImageTag(line); ok {
			para.AppendChild(para, &imageTagNode{src: src, alt: "图片"})
			if i < last {
				br := &ast.Text{}
				br.SetHardLineBreak(true)
				para.AppendChild(para, br)
			}
			continue
		}
		tx := &ast.Text{Segment: seg}
		if i < last {
			tx.SetHardLineBreak(true)
		}
		para.AppendChild(para, tx)
	}
	if para.ChildCount() == 0 {
		return nil
	}
	return para
}
