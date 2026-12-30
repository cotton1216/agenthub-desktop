package cloudmarkdown

import (
	"bytes"
	"fmt"
	stdhtml "html"
	"strings"
	"unicode/utf8"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer"
	"github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/util"
)

const transparentGIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

// MarkdownRenderer 是注入 cloudhttp 的函数签名（与 store artifact-preview 一致）。
type MarkdownRenderer func(body string) string

var mdInstance = newMarkdown()

func newMarkdown() goldmark.Markdown {
	return goldmark.New(
		goldmark.WithExtensions(
			extension.Table,
			cloudInlineExt{},
		),
		goldmark.WithParserOptions(
			parser.WithInlineParsers(
				util.Prioritized(mathParser{}, 150),
				util.Prioritized(imageTagParser{}, 170),
			),
			parser.WithASTTransformers(
				util.Prioritized(linkifyTransformer{}, 90),
				util.Prioritized(cloudTransformer{}, 100),
			),
			disableHTMLParsers{},
		),
		goldmark.WithRendererOptions(
			html.WithHardWraps(),
			renderer.WithNodeRenderers(util.Prioritized(cloudRenderer{}, 100)),
		),
	)
}

// disableHTMLParsers 在解析期移除 goldmark 默认的 HTMLBlockParser 与 RawHTMLParser，
// 对齐 Node markdown-it 的 html:false：
//   - 避免 <INSTRUCTIONS> 等自定义标签被识别为 HTML 块，把后续紧跟的 “# 标题” 等
//     Markdown 语法吞进同一块而丢失标题；
//   - 原始 HTML 一律作为普通文本，由默认文本渲染器转义，不产生活动标签。
//
// <image .../> 由优先级更高的 imageTagParser（170）先行解析，不受影响；
// 自定义渲染器里的 HTMLBlock/RawHTML 分支保留作为防御性兜底。
type disableHTMLParsers struct{}

func (disableHTMLParsers) SetParserOption(c *parser.Config) {
	htmlBlock := parser.NewHTMLBlockParser()
	rawHTML := parser.NewRawHTMLParser()

	blockParsers := c.BlockParsers[:0]
	for _, p := range c.BlockParsers {
		if p.Value == htmlBlock {
			continue
		}
		blockParsers = append(blockParsers, p)
	}
	c.BlockParsers = blockParsers

	inlineParsers := c.InlineParsers[:0]
	for _, p := range c.InlineParsers {
		if p.Value == rawHTML {
			continue
		}
		inlineParsers = append(inlineParsers, p)
	}
	c.InlineParsers = inlineParsers
}

// RenderCloudMessageHTML 渲染单条云端消息为安全富文本 HTML（对齐 renderCloudMessageHtml）。
func RenderCloudMessageHTML(body string) string {
	// markdown-it 在输入期 normalize 规则会把 CRLF/CR 统一为 LF；goldmark 不会，
	// 先归一以保证代码块与换行产物一致。
	text := strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\r", "\n")
	if text == "" {
		return ""
	}
	parsed := ParseAutomationMessage(text)
	if parsed == nil {
		return renderMarkdown(text)
	}

	if parsed.Kind == "instruction" {
		return `<section class="md-auto md-auto-instruction"><div class="md-auto-head"><span class="md-auto-title">自动规划指令</span></div><div class="md-auto-content">` +
			renderMarkdown(parsed.Instructions) + `</div></section>`
	}

	block := `<section class="md-auto md-auto-result"><div class="md-auto-head"><span class="md-auto-title">自动规划</span>` +
		DecisionBadge(parsed.Decision) +
		`</div><div class="md-auto-content">` + renderMarkdown(parsed.Message) + `</div></section>`

	if parsed.Before == "" {
		return block
	}
	return renderMarkdown(parsed.Before) + `<div class="md-auto-foot">` + block + `</div>`
}

