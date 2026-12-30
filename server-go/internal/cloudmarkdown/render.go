package cloudmarkdown

import (
	"bytes"
	"strings"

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
			extension.Strikethrough,
			extension.Linkify,
		),
		goldmark.WithParserOptions(
			parser.WithInlineParsers(
				util.Prioritized(mathParser{}, 150),
				util.Prioritized(imageTagParser{}, 170),
			),
			parser.WithASTTransformers(util.Prioritized(cloudTransformer{}, 100)),
		),
		goldmark.WithRendererOptions(
			html.WithHardWraps(),
			renderer.WithNodeRenderers(util.Prioritized(cloudRenderer{}, 100)),
		),
	)
}

// RenderCloudMessageHTML 渲染单条云端消息为安全富文本 HTML（对齐 renderCloudMessageHtml）。
func RenderCloudMessageHTML(body string) string {
	text := body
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
	if entering {
		if !safe {
			w.WriteString(`<span class="md-text-link">`)
			return ast.WalkContinue, nil
		}
		w.WriteString(`<a href="`)
		w.WriteString(escapeHTML(href))
		w.WriteString(`"`)
		if len(lk.Title) > 0 {
			w.WriteString(` title="`)
			w.WriteString(escapeHTML(string(lk.Title)))
			w.WriteString(`"`)
		}
		w.WriteString(` target="_blank" rel="noopener noreferrer nofollow">`)
		return ast.WalkContinue, nil
	}
	if safe {
		w.WriteString(`</a>`)
	} else {
		w.WriteString(`</span>`)
	}
	return ast.WalkContinue, nil
}

func (cloudRenderer) renderAutoLink(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	al := n.(*ast.AutoLink)
	url := string(al.URL(source))
	label := string(al.Label(source))
	if !IsSafeHref(url) {
		w.WriteString(`<span class="md-text-link">` + escapeHTML(label) + `</span>`)
		return ast.WalkSkipChildren, nil
	}
	w.WriteString(`<a href="`)
	w.WriteString(escapeHTML(url))
	w.WriteString(`" target="_blank" rel="noopener noreferrer nofollow">`)
	w.WriteString(escapeHTML(label))
	w.WriteString(`</a>`)
	return ast.WalkSkipChildren, nil
}

func (cloudRenderer) renderImage(w util.BufWriter, source []byte, n ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	img := n.(*ast.Image)
	writeImage(w, string(img.Destination), nodeText(img, source))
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
	code := fencedCodeText(fb, source)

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
