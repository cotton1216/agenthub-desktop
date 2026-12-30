package cloudmarkdown

import (
	"regexp"
	"strings"
	"testing"
)

func assertNoActiveXSS(t *testing.T, html string) {
	t.Helper()
	patterns := []string{
		`<script\b`,
		`<(?:iframe|object|embed|form|svg|style|link|meta)\b`,
		`<[a-z][^>]*\son[a-z]+\s*=`,
		`href\s*=\s*["']\s*(?:javascript|vbscript|data):`,
		`src\s*=\s*["']\s*javascript:`,
		`<button[^>]*\sonclick`,
	}
	for _, p := range patterns {
		if re := regexp.MustCompile(`(?i)` + p); re.MatchString(html) {
			t.Fatalf("XSS 违规匹配 %q\nHTML:\n%s", p, html)
		}
	}
}

func mustMatch(t *testing.T, html, pattern string) {
	t.Helper()
	if !regexp.MustCompile(pattern).MatchString(html) {
		t.Fatalf("期望匹配 %q\n实际 HTML:\n%s", pattern, html)
	}
}

func mustNotMatch(t *testing.T, html, pattern string) {
	t.Helper()
	if regexp.MustCompile(pattern).MatchString(html) {
		t.Fatalf("不应匹配 %q\n实际 HTML:\n%s", pattern, html)
	}
}

func TestRenderBasicBlocks(t *testing.T) {
	md := strings.Join([]string{
		"## 二级标题", "",
		"这里有 **重点**、*斜体*、~~已废弃~~ 和 `const a = 1 < 2`。", "",
		"1. 第一步",
		"   - 子项 A",
		"   - 子项 B", "",
		"- [x] 已验证登录",
		"- [ ] 待补充文档", "",
		"> 注意：生产变更前先备份", "",
		"---", "",
		"| 模块 | 通过率 | 备注 |",
		"| :--- | ---: | :---: |",
		"| 云端 | 100% | **全绿** |",
	}, "\n")
	html := RenderCloudMessageHTML(md)
	assertNoActiveXSS(t, html)

	mustMatch(t, html, `<h2>二级标题</h2>`)
	mustMatch(t, html, `<strong>重点</strong>`)
	mustMatch(t, html, `<em>斜体</em>`)
	mustMatch(t, html, `<s>已废弃</s>`)
	mustMatch(t, html, `<code>const a = 1 &lt; 2</code>`)
	mustMatch(t, html, `<ol>`)
	mustMatch(t, html, `<ul>`)
	if n := strings.Count(html, `class="md-task-item"`); n != 2 {
		t.Fatalf("md-task-item count=%d want 2\n%s", n, html)
	}
	mustMatch(t, html, `md-task-box is-checked`)
	mustMatch(t, html, `<blockquote>`)
	mustMatch(t, html, `<hr>`)
	mustMatch(t, html, `<div class="md-table-wrap"><table class="md-table">`)
	mustMatch(t, html, `<th style="text-align:right">通过率</th>`)
	if strings.Contains(html, "[x] 已验证登录") {
		t.Fatalf("任务前缀残留: %s", html)
	}
}

func TestRenderCodeHighlight(t *testing.T) {
	md := "```javascript\nconst s = \"<script>alert(1)</script>\"; // 注释\nfunction run(n) { return n + 1; }\n```\n\n```python\ndef f(x):\n    return \"ok\" if x else None\n```"
	html := RenderCloudMessageHTML(md)
	assertNoActiveXSS(t, html)

	mustMatch(t, html, `<span class="md-code-lang">javascript</span><button type="button" class="md-copy-btn">复制代码</button>`)
	mustMatch(t, html, `<span class="tok-kw">const</span>`)
	mustMatch(t, html, `<span class="tok-com">// 注释</span>`)
	mustMatch(t, html, `<span class="tok-fn">run</span>`)
	if !strings.Contains(html, "&lt;script&gt;alert(1)&lt;/script&gt;") {
		t.Fatalf("代码内 script 未转义: %s", html)
	}
	if strings.Contains(html, "<script>") {
		t.Fatalf("出现真实 script 标签")
	}
	mustMatch(t, html, `class="tok-kw">return<`)

	rawCode := `const a = "&quot;\""; // <b>注释</b>`
	hl := HighlightCode(rawCode, "js")
	// 去掉 span 后解码实体，应与原文逐字一致。
	noSpan := regexp.MustCompile(`</?span[^>]*>`).ReplaceAllString(hl, "")
	decoded := strings.NewReplacer("&quot;", `"`, "&lt;", "<", "&gt;", ">", "&amp;", "&").Replace(noSpan)
	if decoded != rawCode {
		t.Fatalf("highlight roundtrip mismatch\n got %q\nwant %q", decoded, rawCode)
	}
}