func renderMarkdown(src string) string {
	var buf bytes.Buffer
	if err := mdInstance.Convert([]byte(src), &buf); err != nil {
		// 极端解析错误下回退为转义文本，绝不输出原始 HTML。
		return "<p>" + escapeHTML(src) + "</p>"
	}
	return buf.String()
}

// ---------------- 节点渲染器 ----------------

type cloudRenderer struct{}

func (cloudRenderer) RegisterFuncs(reg renderer.NodeRendererFuncRegisterer) {
	reg.Register(ast.KindLink, cloudRenderer{}.renderLink)
	reg.Register(ast.KindAutoLink, cloudRenderer{}.renderAutoLink)
	reg.Register(ast.KindImage, cloudRenderer{}.renderImage)
	reg.Register(ast.KindFencedCodeBlock, cloudRenderer{}.renderFencedCode)
	reg.Register(extast.KindTable, cloudRenderer{}.renderTable)
	reg.Register(ast.KindListItem, cloudRenderer{}.renderListItem)
	reg.Register(ast.KindRawHTML, cloudRenderer{}.renderRawHTML)
	reg.Register(ast.KindHTMLBlock, cloudRenderer{}.renderHTMLBlock)
	reg.Register(extast.KindStrikethrough, cloudRenderer{}.renderStrikethrough)
	reg.Register(KindMath, cloudRenderer{}.renderMath)
	reg.Register(KindImageTag, cloudRenderer{}.renderImageTag)
	reg.Register(KindFileChip, cloudRenderer{}.renderFileChip)
	reg.Register(KindTaskBox, cloudRenderer{}.renderTaskBox)
}

func (cloudRenderer) renderLink(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	lk := n.(*ast.Link)
	href := string(lk.Destination)
	safe := IsSafeHref(href)
	// 非 http(s)/mailto，但通过图片源校验（如 raster data:image）：Node validateLink
	// 放行后若未被图片/附件转换，link_open 降级为 md-text-link span。
	imageSrcOnly := !safe && IsSafeImageSrc(href)
	// 其余不安全目标（本地路径、file:/javascript:/skill: 等）在 Node 解析期被 validateLink
	// 拒绝，markdown-it 不生成链接 token：仅把 '[' 当普通文本，标签内的行内代码/强调等子节点
	// 仍正常解析，退出时再补 ](href) 字面量（不能用 nodeText 重建，否则会丢失/重复 code 文本）。
	literal := !safe && !imageSrcOnly
	if entering {
		switch {
		case safe:
			w.WriteString(`<a href="`)
			w.WriteString(escapeAttr(encodeMarkdownLinkHref(href)))
			w.WriteString(`"`)
			if len(lk.Title) > 0 {
				w.WriteString(` title="`)
				w.WriteString(escapeAttr(string(lk.Title)))
				w.WriteString(`"`)
			}
			w.WriteString(` target="_blank" rel="noopener noreferrer nofollow">`)
			return ast.WalkContinue, nil
		case imageSrcOnly:
			w.WriteString(`<span class="md-text-link">`)
			return ast.WalkContinue, nil
		case literal:
			w.WriteByte('[')
			return ast.WalkContinue, nil
		}
	}
	switch {
	case safe:
		w.WriteString(`</a>`)
	case imageSrcOnly:
		w.WriteString(`</span>`)
	case literal:
		// markdown-it validateLink 拒绝时整段不成为链接，“](dest)” 后缀按源码原样
		// 作为文本输出（保留尖括号、前导空白、原始编码与 title）。
		if suffix := rawLiteralSuffix(source, href, n.Pos()); suffix != "" {
			w.WriteString(escapeHTML(suffix))
		} else {
			angle := linkDestinationAngleWrapped(source, n, href)
			w.WriteString(`](`)
			if angle {
				w.WriteString(`&lt;`)
			}
			w.WriteString(escapeHTML(href))
			if angle {
				w.WriteString(`&gt;`)
			}
			if len(lk.Title) > 0 {
				w.WriteString(` "`)
				w.WriteString(escapeHTML(string(lk.Title)))
				w.WriteByte('"')
			}
			w.WriteByte(')')
		}
	}
	return ast.WalkContinue, nil
}

