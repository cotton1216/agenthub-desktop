package cloudmarkdown

// 本文件为 Node(markdown-it 15 + linkify-it) 与 Go 渲染器的响应级 parity 金样，
// 用例由真实语料归纳并经 /tmp 差分 harness 逐条字节比对后固化（除块间换行空白外全部一致）。
// 若有意调整渲染格式，需同步核对 src/cloud/cloud-markdown.mjs 并更新金样。
import "testing"

func TestInlineLinkifyGoldenParity(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "cjk-colon-url", in: "链接：https://ui-skills.com 包含", want: "<p>链接：<a href=\"https://ui-skills.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://ui-skills.com</a> 包含</p>\n"},
		{name: "ip-port", in: "curl -X POST http://127.0.0.1:43819/mw/register -H x", want: "<p>curl -X POST <a href=\"http://127.0.0.1:43819/mw/register\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://127.0.0.1:43819/mw/register</a> -H x</p>\n"},
		{name: "ip-3octet", in: "endpointUrl\": \"http://10.10.11... 然后", want: "<p>endpointUrl&quot;: &quot;<a href=\"http://10.10.11\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://10.10.11</a>... 然后</p>\n"},
		{name: "localhost", in: "打开 http://localhost:5173/ 预览", want: "<p>打开 <a href=\"http://localhost:5173/\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://localhost:5173/</a> 预览</p>\n"},
		{name: "single-label-host", in: "内网 http://intranet/path 可用", want: "<p>内网 <a href=\"http://intranet/path\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://intranet/path</a> 可用</p>\n"},
		{name: "uppercase", in: "见 HTTPS://Example.COM/Path 即可", want: "<p>见 <a href=\"HTTPS://Example.COM/Path\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">HTTPS://Example.COM/Path</a> 即可</p>\n"},
		{name: "trailing-punct", in: "去 https://a.com/path. 然后，https://b.com/x, 结束", want: "<p>去 <a href=\"https://a.com/path\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/path</a>. 然后，<a href=\"https://b.com/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://b.com/x</a>, 结束</p>\n"},
		{name: "balanced-paren", in: "Foo_(bar) 见 https://a.com/x_(y) 后续", want: "<p>Foo_(bar) 见 <a href=\"https://a.com/x_(y)\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x_(y)</a> 后续</p>\n"},
		{name: "unbalanced-paren", in: "详见 https://a.com/x) 。", want: "<p>详见 <a href=\"https://a.com/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x</a>) 。</p>\n"},
		{name: "cjk-period", in: "地址 https://a.com/x。后续文字", want: "<p>地址 <a href=\"https://a.com/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x</a>。后续文字</p>\n"},
		{name: "quote-boundary", in: "Arguments: {&quot;url&quot;:&quot;https://rustdesk.com/docs/en/self-host/client-configuration/advanced-settings%22,%22prompt%22:%22Find%22}", want: "<p>Arguments: {&quot;url&quot;:&quot;<a href=\"https://rustdesk.com/docs/en/self-host/client-configuration/advanced-settings%22,%22prompt%22:%22Find%22\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://rustdesk.com/docs/en/self-host/client-configuration/advanced-settings&quot;,&quot;prompt&quot;:&quot;Find&quot;</a>}</p>\n"},
		{name: "bracket-cjk", in: "「https://mp.weixin.qq.com/s/abc」放到站点", want: "<p>「<a href=\"https://mp.weixin.qq.com/s/abc\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://mp.weixin.qq.com/s/abc</a>」放到站点</p>\n"},
		{name: "www-not-linked", in: "裸 www.example.com 不链接，而 https://www.example.com 链接", want: "<p>裸 www.example.com 不链接，而 <a href=\"https://www.example.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://www.example.com</a> 链接</p>\n"},
		{name: "ftp-unsafe", in: "ftp://files.example.com/a.zip 与 https://ok.com", want: "<p>ftp://files.example.com/a.zip 与 <a href=\"https://ok.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://ok.com</a></p>\n"},
		{name: "email-plain", in: "联系 zhangsan@example.com 谢谢", want: "<p>联系 <a href=\"mailto:zhangsan@example.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">zhangsan@example.com</a> 谢谢</p>\n"},
		{name: "email-mask", in: "脱敏 z***@example.com 和 l***@example.com", want: "<p>脱敏 <a href=\"mailto:z***@example.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">z***@example.com</a> 和 <a href=\"mailto:l***@example.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">l***@example.com</a></p>\n"},
		{name: "email-ip", in: "ssh root@123.207.201.177 登录", want: "<p>ssh <a href=\"mailto:root@123.207.201.177\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">root@123.207.201.177</a> 登录</p>\n"},
		{name: "email-git", in: "git@github.com:cotton1216/websites.git clone", want: "<p><a href=\"mailto:git@github.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">git@github.com</a>:cotton1216/websites.git clone</p>\n"},
		{name: "email-g-i-c", in: "igT:/ G@I.iC :2am", want: "<p>igT:/ <a href=\"mailto:G@I.iC\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">G@I.iC</a> :2am</p>\n"},
		{name: "email-leading-quote", in: "{'email': 'zhang3@atguigu.com', 'name': '张三'}", want: "<p>{'email': <a href=\"mailto:'zhang3@atguigu.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">'zhang3@atguigu.com</a>', 'name': '张三'}</p>\n"},
		{name: "email-port", in: "root@10.10.117.5:22 主机", want: "<p>root@10.10.117.5:22 主机</p>\n"},
		{name: "tilde-home", in: "Read(~/.workbuddy/projects) 与 ~/worktrees/x", want: "<p>Read(~/.workbuddy/projects) 与 ~/worktrees/x</p>\n"},
		{name: "tilde-range", in: "第 67~68 行，63~89 行", want: "<p>第 67~68 行，63~89 行</p>\n"},
		{name: "double-tilde", in: "这是 ~~删除线~~ 与 ~~a~~b", want: "<p>这是 <s>删除线</s> 与 <s>a</s>b</p>\n"},
		{name: "unsafe-link-code", in: "入口是 [runtime/build-runtime.sh:38](runtime/build-runtime.sh#L38)，另有 [本地 `.env`](/Users/x/.env)", want: "<p>入口是 [runtime/build-runtime.sh:38](runtime/build-runtime.sh#L38)，另有 [本地 <code>.env</code>](/Users/x/.env)</p>\n"},
		{name: "unsafe-link-skill", in: "[打开](skill://foo) 和 [js](javascript:alert(1))", want: "<p>[打开](skill://foo) 和 [js](javascript:alert(1))</p>\n"},
		{name: "local-image", in: "![智能工作台](/Users/binny/docs/a.svg)\n\n![iOS 首页](/tmp/ios-home2.png)", want: "<p>![智能工作台](/Users/binny/docs/a.svg)</p>\n<p>![iOS 首页](/tmp/ios-home2.png)</p>\n"},
		{name: "http-image", in: "![图](http://img.example.com/a.png)", want: "<p><span class=\"md-image-alt\">图片：图</span></p>\n"},
		{name: "https-image", in: "![图](https://img.example.com/a.png?x=1)", want: "<p><img class=\"md-img\" src=\"https://img.example.com/a.png?x=1\" alt=\"图\" title=\"图\" loading=\"lazy\" referrerpolicy=\"no-referrer\"></p>\n"},
		{name: "bare-image-url", in: "已阅读: https://p11-doubao-search-sign.byteimg.com/labis/image/abc~tplv-be4g95zd3a-image.jpeg?lk3s=feb11e32&x-signature=j6Z", want: "<p>已阅读: <img class=\"md-img\" src=\"https://p11-doubao-search-sign.byteimg.com/labis/image/abc~tplv-be4g95zd3a-image.jpeg?lk3s=feb11e32&amp;x-signature=j6Z\" alt=\"https://p11-doubao-search-sign.byteimg.com/labis/image/abc~tplv-be4g95zd3a-image.jpeg?lk3s=feb11e32&amp;x-signature=j6Z\" title=\"https://p11-doubao-search-sign.byteimg.com/labis/image/abc~tplv-be4g95zd3a-image.jpeg?lk3s=feb11e32&amp;x-signature=j6Z\" loading=\"lazy\" referrerpolicy=\"no-referrer\"></p>\n"},
		{name: "cjk-path", in: "https://a.com/中文路径?x=1 结尾", want: "<p><a href=\"https://a.com/%E4%B8%AD%E6%96%87%E8%B7%AF%E5%BE%84?x=1\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/中文路径?x=1</a> 结尾</p>\n"},
		{name: "pipe-encode", in: "https://a.com/search?q=a|b", want: "<p><a href=\"https://a.com/search?q=a%7Cb\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/search?q=a|b</a></p>\n"},
		{name: "amp-entity", in: "https://workbuddy.link/p/x?shareId=1&ext2=copy_link", want: "<p><a href=\"https://workbuddy.link/p/x?shareId=1&amp;ext2=copy_link\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://workbuddy.link/p/x?shareId=1&amp;ext2=copy_link</a></p>\n"},
		{name: "code-span-url", in: "命令 `curl http://127.0.0.1:43819/x` 在代码里", want: "<p>命令 <code>curl http://127.0.0.1:43819/x</code> 在代码里</p>\n"},
		{name: "fenced-code-url", in: "```bash\ncurl http://127.0.0.1:43819/x\n```", want: "<div class=\"md-code\"><div class=\"md-code-head\"><span class=\"md-code-lang\">bash</span><button type=\"button\" class=\"md-copy-btn\">复制代码</button></div><pre class=\"md-pre\"><code>curl http://<span class=\"tok-num\">127.0.0.1</span>:<span class=\"tok-num\">43819</span>/x</code></pre></div>\n"},
		{name: "link-with-code-label-safe", in: "[文档 `.env`](https://example.com/.env)", want: "<p><a href=\"https://example.com/.env\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">文档 <code>.env</code></a></p>\n"},
		{name: "mailto-link", in: "[邮件](mailto:a@b.com) 与裸 a@b.com", want: "<p><a href=\"mailto:a@b.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">邮件</a> 与裸 <a href=\"mailto:a@b.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">a@b.com</a></p>\n"},
		{name: "table-normal", in: "| A | B |\n|---|---|\n| 1 | 2 |", want: "<div class=\"md-table-wrap\"><table class=\"md-table\">\n<thead>\n<tr>\n<th>A</th>\n<th>B</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table></div>\n"},
		{name: "inline-emphasis-glob", in: "Read(~/.workbuddy/projects/**) 与 Bash(</Users/x/*)", want: "<p>Read(~/.workbuddy/projects/**) 与 Bash(&lt;/Users/x/*)</p>\n"},
		{name: "line-start-quote-url", in: "\"https://a.com/x\" 与 (http://b.com/y)", want: "<p>&quot;<a href=\"https://a.com/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x</a>&quot; 与 (<a href=\"http://b.com/y\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://b.com/y</a>)</p>\n"},
		{name: "email-port-mid", in: "ssh root@10.10.117.5:22 主机", want: "<p>ssh root@10.10.117.5:22 主机</p>\n"},
		{name: "pct-reserved", in: "https://a.com/x%23frag%2Fseg%3Dq%26b", want: "<p><a href=\"https://a.com/x%23frag%2Fseg%3Dq%26b\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x%23frag%2Fseg%3Dq%26b</a></p>\n"},
		{name: "pct-unreserved", in: "https://a.com/x%21%27%28%29%2A", want: "<p><a href=\"https://a.com/x%21%27%28%29%2A\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://a.com/x!'()*</a></p>\n"},
		{name: "pct-cjk-query", in: "https://workbuddy.link/p/x?shareId=1&ext2=copy_link%E7%9C%8B%E4%B8%80%E4%B8%8B", want: "<p><a href=\"https://workbuddy.link/p/x?shareId=1&amp;ext2=copy_link%E7%9C%8B%E4%B8%80%E4%B8%8B\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://workbuddy.link/p/x?shareId=1&amp;ext2=copy_link看一下</a></p>\n"},
		{name: "email-port-mid2", in: "a@b.com:222 与 c@d.co:8080/x", want: "<p>a@b.com:222 与 c@d.co:8080/x</p>\n"},
		{name: "link-literal-html-code", in: "[<code>runtime/build-runtime.sh:38</code>](runtime/x#L38)", want: "<p>[&lt;code&gt;runtime/build-runtime.sh:38&lt;/code&gt;](runtime/x#L38)</p>\n"},
		{name: "link-literal-backtick-code", in: "[`runtime/build-runtime.sh:38`](runtime/x#L38)", want: "<p>[<code>runtime/build-runtime.sh:38</code>](runtime/x#L38)</p>\n"},
		{name: "email-git-colon", in: "git@github.com:cotton1216/x.git", want: "<p><a href=\"mailto:git@github.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">git@github.com</a>:cotton1216/x.git</p>\n"},
		{name: "email-colon-abc", in: "a@b.com:abc", want: "<p><a href=\"mailto:a@b.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">a@b.com</a>:abc</p>\n"},
		{name: "img-local-svg", in: "![alt](/Users/binny/a.svg)", want: "<p>![alt](/Users/binny/a.svg)</p>\n"},
		{name: "img-local-png", in: "![iOS 首页](/tmp/x.png)", want: "<p>![iOS 首页](/tmp/x.png)</p>\n"},
		{name: "bare-img-tplv", in: "https://cdn.example.com/a.jpeg?x=1~tplv-abc.jpeg", want: "<p><img class=\"md-img\" src=\"https://cdn.example.com/a.jpeg?x=1~tplv-abc.jpeg\" alt=\"https://cdn.example.com/a.jpeg?x=1~tplv-abc.jpeg\" title=\"https://cdn.example.com/a.jpeg?x=1~tplv-abc.jpeg\" loading=\"lazy\" referrerpolicy=\"no-referrer\"></p>\n"},
		{name: "www-plain", in: "www.example.com/path", want: "<p>www.example.com/path</p>\n"},
		{name: "ip-port-url", in: "http://127.0.0.1:43819/x", want: "<p><a href=\"http://127.0.0.1:43819/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://127.0.0.1:43819/x</a></p>\n"},
		{name: "cjk-bracket-url", in: "「https://example.com/b」", want: "<p>「<a href=\"https://example.com/b\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/b</a>」</p>\n"},
		{name: "paren-url", in: "(http://example.com/c)", want: "<p>(<a href=\"http://example.com/c\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://example.com/c</a>)</p>\n"},
		{name: "upper-scheme", in: "HTTPS://EXAMPLE.COM/A", want: "<p><a href=\"HTTPS://EXAMPLE.COM/A\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">HTTPS://EXAMPLE.COM/A</a></p>\n"},
		{name: "ftp-rejected", in: "ftp://files.example.com/a", want: "<p>ftp://files.example.com/a</p>\n"},
		{name: "single-tilde", in: "~/worktrees/x 与 67~68", want: "<p>~/worktrees/x 与 67~68</p>\n"},
		{name: "fmt-bold-before-url", in: "**重点** 见 https://example.com/a", want: "<p><strong>重点</strong> 见 <a href=\"https://example.com/a\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/a</a></p>\n"},
		{name: "fmt-code-before-url", in: "`code` https://example.com/b", want: "<p><code>code</code> <a href=\"https://example.com/b\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/b</a></p>\n"},
		{name: "fmt-em-before-url", in: "前文 *斜体* 与 https://x.com/c", want: "<p>前文 <em>斜体</em> 与 <a href=\"https://x.com/c\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://x.com/c</a></p>\n"},
		{name: "md-link-ok", in: "[文档](https://example.com/docs)", want: "<p><a href=\"https://example.com/docs\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">文档</a></p>\n"},
		{name: "md-link-danger", in: "[点我](javascript:alert(1))", want: "<p>[点我](javascript:alert(1))</p>\n"},
		{name: "md-link-code-label", in: "[本地 `.env`](/Users/binny/.env)", want: "<p>[本地 <code>.env</code>](/Users/binny/.env)</p>\n"},
		{name: "md-image-ok", in: "![图](https://cdn.example.com/a.png)", want: "<p><img class=\"md-img\" src=\"https://cdn.example.com/a.png\" alt=\"图\" title=\"图\" loading=\"lazy\" referrerpolicy=\"no-referrer\"></p>\n"},
		{name: "glued-after-bold", in: "**重点**https://example.com/glued", want: "<p><strong>重点</strong><a href=\"https://example.com/glued\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/glued</a></p>\n"},
		{name: "multi-url-line", in: "a https://one.com/x b https://two.com/y c", want: "<p>a <a href=\"https://one.com/x\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://one.com/x</a> b <a href=\"https://two.com/y\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://two.com/y</a> c</p>\n"},
		{name: "url-in-paren-text", in: "见 (https://example.com/path) 谢谢", want: "<p>见 (<a href=\"https://example.com/path\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/path</a>) 谢谢</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}

func TestDecodeURILabelReserved(t *testing.T) {
	cases := map[string]string{
		"https://a.com/x%E4%B8%AD": "https://a.com/x中",
		"https://a.com/x%22y":      "https://a.com/x\"y",
		"https://a.com/x%23f%2F":   "https://a.com/x%23f%2F", // # / 为保留字符，不解码
		"https://a.com/a%3D%26b":   "https://a.com/a%3D%26b", // = & 保留
		"https://a.com/x%21%27":    "https://a.com/x!'",
		"https://a.com/bad%ZZ":     "https://a.com/bad%ZZ", // 非法转义原样保留
	}
	for in, want := range cases {
		if got := decodeURILabel(in); got != want {
			t.Errorf("decodeURILabel(%q)=%q want %q", in, got, want)
		}
	}
}

// TestTableLinkAndCJKMarkdownLinkRegression 回归 run4 全量 sweep 发现的缺陷：
// 行首为中文时，旧的“行首前向搜索”内联解析器会把同段 Markdown 链接 [文字](url)
// 的目标 URL 当裸链劫持，输出字面量 “[文字](<a …>url</a>)”；表格单元格内同样复现。
// 改为 AST 文本游程 linkify 后，以下用例必须与 Node 字节一致。
func TestTableLinkAndCJKMarkdownLinkRegression(t *testing.T) {
	const attrs = ` target="_blank" rel="noopener noreferrer nofollow"`
	cases := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "cjk-prefix-md-link",
			in:   "中文前缀 [文档](https://example.com/docs) 后缀",
			want: `<p>中文前缀 <a href="https://example.com/docs"` + attrs + `>文档</a> 后缀</p>
`,
		},
		{
			name: "table-md-link",
			in: "| 智能体 | 说明 |\n| --- | --- |\n" +
				"| WorkBuddy | 支持 `codebuddy --acp`，见 [腾讯云](https://cloud.tencent.cn/document/product/1831/137019) " +
				"[WorkBuddy](https://www.workbuddy.ai/docs/cli/http-api) |",
			want: `<div class="md-table-wrap"><table class="md-table">
<thead>
<tr>
<th>智能体</th>
<th>说明</th>
</tr>
</thead>
<tbody>
<tr>
<td>WorkBuddy</td>
<td>支持 <code>codebuddy --acp</code>，见 <a href="https://cloud.tencent.cn/document/product/1831/137019"` + attrs + `>腾讯云</a> <a href="https://www.workbuddy.ai/docs/cli/http-api"` + attrs + `>WorkBuddy</a></td>
</tr>
</tbody>
</table></div>
`,
		},
		{
			name: "table-link-multi-code",
			in: "| A | B |\n| --- | --- |\n" +
				"| x | 本机 `codebuddy 2.191.9` 与 `codebuddy-acp-server`，且 `--acp` 握手成功，" +
				"见 [腾讯云](https://cloud.tencent.cn/document/product/1831/137019) |",
			want: `<div class="md-table-wrap"><table class="md-table">
<thead>
<tr>
<th>A</th>
<th>B</th>
</tr>
</thead>
<tbody>
<tr>
<td>x</td>
<td>本机 <code>codebuddy 2.191.9</code> 与 <code>codebuddy-acp-server</code>，且 <code>--acp</code> 握手成功，见 <a href="https://cloud.tencent.cn/document/product/1831/137019"` + attrs + `>腾讯云</a></td>
</tr>
</tbody>
</table></div>
`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