func TestRenderLinks(t *testing.T) {
	if !IsSafeHref("https://example.com") || !IsSafeHref("http://example.com") || !IsSafeHref("mailto:a@example.com") {
		t.Fatal("safe href 误判")
	}
	if IsSafeHref("javascript:alert(1)") || IsSafeHref("  java\nscript:alert(1)") || IsSafeHref("data:text/html,<script>alert(1)</script>") {
		t.Fatal("危险 href 未拦截")
	}
	html := RenderCloudMessageHTML("看 [文档](https://example.com/docs) 或 https://example.org/a?x=1 ，坏链接 [点我](javascript:alert(1)) 与 [坏](vbscript:msgbox(1))")
	assertNoActiveXSS(t, html)
	links := regexp.MustCompile(`<a [^>]*>`).FindAllString(html, -1)
	if len(links) != 2 {
		t.Fatalf("safe <a> count=%d want 2\n%s", len(links), html)
	}
	for _, l := range links {
		if !strings.Contains(l, `target="_blank"`) || !strings.Contains(l, `rel="noopener noreferrer nofollow"`) || !strings.Contains(l, `href="https://`) {
			t.Fatalf("链接属性缺失: %s", l)
		}
	}
	if !strings.Contains(html, "点我") {
		t.Fatal("坏链接文本应保留")
	}
	mustNotMatch(t, html, `<span class="md-text-link">[^<]*</a>`)
	// 危险协议不得进入任何 a/img 的 href/src 属性；字面文本中出现协议串是允许的（与 Node 一致）。
	dangerHref := regexp.MustCompile(`<(?:a|img)[^>]+(?:href|src)\s*=\s*["']\s*(?:javascript|vbscript|data|skill|file):`)
	if dangerHref.MatchString(html) {
		t.Fatalf("危险协议进入链接/图片属性: %s", html)
	}

	// skill:// 等在 Node 解析期被 validateLink 拒绝：整段链接语法按字面文本输出，不生成 <a>/span。
	skill := RenderCloudMessageHTML("[新建技能](skill://skill-creator-for-work?type=2&id=349991427330)")
	mustMatch(t, skill, `\[新建技能\]\(skill://skill-creator-for-work\?type=2&amp;id=349991427330\)`)
	mustNotMatch(t, skill, `<a [^>]*skill://`)
	mustNotMatch(t, skill, `md-text-link`)
}

func TestRenderImages(t *testing.T) {
	if !IsSafeImageSrc("https://cdn.example.com/a.png") {
		t.Fatal("https 图片应放行")
	}
	if IsSafeImageSrc("http://cdn.example.com/a.png") {
		t.Fatal("http 图片应拒绝")
	}
	if IsSafeImageSrc("data:image/svg+xml;base64,PHN2Zz4=") {
		t.Fatal("svg data uri 应拒绝")
	}
	html := RenderCloudMessageHTML(strings.Join([]string{
		"![示例图](https://cdn.example.com/a.png)",
		"[Image](https://cdn.example.com/b.png~tplv-pc.png)",
		"<image url=\"https://cdn.example.com/c.webp\" />",
		"![非https图](http://cdn.example.com/d.png)",
		"![坏图](javascript:alert(1))",
	}, "\n\n"))
	assertNoActiveXSS(t, html)
	if n := strings.Count(html, `<img class="md-img"`); n != 3 {
		t.Fatalf("md-img count=%d want 3\n%s", n, html)
	}
	mustMatch(t, html, `referrerpolicy="no-referrer"`)
	mustMatch(t, html, `md-image-alt`)
	mustNotMatch(t, html, `<img src="javascript:`)

	codeHtml := RenderCloudMessageHTML("`<image url=\"https://evil.com/x.png\">`\n\n```text\n<image url=\"https://evil.com/y.png\">\n```")
	if strings.Count(codeHtml, "<img ") != 0 {
		t.Fatalf("代码内 image 标签被解析: %s", codeHtml)
	}
}

