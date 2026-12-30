package webassets

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEmbeddedMobileAssets(t *testing.T) {
	h := NewMobile("")
	srv := httptest.NewServer(h)
	defer srv.Close()

	cases := []struct {
		path        string
		wantCT      string
		wantCache   string
		wantCSPPart string
	}{
		{"/", "text/html", "no-cache", "ws: wss:"},
		{"/index.html", "text/html", "no-cache", "frame-ancestors 'none'"},
		{"/app.js", "application/javascript", "public, max-age=300", "script-src 'self'"},
		{"/styles.css", "text/css", "public, max-age=300", "style-src 'self'"},
		{"/manifest.webmanifest", "application/manifest+json", "public, max-age=300", ""},
	}
	for _, c := range cases {
		resp, err := http.Get(srv.URL + c.path)
		if err != nil {
			t.Fatalf("GET %s: %v", c.path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 {
			t.Fatalf("GET %s status=%d body=%q", c.path, resp.StatusCode, string(body))
		}
		if !strings.Contains(resp.Header.Get("Content-Type"), c.wantCT) {
			t.Fatalf("GET %s CT=%q want %q", c.path, resp.Header.Get("Content-Type"), c.wantCT)
		}
		if resp.Header.Get("Cache-Control") != c.wantCache {
			t.Fatalf("GET %s cache=%q want %q", c.path, resp.Header.Get("Cache-Control"), c.wantCache)
		}
		if resp.Header.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("GET %s missing nosniff", c.path)
		}
		if c.wantCSPPart != "" && !strings.Contains(resp.Header.Get("Content-Security-Policy"), c.wantCSPPart) {
			t.Fatalf("GET %s CSP=%q missing %q", c.path, resp.Header.Get("Content-Security-Policy"), c.wantCSPPart)
		}
		if len(body) == 0 {
			t.Fatalf("GET %s empty body", c.path)
		}
	}

	// 精确路径：未知路径 404 且无额外包装。
	resp, err := http.Get(srv.URL + "/nope")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 404 || string(body) != "Not Found" {
		t.Fatalf("unknown = %d %q", resp.StatusCode, string(body))
	}

	// 非 GET 即使是静态路径也 404（对齐 Node）。
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/app.js", nil)
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != 404 {
		t.Fatalf("POST /app.js = %d want 404", resp2.StatusCode)
	}
}

func TestDiskDirOverrideAndHotRead(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>v1</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	h := NewMobile(dir)
	if h.DiskDir() != dir {
		t.Fatalf("diskDir=%q", h.DiskDir())
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	get := func() string {
		resp, err := http.Get(srv.URL + "/")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		return string(b)
	}
	if got := get(); got != "<html>v1</html>" {
		t.Fatalf("v1 = %q", got)
	}
	// 每请求读盘：替换文件后立即生效（热更新）。
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>v2</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := get(); got != "<html>v2</html>" {
		t.Fatalf("v2 = %q (hot read failed)", got)
	}
}

func TestDiskDirMissingFileIs500(t *testing.T) {
	dir := t.TempDir() // 空目录：无 index.html
	h := NewMobile(dir)
	srv := httptest.NewServer(h)
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 500 || string(body) != "Internal Error" {
		t.Fatalf("missing disk file = %d %q", resp.StatusCode, string(body))
	}
}

func TestHasIndex(t *testing.T) {
	if HasIndex("") {
		t.Fatal("empty dir should be false")
	}
	dir := t.TempDir()
	if HasIndex(dir) {
		t.Fatal("empty temp dir should be false")
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !HasIndex(dir) {
		t.Fatal("dir with index.html should be true")
	}
}
