package ruyimcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func writeTestCredentials(t *testing.T, home string) {
	t.Helper()
	expires := time.Now().Add(time.Hour).UnixMilli()
	doc := `records:
  ai-server-account/iam:
    kind: grant
    payload:
      id: iam-1
      access: iam-access
      refresh: iam-refresh
      expiresAt: ` + itoa(expires) + `
      issuer: https://iam.example
      client: ruyi-desktop
  mcp-manager/enterprise:
    kind: grant
    payload:
      version: 2
      revision: 3
      disabled:
        - disabled-server
`
	if err := os.WriteFile(filepath.Join(home, ".credentials.yaml"), []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
}

func itoa(v int64) string {
	return strconv.FormatInt(v, 10)
}

func TestACPServersFromCatalog(t *testing.T) {
	home := t.TempDir()
	writeTestCredentials(t, home)

	var gotResourceAuth, gotExchangeBody, gotCatalogAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/iam/api/oidc/resource-token":
			gotResourceAuth = r.Header.Get("Authorization")
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["audience"] != "agent-platform-xxt" || body["scope"] != "agent-platform.session" {
				t.Errorf("unexpected resource token body: %#v", body)
			}
			_, _ = w.Write([]byte(`{"access_token":"assertion-1"}`))
		case "/adp/api/v2/auth/oidc/session":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			gotExchangeBody = body["token"]
			_, _ = w.Write([]byte(`{"code":0,"data":{"accessToken":"platform-token","expiresAt":"` + time.Now().Add(time.Hour).Format(time.RFC3339) + `"}}`))
		case "/adp/api/v2/openapi/catalog/resources":
			gotCatalogAuth = r.Header.Get("Authorization")
			_, _ = w.Write([]byte(`{"code":0,"data":{"page":1,"totalPages":1,"items":[
				{"server":{"id":"enabled-http","name":"天气"},"execution":{"mode":"http","transport":null},"tools":[{"name":"get_weather"}]},
				{"server":{"id":"enabled-mcp","name":"消息中心"},"execution":{"mode":"connection_revision","transport":"streamable_http"},"tools":[{"name":"list_messages"}]},
				{"server":{"id":"disabled-server","name":"禁用"},"execution":{"mode":"http","transport":null},"tools":[]},
				{"server":{"id":"unsupported","name":"不支持"},"execution":{"mode":"connection_revision","transport":"stdio"},"tools":[]}
			]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	b, err := New(Config{
		RuyiHome:       home,
		IAMOrigin:      srv.URL + "/iam",
		PlatformOrigin: srv.URL + "/adp",
	})
	if err != nil {
		t.Fatal(err)
	}
	servers, err := b.ACPServers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if gotResourceAuth != "Bearer iam-access" || gotExchangeBody != "assertion-1" || gotCatalogAuth != "Bearer platform-token" {
		t.Fatalf("auth chain wrong: resource=%q exchange=%q catalog=%q", gotResourceAuth, gotExchangeBody, gotCatalogAuth)
	}
	if len(servers) != 2 {
		t.Fatalf("expected 2 enabled supported servers, got %#v", servers)
	}
	if servers[0].Type != "http" || servers[0].Name != mcpNamespace("enabled-http") {
		t.Fatalf("unexpected first server: %#v", servers[0])
	}
	if servers[0].URL != srv.URL+"/adp/api/v2/openapi/execute/mcp-servers/enabled-http/calls" {
		t.Fatalf("unexpected endpoint: %s", servers[0].URL)
	}
	if len(servers[0].Headers) != 1 || servers[0].Headers[0].Name != "Authorization" || servers[0].Headers[0].Value != "Bearer platform-token" {
		t.Fatalf("unexpected headers: %#v", servers[0].Headers)
	}
	if servers[1].Name != mcpNamespace("enabled-mcp") {
		t.Fatalf("unexpected second server: %#v", servers[1])
	}
}

func TestLoadCredentialsMissingEnterpriseDefaultsEnabled(t *testing.T) {
	home := t.TempDir()
	expires := time.Now().Add(time.Hour).UnixMilli()
	err := os.WriteFile(filepath.Join(home, ".credentials.yaml"), []byte(`records:
  ai-server-account/iam:
    kind: grant
    payload:
      id: iam-1
      access: access
      refresh: refresh
      expiresAt: `+itoa(expires)+`
`), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	creds, err := LoadCredentials(home)
	if err != nil {
		t.Fatal(err)
	}
	if creds.HasEnterpriseRecord || len(creds.DisabledEnterprise) != 0 {
		t.Fatalf("unexpected enterprise record: %#v", creds)
	}
}

func TestLoadCredentialsReadsAIAPIKeyRef(t *testing.T) {
	home := t.TempDir()
	err := os.WriteFile(filepath.Join(home, ".credentials.yaml"), []byte(`refs:
  AI_SERVER_API_KEY: secret-ai-key
records: {}
`), 0o600)
	if err != nil {
		t.Fatal(err)
	}
	creds, err := LoadCredentials(home)
	if err != nil {
		t.Fatal(err)
	}
	if creds.AIAPIKey != "secret-ai-key" {
		t.Fatalf("unexpected AI API key: %q", creds.AIAPIKey)
	}
}