func TestRenderMath(t *testing.T) {
	html := RenderCloudMessageHTML("公式 $a_1 + b_2 = c$ 以及块级 $$\\sum_{i=1}^{n} x_i$$\n\n`$code_not_math$`")
	assertNoActiveXSS(t, html)
	mustMatch(t, html, `<code class="md-math-inline">a_1 \+ b_2 = c</code>`)
	mustMatch(t, html, `class="md-math-block"`)
	mustNotMatch(t, html, `<em>1 \+ b</em>`)
	mustMatch(t, html, `<code>\$code_not_math\$</code>`)
}

func TestAutomationCards(t *testing.T) {
	instr := RenderCloudMessageHTML(`<external_automation_run><automation_id>secret-id</automation_id><heartbeat>beat</heartbeat><instructions>请检查 **状态** 并输出表格</instructions></external_automation_run>`)
	assertNoActiveXSS(t, instr)
	mustMatch(t, instr, `自动规划指令`)
	mustMatch(t, instr, `<strong>状态</strong>`)
	if strings.Contains(instr, "automation_id") {
		t.Fatalf("automation_id 不应输出: %s", instr)
	}

	hb := RenderCloudMessageHTML("前置说明文字\n\n<heartbeat><decision>NOTIFY</decision><message>发现 **异常**，请查看</message></heartbeat>")
	assertNoActiveXSS(t, hb)
	mustMatch(t, hb, `前置说明文字`)
	mustMatch(t, hb, `需通知`)
	mustMatch(t, hb, `<strong>异常</strong>`)

	silent := RenderCloudMessageHTML(`<heartbeat><decision>DONT_NOTIFY</decision><message>一切正常</message></heartbeat>`)
	mustMatch(t, silent, `静默`)

	inCode := RenderCloudMessageHTML("```xml\n<heartbeat><decision>NOTIFY</decision><message>示例</message></heartbeat>\n```")
	mustMatch(t, inCode, `md-code`)
	mustNotMatch(t, inCode, `md-auto-result`)
}

func TestXSSPayloads(t *testing.T) {
	payloads := []string{
		"<script>alert(1)</script>",
		"<img src=x onerror=alert(1)>",
		"<svg onload=alert(1)>",
		"<iframe src=\"https://evil.com\"></iframe>",
		"<a href=\"javascript:alert(1)\" onclick=\"alert(2)\">x</a>",
		"[click](javascript:alert(1))",
		"[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
		"![x](data:image/svg+xml,<svg onload=alert(1)>)",
		"\"><script>alert(1)</script>",
		"<div style=\"background:url(javascript:alert(1))\">t</div>",
	}
	html := RenderCloudMessageHTML(strings.Join(payloads, "\n\n"))
	assertNoActiveXSS(t, html)
}

func TestCloudBlobReferences(t *testing.T) {
	sha := strings.Repeat("0123456789abcdef", 4)
	ok := RenderCloudMessageHTML("![图](cloud-blob:" + sha + ")\n\n[需求文档](cloud-blob:" + sha + ")")
	mustMatch(t, ok, `<img class="md-img md-blob-img[^"]*" data-blob-sha="`+sha+`"`)
	if strings.Contains(ok, `src="cloud-blob:`) {
		t.Fatalf("cloud-blob 不得进入 src: %s", ok)
	}
	mustMatch(t, ok, `class="md-art-link" role="button" tabindex="0" data-blob-sha="`+sha+`"`)
	mustNotMatch(t, ok, `<a [^>]*cloud-blob:`)

	bad := RenderCloudMessageHTML("![x](cloud-blob:short)\n[x](cloud-blob:bad \"onclick=alert(1)\")\n[ftp](cloud-blob:../etc/passwd)")
	if strings.Contains(bad, "data-blob-sha=") {
		t.Fatalf("非法 sha 不应带 data-blob-sha: %s", bad)
	}
	mustNotMatch(t, bad, `<a\s`)
	mustNotMatch(t, bad, `<img\s`)
	mustNotMatch(t, bad, `<script`)
}

