package cloudmarkdown

// 第 10 批 Node 金样：linkify-it 前驱边界（仅字母数字/下划线阻断，“:-” 与 “.”“-”
// 不阻断）与主机名下划线拒绝（路径下划线允许）。期望由
// src/cloud/cloud-markdown.mjs 的 renderCloudMessageHtml 生成。

import "testing"

func TestRealCorpusParityFixes6(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"default_operator_url", "SERVER_CONSOLE_API_URL: ${SERVER_CONSOLE_API_URL:-http://api:5001} end", "<p>SERVER_CONSOLE_API_URL: ${SERVER_CONSOLE_API_URL:-<a href=\"http://api:5001\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://api:5001</a>} end</p>\n"},
		{"underscore_host_not_linked", "HTTP_PROXY=http://agent_ssrf_proxy:3128 end", "<p>HTTP_PROXY=http://agent_ssrf_proxy:3128 end</p>\n"},
		{"underscore_host_path_ok", "see http://api:5001 and http://agent_ssrf_proxy:3128/x done", "<p>see <a href=\"http://api:5001\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://api:5001</a> and http://agent_ssrf_proxy:3128/x done</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
