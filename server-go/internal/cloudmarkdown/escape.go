package cloudmarkdown

import "strings"

// escapeHTML 与 Node 本地 escHtml 完全一致的五个字符转义（单引号输出 &#39;），
// 用于图片/附件/代码等自定义渲染规则。
func escapeHTML(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		case '\'':
			b.WriteString("&#39;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// escapeAttr 对齐 markdown-it renderer.renderToken 使用的 utils.escapeHtml：
// 只转义 & < > "（属性用双引号包裹，单引号原样保留），链接 href/title 与链接文本走这套。
func escapeAttr(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}
