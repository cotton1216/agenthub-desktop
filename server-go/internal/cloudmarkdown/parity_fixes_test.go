package cloudmarkdown

// 本文件固化 run4 sweep 后定位并修复的真实语料 parity 回归用例，
// 期望 HTML 由本地 Node(src/cloud/cloud-markdown.mjs, markdown-it 15.2.1 + linkify-it 6.1.2) 生成。

import "testing"

func TestRealCorpusParityFixes(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{name: "angle-email", in: "写作者 <495999@qq.com> 负责", want: "<p>写作者 <a href=\"mailto:495999@qq.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">495999@qq.com</a> 负责</p>\n"},
		{name: "cjk-colon-bold-email", in: "官方：**openworkbuddy@tencent.com**。", want: "<p>官方：<strong>openworkbuddy@tencent.com</strong>。</p>\n"},
		{name: "cjk-colon-plain-email", in: "官方：openworkbuddy@tencent.com。", want: "<p>官方：openworkbuddy@tencent.com。</p>\n"},
		{name: "fw-paren-ip-email", in: "（root@10.10.117.11）实测", want: "<p>（root@10.10.117.11）实测</p>\n"},
		{name: "ascii-paren-ip-email", in: "(root@10.10.117.11) 实测", want: "<p>(<a href=\"mailto:root@10.10.117.11\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">root@10.10.117.11</a>) 实测</p>\n"},
		{name: "pkg-underscore-email", in: "node_modules/.pnpm/@prisma+client@6.19.3_prisma@6.19.3_typescript/x", want: "<p>node_modules/.pnpm/@prisma+client@6.19.3_prisma@6.19.3_typescript/x</p>\n"},
		{name: "local-png-md-link", in: "[优化前原截图](/Users/binny/.codex/visualizations/2026/12/25/a/h5-02-card-before.png) · 说明", want: "<p>[优化前原截图](/Users/binny/.codex/visualizations/2026/12/25/a/h5-02-card-before.png) · 说明</p>\n"},
		{name: "bracket-url", in: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=[已隐藏]", want: "<p><a href=\"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=%5B%E5%B7%B2%E9%9A%90%E8%97%8F%5D\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=[已隐藏]</a></p>\n"},
		{name: "br-after-link", in: "下载项目 https://github.com/LeeSons/aotai.git\n</user_query>\n下一段", want: "<p>下载项目 <a href=\"https://github.com/LeeSons/aotai.git\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://github.com/LeeSons/aotai.git</a><br>\n&lt;/user_query&gt;<br>\n下一段</p>\n"},
		{name: "dots-host", in: "https://client-...gin.oray.com/", want: "<p>https://client-...gin.oray.com/</p>\n"},
		{name: "cjk-space-email", in: "官方： openworkbuddy@tencent.com。", want: "<p>官方： <a href=\"mailto:openworkbuddy@tencent.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">openworkbuddy@tencent.com</a>。</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
