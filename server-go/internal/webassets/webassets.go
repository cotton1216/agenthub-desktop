// Package webassets 提供根路径 / 下的移动 H5 静态资源。
//
// 行为逐路由对齐 relay/server.mjs 的 STATIC_FILES：
//   - / 与 /index.html -> index.html（no-cache）
//   - /app.js、/styles.css、/manifest.webmanifest（public, max-age=300）
//   - 精确路径匹配，其余一律 404 text/plain "Not Found"
//   - 独立的 H5 CSP（允许 ws:/wss: 与 data:/blob: 图片，脚本仅 'self'）
//
// 优先级：显式/探测到的磁盘目录（RELAY_PUBLIC_DIR 或可执行文件同级 public/，
// 每次请求读盘，保留线上替换 public/ 即生效、无需重启的热更新能力）；
// 磁盘目录缺失时回退到 go:embed 内嵌的当前生产 H5 副本（见 mobile/README.md）。
package webassets

import (
	"embed"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

//go:embed mobile/*
var mobileFS embed.FS

type fileSpec struct {
	name         string
	contentType  string
	cacheControl string
}

var files = map[string]fileSpec{
	"/index.html":           {"index.html", "text/html; charset=utf-8", "no-cache"},
	"/app.js":               {"app.js", "application/javascript; charset=utf-8", "public, max-age=300"},
	"/styles.css":           {"styles.css", "text/css; charset=utf-8", "public, max-age=300"},
	"/manifest.webmanifest": {"manifest.webmanifest", "application/manifest+json; charset=utf-8", "public, max-age=300"},
}

// h5CSP 与 relay/server.mjs 完全一致（注意与 /cloud 控制台 CSP 不同）。
const h5CSP = "default-src 'self'; img-src data: blob:; connect-src 'self' ws: wss:; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'"

// MobileHandler 处理移动 H5 静态请求。
type MobileHandler struct {
	diskDir  string
	embedded fs.FS
}

// NewMobile 创建处理器；diskDir 为空时使用内嵌资源。
func NewMobile(diskDir string) *MobileHandler {
	sub, err := fs.Sub(mobileFS, "mobile")
	if err != nil {
		panic(err)
	}
	return &MobileHandler{diskDir: strings.TrimSpace(diskDir), embedded: sub}
}

// DiskDir 返回当前使用的磁盘目录（可能为空，表示内嵌）。
func (m *MobileHandler) DiskDir() string { return m.diskDir }

// HasIndex 判断目录是否包含 index.html（用于探测默认 public/）。
func HasIndex(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	if fi, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && !fi.IsDir() {
		return true
	}
	return false
}

func (m *MobileHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	mapped := path
	if mapped == "/" {
		mapped = "/index.html"
	}
	spec, ok := files[mapped]
	if !ok || r.Method != http.MethodGet {
		writePlain(w, http.StatusNotFound, "Not Found")
		return
	}

	var body []byte
	var err error
	if m.diskDir != "" {
		body, err = os.ReadFile(filepath.Join(m.diskDir, spec.name))
	} else {
		body, err = fs.ReadFile(m.embedded, spec.name)
	}
	if err != nil {
		// 对齐 Node try/catch：磁盘文件缺失/不可读返回 500 Internal Error。
		writePlain(w, http.StatusInternalServerError, "Internal Error")
		return
	}

	h := w.Header()
	h.Set("Content-Type", spec.contentType)
	h.Set("Cache-Control", spec.cacheControl)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", h5CSP)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func writePlain(w http.ResponseWriter, status int, msg string) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, msg)
}
