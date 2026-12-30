package cloudmarkdown

// 第 11 批 Node 金样：linkify-it 分隔符配对（()[]{}）、尾部冒号/引号、空端口与
// 编码斜杠主机。期望由 src/cloud/cloud-markdown.mjs 的 renderCloudMessageHtml 生成。

import "testing"

func TestRealCorpusParityFixes7(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"brace1", "http://localhost/e/{hook_id} x", "<p><a href=\"http://localhost/e/%7Bhook_id%7D\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://localhost/e/{hook_id}</a> x</p>\n"},
		{"brace2", "http://x.com/{a}/{b} end", "<p><a href=\"http://x.com/%7Ba%7D/%7Bb%7D\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/{a}/{b}</a> end</p>\n"},
		{"brace-unclosed", "http://x.com/{unclosed end", "<p><a href=\"http://x.com/\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/</a>{unclosed end</p>\n"},
		{"brace-closeonly", "http://x.com/a}b end", "<p><a href=\"http://x.com/a\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/a</a>}b end</p>\n"},
		{"seq17", "http://x.com/send?key=abc]配置找不到", "<p><a href=\"http://x.com/send?key=abc\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/send?key=abc</a>]配置找不到</p>\n"},
		{"seq3", "fatal: unable to access 'http://github.com/redis-stack/homebrew-redis-stack/': Failed to connect", "<p>fatal: unable to access '<a href=\"http://github.com/redis-stack/homebrew-redis-stack/\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://github.com/redis-stack/homebrew-redis-stack/</a>': Failed to connect</p>\n"},
		{"seq34", "(http://gitlab.com/):", "<p>(<a href=\"http://gitlab.com/\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://gitlab.com/</a>):</p>\n"},
		{"docker", "http://%2Fvar%2Frun%2Fdocker.sock/_ping", "<p>http://%2Fvar%2Frun%2Fdocker.sock/_ping</p>\n"},
		{"portempty", "http://x.com:", "<p><a href=\"http://x.com\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com</a>:</p>\n"},
		{"colonword", "http://x.com/a:b:", "<p><a href=\"http://x.com/a:b:\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/a:b:</a></p>\n"},
		{"commacolon", "http://x.com/a,:", "<p><a href=\"http://x.com/a,:\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/a,:</a></p>\n"},
		{"wikiparen", "http://x.com/Foo_(bar)", "<p><a href=\"http://x.com/Foo_(bar)\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">http://x.com/Foo_(bar)</a></p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
