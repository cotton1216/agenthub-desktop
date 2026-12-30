package cloudmarkdown

// Code generated from Node renderCloudMessageHtml golden output; DO NOT EDIT BY HAND.
// 第 6 批真实语料归因修复（下划线/方括号跨段、邮箱前缀扩展、尖括号字面量、
// 显式链接 CJK 编码、省略号主机回退、畸形端口、HTML 实体边界、CRLF 归一）。

import "testing"

func TestRealCorpusParityFixes2(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"underscore_url", "点击链接打开👉 https://m.toutiao.com/is/Ds_ya7RMVNY/ 结束", "<p>点击链接打开👉 <a href=\"https://m.toutiao.com/is/Ds_ya7RMVNY/\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://m.toutiao.com/is/Ds_ya7RMVNY/</a> 结束</p>\n"},
		{"bracket_url", "webhook?key=[已隐藏] 支持智能体", "<p>webhook?key=[已隐藏] 支持智能体</p>\n"},
		{"slash_email", "身份 oymy/487008159@qq.com 完成", "<p>身份 <a href=\"mailto:oymy/487008159@qq.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">oymy/487008159@qq.com</a> 完成</p>\n"},
		{"path_email", "/tmp/ruyi-icon/appicon.iconset/icon_128x128@2x.png 已生成", "<p><a href=\"mailto:/tmp/ruyi-icon/appicon.iconset/icon_128x128@2x.png\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">/tmp/ruyi-icon/appicon.iconset/icon_128x128@2x.png</a> 已生成</p>\n"},
		{"eq_quote_email", "email='zhang3@atguigu.com 配置", "<p><a href=\"mailto:email='zhang3@atguigu.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">email='zhang3@atguigu.com</a> 配置</p>\n"},
		{"angle_link", "[查看当前版本的会话管理说明](</Applications/如意AI.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/README.zh.md#L298>)", "<p>[查看当前版本的会话管理说明](&lt;/Applications/如意AI.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/README.zh.md#L298&gt;)</p>\n"},
		{"cjk_frag_link", "我对照了[官方技能文档](https://open.workbuddy.cn/docs/skill#技能市场)，并检查目录。", "<p>我对照了<a href=\"https://open.workbuddy.cn/docs/skill#%E6%8A%80%E8%83%BD%E5%B8%82%E5%9C%BA\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">官方技能文档</a>，并检查目录。</p>\n"},
		{"cjk_path_link", "下载 [会议样本-双人-16k.m4a](http://10.10.20.49:8765/会议样本-双人-16k.m4a) 即可。", "<p>下载 <a href=\"http://10.10.20.49:8765/%E4%BC%9A%E8%AE%AE%E6%A0%B7%E6%9C%AC-%E5%8F%8C%E4%BA%BA-16k.m4a\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">会议样本-双人-16k.m4a</a> 即可。</p>\n"},
		{"ellipsis_kuwo", "curl -s 'https://www.kuwo...kw_token=0' | head -c 600", "<p>curl -s '<a href=\"https://www.kuwo\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://www.kuwo</a>...kw_token=0' | head -c 600</p>\n"},
		{"ellipsis_git", "已运行 git ls-remote https://git...silk-video 2>&1 | head -5", "<p>已运行 git ls-remote <a href=\"https://git\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://git</a>...silk-video 2&gt;&amp;1 | head -5</p>\n"},
		{"malformed_port", "curl -s http://localhost:...ol 2>/dev/null", "<p>curl -s <a href=\"http://localhost\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://localhost</a>:...ol 2&gt;/dev/null</p>\n"},
		{"quote_entity", "--dart-define=RELAY_SERVER=&quot;http://127.0.0.1:8090&quot; --dart-define=X=&quot;y&quot;", "<p>--dart-define=RELAY_SERVER=&quot;<a href=\"http://127.0.0.1:8090\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://127.0.0.1:8090</a>&quot; --dart-define=X=&quot;y&quot;</p>\n"},
		{"key12_hyphen", "见 https://client-...gin.oray.com/path 不应链接", "<p>见 https://client-...gin.oray.com/path 不应链接</p>\n"},
		{"crlf_code", "```\nline1\nline2\n```", "<div class=\"md-code\"><div class=\"md-code-head\"><span class=\"md-code-lang\">text</span><button type=\"button\" class=\"md-copy-btn\">复制代码</button></div><pre class=\"md-pre\"><code>line1\nline2</code></pre></div>\n"},
		{"merge_underscore", "http://10.10.117.12:8888/xxt/ai-server/ruyi-ai-app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fvoice-call-online-first 尾巴", "<p><a href=\"http://10.10.117.12:8888/xxt/ai-server/ruyi-ai-app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fvoice-call-online-first\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://10.10.117.12:8888/xxt/ai-server/ruyi-ai-app/-/merge_requests/new?merge_request[source_branch]=feat%2Fvoice-call-online-first</a> 尾巴</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("%s mismatch\n--- want ---\n%s\n--- got ---\n%s", tc.name, tc.want, got)
			}
		})
	}
}
