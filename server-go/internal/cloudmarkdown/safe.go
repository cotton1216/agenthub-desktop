// Package cloudmarkdown 是 src/cloud/cloud-markdown.mjs 的 Go 等价实现：
// 云端网页控制台专用的安全 Markdown 渲染器。
//
// 安全原则与 Node 版一致：
//   - 不启用原始 HTML（html:false），所有原始 HTML 经转义后以文本输出；
//   - 链接仅放行 http/https/mailto，图片仅放行 https 与光栅 base64 data URI（含 cloud-blob: 私有附件）；
//   - 所有动态文本经 HTML 转义，自定义标签只拼接固定 class 与转义后的属性。
package cloudmarkdown

import (
	"net/url"
	"regexp"
	"strings"
)

var (
	dangerousSchemeRe = regexp.MustCompile(`(?i)^(?:javascript|vbscript|data|file|blob):`)
	safeHrefRe        = regexp.MustCompile(`(?i)^(?:https?://|mailto:)`)
	cloudBlobRe       = regexp.MustCompile(`^cloud-blob:([a-f0-9]{64})$`)
	httpsImgRe        = regexp.MustCompile(`(?i)^https://`)
	rasterDataRe      = regexp.MustCompile(`(?i)^data:image/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$`)
	imgExtRe          = regexp.MustCompile(`(?i)\.(?:png|jpe?g|webp|gif)$`)
	imgTplvRe         = regexp.MustCompile(`(?i)\.(?:png|jpe?g|webp|gif)~[^/]*$`)
	imageLinkTextRe   = regexp.MustCompile(`(?i)^(?:image|screenshot|photo|picture|图片|截图)$`)
)

const maxDataURILen = 3_500_000

// IsSafeHref 对齐 Node isSafeHref：先在去除控制字符/空白的紧凑串上拦截危险协议，
// 再要求原始（trim 后）URL 以 http(s)/mailto 开头。
func IsSafeHref(href string) bool {
	raw := strings.TrimSpace(href)
	if raw == "" {
		return false
	}
	compact := stripControlAndSpace(raw)
	if dangerousSchemeRe.MatchString(compact) {
		return false
	}
	return safeHrefRe.MatchString(raw)
}

// IsSafeImageSrc 对齐 Node isSafeImageSrc。
func IsSafeImageSrc(src string) bool {
	raw := strings.TrimSpace(src)
	if raw == "" {
		return false
	}
	if cloudBlobRe.MatchString(raw) {
		return true
	}
	compact := stripControlAndSpace(raw)
	if httpsImgRe.MatchString(compact) && !strings.ContainsAny(raw, "<>\"") {
		return true
	}
	if len(raw) <= maxDataURILen && rasterDataRe.MatchString(raw) {
		return true
	}
	return false
}

// IsImageLinkSource 识别指向图片本身的链接（含火山 ~tplv 参数），对齐 isImageLinkSource。
func IsImageLinkSource(src string) bool {
	raw := strings.TrimSpace(src)
	if raw == "" {
		return false
	}
	if regexp.MustCompile(`(?i)^(?:javascript|vbscript|mailto|tel|data):`).MatchString(raw) {
		return false
	}
	base := raw
	if i := strings.IndexAny(base, "?#"); i >= 0 {
		base = base[:i]
	}
	decoded := base
	if d, err := url.PathUnescape(base); err == nil {
		decoded = d
	}
	return imgExtRe.MatchString(decoded) || imgTplvRe.MatchString(decoded)
}

// IsImageLinkText 判断链接文案是否为常见图片占位词（[Image](...) / [图片](...)）。
func IsImageLinkText(text string) bool {
	return imageLinkTextRe.MatchString(strings.TrimSpace(text))
}

// CloudBlobSHA 返回 cloud-blob:<64hex> 中的 sha；不匹配返回空串。
func CloudBlobSHA(src string) string {
	m := cloudBlobRe.FindStringSubmatch(strings.TrimSpace(src))
	if m == nil {
		return ""
	}
	return m[1]
}

func stripControlAndSpace(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r <= 0x20 {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}
