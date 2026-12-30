package cloudmarkdown

// 第 7 批 Node 金样：不安全本地路径链接/图片的源码后缀保真（尖括号、前导空白、
// title、平衡括号），裸 URL 内 $...$ 不被数学规则切碎，以及 linkify 图片 alt 的
// decodeURI 还原。期望值由 src/cloud/cloud-markdown.mjs 的 renderCloudMessageHtml 生成。

import "testing"

func TestRealCorpusParityFixes3(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"angle_tail", "详见 [查看当前版本的会话管理说明](</Applications/如意AI.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/README.zh.md#L298>) 后续说明，占用约 27.13 GiB。\n", "<p>详见 [查看当前版本的会话管理说明](&lt;/Applications/如意AI.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/README.zh.md#L298&gt;) 后续说明，占用约 27.13 GiB。</p>\n"},
		{"leading_space", "[优化前原截图]( /Users/binny/.codex/visualizations/2026/12/25/a/h5-02-card-before.png) · 说明\n", "<p>[优化前原截图]( /Users/binny/.codex/visualizations/2026/12/25/a/h5-02-card-before.png) · 说明</p>\n"},
		{"url_math", "参考 https://gitlab.example.com/group/project/-/blob/main/config.yaml#/$ref/properties/foo/$ref/bar 末尾文本\n", "<p>参考 <a href=\"https://gitlab.example.com/group/project/-/blob/main/config.yaml#/$ref/properties/foo/$ref/bar\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://gitlab.example.com/group/project/-/blob/main/config.yaml#/$ref/properties/foo/$ref/bar</a> 末尾文本</p>\n"},
		{"url_math2", "地址 https://example.com/a/$ref/x$ref/y 结束\n", "<p>地址 <a href=\"https://example.com/a/$ref/x$ref/y\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://example.com/a/$ref/x$ref/y</a> 结束</p>\n"},
		{"angle_image", "![截图](</Users/binny/my dir/a b.png>) 后续\n", "<p>![截图](&lt;/Users/binny/my dir/a b.png&gt;) 后续</p>\n"},
		{"safe_link", "[官网](https://example.com/a?b=1&c=2) 与 [mailto](mailto:a@b.com)\n", "<p><a href=\"https://example.com/a?b=1&amp;c=2\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">官网</a> 与 <a href=\"mailto:a@b.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">mailto</a></p>\n"},
		{"angle_title", "[x](</tmp/a b.md> \"标题\") 尾巴\n", "<p>[x](&lt;/tmp/a b.md&gt; &quot;标题&quot;) 尾巴</p>\n"},
		{"paren_path", "[日志](file:///Users/binny/logs/a(b).txt) 结束\n", "<p>[日志](file:///Users/binny/logs/a(b).txt) 结束</p>\n"},
		{"cjk-label", "http://10.10.117.12:8086/api/drama/series/ca13dd7c-e985-4b16-8fd9-2b3543969bc4/files/characters/37f53562-354a-4cf4-9e6e-b13f6dac3f15/expression_%E6%B8%85%E5%86%B7%E5%A3%B0%E7%BA%BF.png?access_token=<REDACTED>    火山云 DNS，我需要配置什么吗\n", "<p><span class=\"md-image-alt\">图片：http://10.10.117.12:8086/api/drama/series/ca13dd7c-e985-4b16-8fd9-2b3543969bc4/files/characters/37f53562-354a-4cf4-9e6e-b13f6dac3f15/expression_清冷声线.png?access_token=</span>&lt;REDACTED&gt;    火山云 DNS，我需要配置什么吗</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
