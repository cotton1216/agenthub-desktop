package cloudmarkdown

// 第 9 批 Node 金样：同一消息中多个同前缀本地路径链接/图片，不安全链接后缀
// 还原时不得被更早的目录链接通过“反向包含”截胡而吞掉文件名。期望由
// src/cloud/cloud-markdown.mjs 的 renderCloudMessageHtml 生成。

import "testing"

func TestRealCorpusParityFixes5(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"prefix_links", "目录 [候选包目录](/Users/binny/worktrees/r03-delivery.bhx9ivya/) 见下： [API bundle](/Users/binny/worktrees/r03-delivery.bhx9ivya/api.bundle) · [Web bundle](/Users/binny/worktrees/r03-delivery.bhx9ivya/web.bundle) 完", "<p>目录 [候选包目录](/Users/binny/worktrees/r03-delivery.bhx9ivya/) 见下： [API bundle](/Users/binny/worktrees/r03-delivery.bhx9ivya/api.bundle) · [Web bundle](/Users/binny/worktrees/r03-delivery.bhx9ivya/web.bundle) 完</p>\n"},
		{"prefix_images", "旧目录 [d](/Users/x/dir/) 图片 ![a](/Users/x/dir/a.png) 与 ![b](/Users/x/dir/b.png) 结束", "<p>旧目录 [d](/Users/x/dir/) 图片 ![a](/Users/x/dir/a.png) 与 ![b](/Users/x/dir/b.png) 结束</p>\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RenderCloudMessageHTML(tc.in); got != tc.want {
				t.Fatalf("渲染与 Node 金样不一致\n--- want ---\n%s\n--- got ---\n%s", tc.want, got)
			}
		})
	}
}
