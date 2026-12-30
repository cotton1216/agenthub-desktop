package cloudmarkdown

// 第 8 批 Node 金样：$$ 块数学跨多行闭合时的逐行 segment 定位。
// 回归点：blockReader.Advance 跨行会跳过 goldmark 剥除的续行行首缩进，
// 一次性按源码偏移推进曾吞掉闭合 $$ 之后的正文（如 “{B”）。期望值由
// src/cloud/cloud-markdown.mjs 的 renderCloudMessageHtml 生成。

import "testing"

func TestRealCorpusParityFixes4(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"multiline_indent", "x $${A} y\n  $${B} z", "<p>x <code class=\"md-math-block\">{A} y</code>{B} z</p>\n"},
		{"shell_pair", "if \"$${A}\"; then\n  touch \"$${B}\"\nfi", "<p>if &quot;<code class=\"md-math-block\">{A}&quot;; then\n  touch &quot;</code>{B}&quot;<br>\nfi</p>\n"},
		{"block_own_lines", "$$\n\\text{hello}\n$$", "<p><code class=\"md-math-block\">\\text{hello}</code></p>\n"},
		{"multiline_dollar", "公式如下：\n\n$$\n\\text{TF-IDF}= \\text{TF(t,d)} \\times \\text{IDF(t)}\n$$\n\n结尾。\n", "<p>公式如下：</p>\n<p><code class=\"md-math-block\">\\text{TF-IDF}= \\text{TF(t,d)} \\times \\text{IDF(t)}</code></p>\n<p>结尾。</p>\n"},
		{"shell_dollar", "if [ -f \"$${FLAG_FILE}\" ]; then\n  echo ok\n  touch \"$${FLAG_FILE}\"\nfi\n", "<p>if [ -f &quot;<code class=\"md-math-block\">{FLAG_FILE}&quot; ]; then\n  echo ok\n  touch &quot;</code>{FLAG_FILE}&quot;<br>\nfi</p>\n"},
		{"unclosed_block", "$$\nno close here\nmore text", "<p>$$<br>\nno close here<br>\nmore text</p>\n"},
		{"empty_block", "x $$\n$$ y", "<p>x $$<br>\n$$ y</p>\n"},
		{"three_pairs", "a $${A} b\n  $${B} c\n  $${C} d", "<p>a <code class=\"md-math-block\">{A} b</code>{B} c<br>\n$${C} d</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