// rawLiteralSuffix 在源码中定位与 href 对应的行内链接/图片目标括号段，
// 返回从 ']' 到匹配 ')' 的原始子串（含前导空白、尖括号、title），用于不安全链接
// 被 markdown-it validateLink 拒绝后按源码原样还原 “](dest)” 后缀。找不到返回 ""。
//
// pos 为当前 ast.Link/ast.Image 节点起点（通常是 '[' 或 '!'），用于优先在该节点
// 之后局部定位，避免同一消息里多个同前缀链接互相串用。匹配规则：规范化后精确相等
// 优先；其次只接受“源码目标包含解析目标”的单向包含（编码/实体差异兜底）。刻意不做
// “解析目标包含源码目标”的反向包含——那会让更早出现的目录链接
// （.../r03-delivery.bhx9ivya/）截胡同前缀的文件链接（.../api.bundle），把文件名吞掉。
func rawLiteralSuffix(source []byte, href string, pos int) string {
	if href == "" {
		return ""
	}
	normHref := normalizeDest(href)

	type candidate struct {
		i, end int
		dest   string
	}
	scan := func(start int) (exact *candidate, fuzzy *candidate) {
		for i := start; i+1 < len(source); i++ {
			if source[i] != ']' || source[i+1] != '(' {
				continue
			}
			open := i + 1
			end, dest, ok := scanInlineDest(source, open)
			if !ok {
				continue
			}
			c := candidate{i: i, end: end, dest: dest}
			if normalizeDest(dest) == normHref {
				return &c, nil
			}
			if strings.Contains(dest, href) || strings.Contains(dest, normHref) {
				// 多个模糊候选时保留目标最长（最具体）的一个。
				if fuzzy == nil || len(dest) > len(fuzzy.dest) {
					fuzzy = &c
				}
			}
			i = end
		}
		return nil, fuzzy
	}

	// 1) 节点位置之后局部扫描（处理嵌套图片等情况：跳过内层 '](img)' 找外层）。
	if pos >= 0 && pos < len(source) {
		if exact, fuzzy := scan(pos); exact != nil {
			return string(source[exact.i : exact.end+1])
		} else if fuzzy != nil {
			return string(source[fuzzy.i : fuzzy.end+1])
		}
	}
	// 2) 位置不可用或局部未命中时全源码兜底：精确优先，其次最长单向包含候选。
	if exact, fuzzy := scan(0); exact != nil {
		return string(source[exact.i : exact.end+1])
	} else if fuzzy != nil {
		return string(source[fuzzy.i : fuzzy.end+1])
	}
	return ""
}

// scanInlineDest 从 source[open]=='(' 开始扫描，返回匹配右括号位置、原始目标串与是否成功。
// 支持尖括号目标、含平衡括号/反斜杠转义的非尖括号目标，以及可选 title。
func scanInlineDest(source []byte, open int) (end int, dest string, ok bool) {
	p := open + 1
	skipSpace := func() {
		for p < len(source) && (source[p] == ' ' || source[p] == '\t' || source[p] == '\n' || source[p] == '\r') {
			p++
		}
	}
	skipSpace()
	start := p
	if p < len(source) && source[p] == '<' {
		p++
		start = p
		for p < len(source) && source[p] != '>' && source[p] != '\n' && source[p] != '\r' {
			p++
		}
		if p >= len(source) || source[p] != '>' {
			return 0, "", false
		}
		dest = string(source[start:p])
		p++ // 跳过 '>'
	} else {
		depth := 1
		for p < len(source) {
			c := source[p]
			if c == '\\' && p+1 < len(source) {
				p += 2
				continue
			}
			if c == '(' {
				depth++
				p++
				continue
			}
			if c == ')' {
				depth--
				if depth == 0 {
					return p, string(source[start:p]), true
				}
				p++
				continue
			}
			if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
				break
			}
			p++
		}
		dest = string(source[start:p])
	}
	// 可选 title："..." / '...' / (...)
	skipSpace()
	if p < len(source) && (source[p] == '"' || source[p] == '\'' || source[p] == '(') {
		close := source[p]
		if close == '(' {
			close = ')'
		}
		p++
		for p < len(source) && source[p] != close {
			if source[p] == '\\' && p+1 < len(source) {
				p += 2
			} else {
				p++
			}
		}
		if p >= len(source) {
			return 0, "", false
		}
		p++
		skipSpace()
	}
	if p >= len(source) || source[p] != ')' {
		return 0, "", false
	}
	return p, dest, true
}