func TestArtifactPreviewMarkdown(t *testing.T) {
	html := RenderCloudMessageHTML("# 演示报告标题\n\n**正文加粗**\n\n<img src=x onerror=alert(1)>")
	mustMatch(t, html, `<h1>演示报告标题</h1>`)
	mustMatch(t, html, `<strong>正文加粗</strong>`)
	if strings.Contains(html, "<script") {
		t.Fatal("预览不得包含 script")
	}
	if strings.Contains(html, "onerror=") && !strings.Contains(html, "&lt;img") {
		t.Fatalf("onerror 未转义: %s", html)
	}
}

func TestSafeHelpers(t *testing.T) {
	if IsSafeImageSrc("cloud-blob:"+strings.Repeat("a", 64)) != true {
		t.Fatal("合法 blob 应放行")
	}
	if IsSafeImageSrc("cloud-blob:short") {
		t.Fatal("短 blob 应拒绝")
	}
	if IsImageLinkSource("https://x.com/a.png~tplv-pc.png") != true {
		t.Fatal("tplv 图片链接应识别")
	}
	if IsImageLinkSource("https://x.com/page") {
		t.Fatal("普通页面不应识别为图片链接")
	}
	if NormalizeLang("JavaScript") != "javascript" || NormalizeLang("py") != "python" || NormalizeLang("language-ts") != "typescript" {
		t.Fatal("语言归一化错误")
	}
}

func TestFencedCodePreservesNewlines(t *testing.T) {
	md := "```markdown\n# H\n\n- a\n- b\n```"
	html := RenderCloudMessageHTML(md)
	re := regexp.MustCompile(`(?s)<pre class="md-pre"><code>(.*?)</code></pre>`)
	m := re.FindStringSubmatch(html)
	if m == nil {
		t.Fatalf("未找到代码块: %s", html)
	}
	noSpan := regexp.MustCompile(`</?span[^>]*>`).ReplaceAllString(m[1], "")
	got := strings.NewReplacer("&quot;", `"`, "&#39;", "'", "&lt;", "<", "&gt;", ">", "&amp;", "&").Replace(noSpan)
	// 对齐 Node fence 规则：渲染前恰好去掉末尾一个 LF，内部空行原样保留。
	want := "# H\n\n- a\n- b"
	if got != want {
		t.Fatalf("代码文本换行错误\n got %q\nwant %q", got, want)
	}
	if strings.HasSuffix(got, "\n") {
		t.Fatalf("代码块末尾不应保留换行: %q", got)
	}
	if strings.Contains(got, "\n\n\n") {
		t.Fatalf("出现多余空行: %q", got)
	}
}

func TestHTMLBlockDoesNotSwallowHeading(t *testing.T) {
	// 复现真实 ADP/Agent 提示：<INSTRUCTIONS> 后紧跟 # 标题，中间无空行。
	md := "# AGENTS.md 标题\n\n<INSTRUCTIONS>\n# 项目规则：Agent 平台\n\n正文段落"
	html := RenderCloudMessageHTML(md)
	assertNoActiveXSS(t, html)
	mustMatch(t, html, `<h1>AGENTS.md 标题</h1>`)
	mustMatch(t, html, `<h1>项目规则：Agent 平台</h1>`)
	mustMatch(t, html, `&lt;INSTRUCTIONS&gt;`)
	mustNotMatch(t, html, `<INSTRUCTIONS>`)
	if strings.Contains(html, "<br>") {
		t.Fatalf("HTML 标签行不应产生硬换行: %s", html)
	}

	// 普通块级 HTML 同样转义，且不得吞掉后续标题。
	html2 := RenderCloudMessageHTML("<div class=\"x\">\n# 被吞标题\n</div>")
	assertNoActiveXSS(t, html2)
	mustMatch(t, html2, `<h1>被吞标题</h1>`)
	mustMatch(t, html2, `&lt;div class=&quot;x&quot;&gt;`)
	mustNotMatch(t, html2, `<div`)
}

func TestDebugSample(t *testing.T) {
	sample := "## 标题\n\n**粗** *斜* ~~删~~ `code`\n\n- [x] done\n- [ ] todo\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1; // c\n```\n\n公式 $a_1$ 与 [图](https://x.com/a.png)\n\n<heartbeat><decision>NOTIFY</decision><message>hi **x**</message></heartbeat>"
	t.Logf("\n%s", RenderCloudMessageHTML(sample))
}