// normalizeDest 去除目标两端空白、反转义 markdown 反斜杠与 HTML 实体，便于与
// goldmark 解析后的 ast.Link.Destination 比较。
func normalizeDest(s string) string {
	s = strings.TrimSpace(s)
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			b.WriteByte(s[i+1])
			i++
			continue
		}
		b.WriteByte(s[i])
	}
	return stdhtml.UnescapeString(b.String())
}

// linkDestinationAngleWrapped 判断行内链接目标是否以尖括号包裹（如 [t](</a b.md>)）。
// 不安全的尖括号本地路径会被 markdown-it 拒绝为字面量，且保留目标外层的 < >
// （HTML 转义为 &lt; &gt;），Go 侧重建字面量时必须同样保留。
// goldmark 的 ast.Link 不保存源码区间，这里在整段源码中查找 “<dest>” 且其前缀为
// “](”、后缀为 “)”（可带 title）的语法；同一目标多处出现时任一匹配即视为尖括号形式。
func linkDestinationAngleWrapped(source []byte, n ast.Node, href string) bool {
	if href == "" {
		return false
	}
	needle := []byte("<" + href + ">")
	from := 0
	for {
		idx := bytes.Index(source[from:], needle)
		if idx < 0 {
			return false
		}
		idx += from
		if idx >= 2 && source[idx-2] == ']' && source[idx-1] == '(' {
			after := strings.TrimSpace(string(source[idx+len(needle):]))
			if after == ")" || strings.HasPrefix(after, `"`) ||
				strings.HasPrefix(after, "'") || strings.HasPrefix(after, "(") {
				return true
			}
		}
		from = idx + 1
	}
}

// mdurlDefaultChars 与 mdurl/lib/encode.mjs 的 defaultChars 一致：
// 这些 ASCII 字符在链接各组件中不做百分号编码（字母数字同样保留）。
const mdurlDefaultChars = ";/?:@&=+$,-_.!~*'()#"

// encodeMarkdownLinkHref 对齐 markdown-it normalizeLink → mdurl.encode：
// 保留合法的 %XX 转义与 defaultChars，对非 ASCII（按 UTF-8 字节）及其余 ASCII
// 符号做百分号编码。显式 Markdown 链接与自动链接最终都经过 normalizeLink。
func encodeMarkdownLinkHref(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); {
		c := raw[i]
		if c == '%' && i+2 < len(raw) && isHexByte(raw[i+1]) && isHexByte(raw[i+2]) {
			b.WriteString(raw[i : i+3])
			i += 3
			continue
		}
		if c < 0x80 {
			if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
				strings.IndexByte(mdurlDefaultChars, c) >= 0 {
				b.WriteByte(c)
			} else {
				fmt.Fprintf(&b, "%%%02X", c)
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(raw[i:])
		if r == utf8.RuneError && size == 1 {
			b.WriteString("%EF%BF%BD")
			i++
			continue
		}
		for _, cb := range []byte(raw[i : i+size]) {
			fmt.Fprintf(&b, "%%%02X", cb)
		}
		i += size
	}
	return b.String()
}

func (cloudRenderer) renderAutoLink(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	al := n.(*ast.AutoLink)
	rawURL := string(al.URL(source))
	// goldmark 对 <user@host> 形式的邮箱 AutoLink，URL() 只返回裸邮箱（Protocol 为 nil），
	// 默认渲染器会补 mailto:；这里同样补齐后再做安全校验，否则会被误判为不安全链接降级成 span。
	if al.AutoLinkType == ast.AutoLinkEmail && !strings.HasPrefix(strings.ToLower(rawURL), "mailto:") {
		rawURL = "mailto:" + rawURL
	}
	label := string(al.Label(source))
	if !IsSafeHref(rawURL) {
		w.WriteString(`<span class="md-text-link">` + escapeAttr(label) + `</span>`)
		return ast.WalkSkipChildren, nil
	}
	// linkify-it 会把非 ASCII 路径/查询百分号编码进 href，而可见 label 经 decodeURI 还原
	// （%E4%B8%AD→中、%22→"，但保留字符 ;/?:@&=+$,# 的 %XX 编码不解码）。
	href := encodeAutoLinkHref(rawURL)
	label = decodeURILabel(label)
	w.WriteString(`<a href="`)
	w.WriteString(escapeAttr(href))
	w.WriteString(`" target="_blank" rel="noopener noreferrer nofollow">`)
	w.WriteString(escapeAttr(label))
	w.WriteString(`</a>`)
	return ast.WalkSkipChildren, nil
}

// decodeURIReserved 是 JS decodeURI 不解码的 URI 保留字符（百分号编码形式也原样保留）。
const decodeURIReserved = ";/?:@&=+$,#%"

// decodeURILabel 近似 JS decodeURI：把连续的 %XX 字节段按 UTF-8 解码；
// 若解码结果含 URI 保留字符或不是合法 UTF-8，则整段保留原编码。普通字符原样复制。
func decodeURILabel(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		if s[i] != '%' || i+2 >= len(s) || !isHexByte(s[i+1]) || !isHexByte(s[i+2]) {
			b.WriteByte(s[i])
			i++
			continue
		}
		// 收集连续的 %XX 三元组。
		j := i
		var raw []byte
		for j+2 < len(s) && s[j] == '%' && isHexByte(s[j+1]) && isHexByte(s[j+2]) {
			raw = append(raw, hexVal(s[j+1])<<4|hexVal(s[j+2]))
			j += 3
		}
		decoded := string(raw)
		valid := utf8.ValidString(decoded)
		if valid {
			for _, r := range decoded {
				if strings.ContainsRune(decodeURIReserved, r) {
					valid = false
					break
				}
			}
		}
		if !valid {
			b.WriteString(s[i:j])
		} else {
			b.WriteString(decoded)
		}
		i = j
	}
	return b.String()
}

func isHexByte(c byte) bool {
	return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
}

func hexVal(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	default:
		return c - 'A' + 10
	}
}

// encodeAutoLinkHref 对非 ASCII 字节及 linkify-it 会编码的少数 ASCII 字符做百分号编码，
// 保留 URL 保留字符与既有 %XX 转义。
func encodeAutoLinkHref(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r < 0x80 {
			switch r {
			// encodeURI 会编码 [ ]（不在其保留字符集内），linkify-it 对 query 中的
			// [已隐藏] 也输出 %5B…%5D；其余 RFC3986 保留字符与 ( ) 保持原样。
			case ' ', '"', '<', '>', '\\', '`', '{', '}', '|', '^', '[', ']':
				fmt.Fprintf(&b, "%%%02X", r)
			default:
				b.WriteRune(r)
			}
			continue
		}
		for _, c := range []byte(string(r)) {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func (cloudRenderer) renderImage(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	img := n.(*ast.Image)
	src := string(img.Destination)
	alt := nodeText(img, source)
	safeImg := IsSafeImageSrc(src)
	safeHref := IsSafeHref(src)
	// 既不是安全图片源、也不是安全链接（如本地绝对路径 /Users/.../a.png）：
	// Node 解析期 validateLink 拒绝图片 token，整段 ![alt](src) 按字面输出，alt 内联语法仍解析。
	literal := !safeImg && !safeHref
	if literal {
		if entering {
			w.WriteString(`![`)
			return ast.WalkContinue, nil
		}
		if suffix := rawLiteralSuffix(source, src, n.Pos()); suffix != "" {
			w.WriteString(escapeHTML(suffix))
		} else {
			angle := linkDestinationAngleWrapped(source, n, src)
			w.WriteString(`](`)
			if angle {
				w.WriteString(`&lt;`)
			}
			w.WriteString(escapeHTML(src))
			if angle {
				w.WriteString(`&gt;`)
			}
			if len(img.Title) > 0 {
				w.WriteString(` "`)
				w.WriteString(escapeHTML(string(img.Title)))
				w.WriteByte('"')
			}
			w.WriteByte(')')
		}
		return ast.WalkContinue, nil
	}
	if !entering {
		return ast.WalkContinue, nil
	}
	if !safeImg {
		// http(s) 图片：validateLink 经 isSafeHref 放行，但 renderImg 因非 https/非 data 降级为占位。
		fallback := alt
		if fallback == "" {
			fallback = src
		}
		w.WriteString(`<span class="md-image-alt">图片：`)
		w.WriteString(escapeHTML(fallback))
		w.WriteString(`</span>`)
		return ast.WalkSkipChildren, nil
	}
	writeImage(w, src, alt)
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderImageTag(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	tag := n.(*imageTagNode)
	writeImage(w, tag.src, tag.alt)
	return ast.WalkSkipChildren, nil
}

func writeImage(w util.BufWriter, src, alt string) {
	if sha := CloudBlobSHA(src); sha != "" {
		altAttr := alt
		if altAttr == "" {
			altAttr = "云端图片"
		}
		w.WriteString(`<img class="md-img md-blob-img is-blob-loading" data-blob-sha="`)
		w.WriteString(sha)
		w.WriteString(`" src="`)
		w.WriteString(transparentGIF)
		w.WriteString(`" alt="`)
		w.WriteString(escapeHTML(altAttr))
		w.WriteString(`" title="`)
		w.WriteString(escapeHTML(alt))
		w.WriteString(`" loading="lazy" referrerpolicy="no-referrer">`)
		return
	}
	if !IsSafeImageSrc(src) {
		fallback := alt
		if fallback == "" {
			fallback = src
		}
		w.WriteString(`<span class="md-image-alt">图片：`)
		w.WriteString(escapeHTML(fallback))
		w.WriteString(`</span>`)
		return
	}
	altAttr := alt
	if altAttr == "" {
		altAttr = "图片"
	}
	w.WriteString(`<img class="md-img" src="`)
	w.WriteString(escapeHTML(src))
	w.WriteString(`" alt="`)
	w.WriteString(escapeHTML(altAttr))
	w.WriteString(`" title="`)
	w.WriteString(escapeHTML(alt))
	w.WriteString(`" loading="lazy" referrerpolicy="no-referrer">`)
}

func (cloudRenderer) renderFencedCode(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	fb := n.(*ast.FencedCodeBlock)
	info := ""
	if fb.Info != nil {
		info = strings.TrimSpace(string(fb.Info.Text(source)))
	}
	rawLang := ""
	if fields := strings.Fields(info); len(fields) > 0 {
		rawLang = fields[0]
	}
	lang := NormalizeLang(rawLang)
	// 对齐 Node cloud-markdown.mjs fence 规则的 token.content.replace(/\n$/, '')：
	// goldmark 末行 Segment 自带一个换行，渲染前恰好去掉末尾一个 LF（math 与高亮两条路径都覆盖）。
	code := strings.TrimSuffix(fencedCodeText(fb, source), "\n")

	if lang == "math" || lang == "latex" || lang == "tex" {
		w.WriteString(`<div class="md-math-block">`)
		w.WriteString(escapeHTML(code))
		w.WriteString("</div>\n")
		return ast.WalkSkipChildren, nil
	}

	langLabel := rawLang
	if langLabel == "" {
		langLabel = "text"
	}
	highlighted := HighlightCode(code, lang)
	w.WriteString(`<div class="md-code"><div class="md-code-head"><span class="md-code-lang">`)
	w.WriteString(escapeHTML(langLabel))
	w.WriteString(`</span><button type="button" class="md-copy-btn">复制代码</button></div><pre class="md-pre"><code>`)
	w.WriteString(highlighted)
	w.WriteString(`</code></pre></div>` + "\n")
	return ast.WalkSkipChildren, nil
}

// fencedCodeText 取代码围栏原文。与 goldmark 默认渲染器 writeLines 一致：
// 逐段写 Segment.Value（已正确处理 Padding 与 ForceNewline 换行），不再手工补 \n，
// 否则会在每行后多出一个空行。
func fencedCodeText(fb *ast.FencedCodeBlock, source []byte) string {
	lines := fb.Lines()
	if lines == nil {
		return ""
	}
	var b strings.Builder
	for i := 0; i < lines.Len(); i++ {
		seg := lines.At(i)
		b.Write(seg.Value(source))
	}
	return b.String()
}

func (cloudRenderer) renderTable(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if entering {
		w.WriteString(`<div class="md-table-wrap"><table class="md-table">` + "\n")
	} else {
		w.WriteString(`</table></div>` + "\n")
	}
	return ast.WalkContinue, nil
}

func (cloudRenderer) renderListItem(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	li := n.(*ast.ListItem)
	if entering {
		if v, ok := li.AttributeString("class"); ok {
			if s := attrString(v); s == "md-task-item" {
				w.WriteString(`<li class="md-task-item">`)
				return ast.WalkContinue, nil
			}
		}
		w.WriteString(`<li>`)
		return ast.WalkContinue, nil
	}
	w.WriteString(`</li>`)
	return ast.WalkContinue, nil
}

func attrString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case []byte:
		return string(t)
	}
	return ""
}

func (cloudRenderer) renderRawHTML(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	rh := n.(*ast.RawHTML)
	w.WriteString(escapeHTML(string(rh.Text(source))))
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderHTMLBlock(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	hb := n.(*ast.HTMLBlock)
	var content []byte
	if hb.Lines() != nil {
		content = hb.Lines().Value(source)
	}
	w.WriteString(escapeHTML(string(content)))
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderStrikethrough(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if entering {
		w.WriteString(`<s>`)
	} else {
		w.WriteString(`</s>`)
	}
	return ast.WalkContinue, nil
}

func (cloudRenderer) renderMath(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	m := n.(*mathNode)
	class := "md-math-inline"
	if m.block {
		class = "md-math-block"
	}
	w.WriteString(`<code class="`)
	w.WriteString(class)
	w.WriteString(`">`)
	w.WriteString(escapeHTML(m.content))
	w.WriteString(`</code>`)
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderFileChip(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	c := n.(*fileChipNode)
	w.WriteString(`<span class="md-art-link" role="button" tabindex="0" data-blob-sha="`)
	w.WriteString(c.sha)
	w.WriteString(`" title="点击预览或下载云端附件"><span class="md-art-clip">附件</span>`)
	w.WriteString(escapeHTML(c.label))
	w.WriteString(`</span>`)
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderTaskBox(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	t := n.(*taskBoxNode)
	if t.checked {
		w.WriteString(`<span class="md-task-box is-checked" aria-label="已完成">✓</span>`)
	} else {
		w.WriteString(`<span class="md-task-box" aria-label="未完成"></span>`)
	}
	return ast.WalkSkipChildren, nil
}
