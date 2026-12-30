// Package ruyimcp implements the Ruyi enterprise MCP capability broker.
//
// The desktop profile loads @xianxingtong/dsh-mcp-catalog and
// @xianxingtong/dsh-enterprise-mcp. Compere's standalone ACP profile does not,
// and the old Hub additionally sent mcpServers: []. This broker reproduces the
// platform side of that chain: IAM resource assertion -> Agent Server session
// token -> tool catalog -> ACP streamable-http MCP server declarations.
package ruyimcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	DefaultIAMOrigin      = "https://paas.thchengtay.com/iam"
	DefaultIAMClientID    = "ruyi-desktop"
	DefaultPlatformOrigin = "https://ai.thchengtay.com/adp-admin"

	defaultTimeout = 15 * time.Second
	tokenSkew      = 60 * time.Second
	catalogTTL     = 60 * time.Second
)

// Config controls deployment endpoints. Zero values use the shipped Ruyi
// deployment; tests override them with httptest servers.
type Config struct {
	RuyiHome       string
	IAMOrigin      string
	IAMClientID    string
	PlatformOrigin string
	HTTPClient     *http.Client
	Now            func() time.Time
}

// Server is one enabled enterprise MCP server projected from the catalog.
type Server struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	DisplayName string   `json:"displayName,omitempty"`
	Endpoint    string   `json:"endpoint"`
	Transport   string   `json:"transport"`
	Auth        string   `json:"auth"`
	Tools       []string `json:"tools,omitempty"`
}

// Catalog is the normalized tool-server projection.
type Catalog struct {
	Revision string   `json:"revision"`
	Servers  []Server `json:"servers"`
}

// Header is the ACP HTTP header shape.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// ServerConfig is an ACP session/new|resume mcpServers item.
type ServerConfig struct {
	Type    string   `json:"type"`
	Name    string   `json:"name"`
	URL     string   `json:"url"`
	Headers []Header `json:"headers"`
}

type Broker struct {
	cfg  Config
	http *http.Client
	now  func() time.Time

	mu          sync.Mutex
	creds       *Credentials
	platformTok string
	platformExp time.Time
	catalog     *Catalog
	catalogAt   time.Time
}

type tokenResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		AccessToken string `json:"accessToken"`
		ExpiresAt   string `json:"expiresAt"`
	} `json:"data"`
}

type oauthTokenResponse struct {
	AccessToken      string `json:"access_token"`
	RefreshToken     string `json:"refresh_token"`
	ExpiresIn        int64  `json:"expires_in"`
	Error            string `json:"error"`
	ErrorDescription string `json:"error_description"`
}

type resourceTokenResponse struct {
	AccessToken string `json:"access_token"`
}

type catalogResponse struct {
	Code int `json:"code"`
	Data struct {
		Page       int `json:"page"`
		TotalPages int `json:"totalPages"`
		Items      []struct {
			Server struct {
				ID         string `json:"id"`
				Name       string `json:"name"`
				ServiceKey string `json:"serviceKey"`
			} `json:"server"`
			Execution *struct {
				Mode      string  `json:"mode"`
				Transport *string `json:"transport"`
			} `json:"execution"`
			Tools []struct {
				Name       string `json:"name"`
				ResourceID string `json:"resourceId"`
			} `json:"tools"`
		} `json:"items"`
	} `json:"data"`
}

func New(cfg Config) (*Broker, error) {
	if cfg.RuyiHome == "" {
		return nil, errors.New("ruyi home is required")
	}
	if cfg.IAMOrigin == "" {
		cfg.IAMOrigin = DefaultIAMOrigin
	}
	if cfg.IAMClientID == "" {
		cfg.IAMClientID = DefaultIAMClientID
	}
	if cfg.PlatformOrigin == "" {
		cfg.PlatformOrigin = DefaultPlatformOrigin
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: defaultTimeout}
	}
	creds, err := LoadCredentials(cfg.RuyiHome)
	if err != nil {
		return nil, err
	}
	return &Broker{cfg: cfg, http: hc, now: cfg.Now, creds: creds}, nil
}

// RefreshCredentials reloads the local document after the desktop app signs in
// or rotates tokens. The broker never mutates the file.
func (b *Broker) RefreshCredentials() error {
	creds, err := LoadCredentials(b.cfg.RuyiHome)
	if err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.creds = creds
	b.platformTok = ""
	b.catalog = nil
	return nil
}

// ACPServers returns the declarations to pass in session/new and session/resume.
// Callers must invoke it after each resume because the platform token can rotate.
func (b *Broker) ACPServers(ctx context.Context) ([]ServerConfig, error) {
	catalog, err := b.Catalog(ctx, false)
	if err != nil {
		return nil, err
	}
	token, err := b.PlatformToken(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ServerConfig, 0, len(catalog.Servers))
	for _, server := range catalog.Servers {
		out = append(out, ServerConfig{
			Type:    "http",
			Name:    server.Name,
			URL:     server.Endpoint,
			Headers: []Header{{Name: "Authorization", Value: "Bearer " + token}},
		})
	}
	return out, nil
}

func (b *Broker) Catalog(ctx context.Context, force bool) (*Catalog, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !force && b.catalog != nil && b.now().Sub(b.catalogAt) < catalogTTL {
		return b.catalog, nil
	}
	token, err := b.platformTokenLocked(ctx)
	if err != nil {
		return nil, err
	}
	servers, err := b.fetchCatalogLocked(ctx, token)
	if err != nil {
		return nil, err
	}
	catalog := &Catalog{Revision: fmt.Sprintf("%d", b.now().UnixMilli()), Servers: servers}
	b.catalog = catalog
	b.catalogAt = b.now()
	return catalog, nil
}

func (b *Broker) PlatformToken(ctx context.Context) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.platformTokenLocked(ctx)
}

func (b *Broker) platformTokenLocked(ctx context.Context) (string, error) {
	if b.platformTok != "" && b.platformExp.After(b.now().Add(tokenSkew)) {
		return b.platformTok, nil
	}
	assertion, err := b.iamAssertionLocked(ctx)
	if err != nil {
		return "", err
	}
	body, err := b.postJSON(ctx, b.cfg.PlatformOrigin+"/api/v2/auth/oidc/session", map[string]string{"token": assertion}, "")
	if err != nil {
		return "", fmt.Errorf("exchange Ruyi platform session: %w", err)
	}
	var resp tokenResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return "", fmt.Errorf("decode platform session: %w", err)
	}
	if resp.Code != 0 || resp.Data.AccessToken == "" {
		return "", fmt.Errorf("platform session rejected: code=%d message=%s", resp.Code, resp.Message)
	}
	expiresAt, err := time.Parse(time.RFC3339, resp.Data.ExpiresAt)
	if err != nil {
		// The desktop treats an invalid expiry as a protocol error. Keep a short
		// conservative cache only when the server omitted it.
		expiresAt = b.now().Add(5 * time.Minute)
	}
	b.platformTok = resp.Data.AccessToken
	b.platformExp = expiresAt
	return b.platformTok, nil
}

func (b *Broker) iamAssertionLocked(ctx context.Context) (string, error) {
	if b.creds == nil {
		return "", errors.New("Ruyi credentials are unavailable")
	}
	if !b.creds.iamUsable(b.now(), tokenSkew) {
		if err := b.refreshIAMLocked(ctx); err != nil {
			return "", fmt.Errorf("refresh Ruyi IAM session: %w", err)
		}
	}
	body, err := b.postJSON(ctx, b.cfg.IAMOrigin+"/api/oidc/resource-token", map[string]string{
		"audience": "agent-platform-xxt",
		"scope":    "agent-platform.session",
	}, b.creds.IAMAccess)
	if err != nil {
		return "", fmt.Errorf("mint agent-platform assertion: %w", err)
	}
	var resp resourceTokenResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return "", fmt.Errorf("decode resource token: %w", err)
	}
	if resp.AccessToken == "" {
		return "", errors.New("IAM resource-token response did not include access_token")
	}
	return resp.AccessToken, nil
}

func (b *Broker) refreshIAMLocked(ctx context.Context) error {
	if b.creds == nil || b.creds.IAMRefresh == "" {
		return errors.New("Ruyi IAM access token is expired and no refresh token is stored")
	}
	form := url.Values{}
	form.Set("grant_type", "refresh_token")
	form.Set("refresh_token", b.creds.IAMRefresh)
	form.Set("client_id", b.cfg.IAMClientID)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, b.cfg.IAMOrigin+"/api/oidc/token", strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := b.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("IAM refresh HTTP %d: %s", resp.StatusCode, truncate(raw, 200))
	}
	var tokens oauthTokenResponse
	if err := json.Unmarshal(raw, &tokens); err != nil {
		return err
	}
	if tokens.AccessToken == "" {
		return fmt.Errorf("IAM refresh failed: %s %s", tokens.Error, tokens.ErrorDescription)
	}
	b.creds.IAMAccess = tokens.AccessToken
	if tokens.RefreshToken != "" {
		b.creds.IAMRefresh = tokens.RefreshToken
	}
	if tokens.ExpiresIn > 0 {
		b.creds.IAMExpires = b.now().Add(time.Duration(tokens.ExpiresIn) * time.Second)
	}
	return nil
}

func (b *Broker) fetchCatalogLocked(ctx context.Context, token string) ([]Server, error) {
	enabled := map[string]bool{}
	hasPreference := false
	if b.creds != nil && b.creds.HasEnterpriseRecord {
		hasPreference = true
		if b.creds.EnterpriseVersion == 1 {
			for _, id := range b.creds.EnabledEnterprise {
				enabled[id] = true
			}
		} else {
			for _, id := range b.creds.DisabledEnterprise {
				enabled[id] = false
			}
		}
	}
	out := []Server{}
	page := 1
	for {
		u := strings.TrimRight(b.cfg.PlatformOrigin, "/") + "/api/v2/openapi/catalog/resources?" + url.Values{
			"kind":     {"tool"},
			"page":     {fmt.Sprintf("%d", page)},
			"pageSize": {"100"},
		}.Encode()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := b.http.Do(req)
		if err != nil {
			return nil, err
		}
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if resp.StatusCode == http.StatusUnauthorized {
			return nil, errors.New("Ruyi platform token expired; retry after credential refresh")
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, fmt.Errorf("catalog HTTP %d: %s", resp.StatusCode, truncate(raw, 200))
		}
		var parsed catalogResponse
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return nil, fmt.Errorf("decode catalog: %w", err)
		}
		for _, item := range parsed.Data.Items {
			serverID := item.Server.ID
			if serverID == "" {
				continue
			}
			if hasPreference && b.creds.EnterpriseVersion == 1 {
				if !enabled[serverID] {
					continue
				}
			} else if hasPreference && b.creds.EnterpriseVersion >= 2 {
				if disabled, ok := enabled[serverID]; ok && !disabled {
					continue
				}
			}
			if !supportedCatalogExecution(item.Execution) {
				continue
			}
			namespace := mcpNamespace(serverID)
			tools := make([]string, 0, len(item.Tools))
			for _, tool := range item.Tools {
				if tool.Name != "" {
					tools = append(tools, tool.Name)
				}
			}
			out = append(out, Server{
				ID:          serverID,
				Name:        namespace,
				DisplayName: item.Server.Name,
				Endpoint:    strings.TrimRight(b.cfg.PlatformOrigin, "/") + "/api/v2/openapi/execute/mcp-servers/" + url.PathEscape(serverID) + "/calls",
				Transport:   "streamable-http",
				Auth:        "platform",
				Tools:       tools,
			})
		}
		if page >= parsed.Data.TotalPages || len(parsed.Data.Items) == 0 {
			break
		}
		page++
	}
	return out, nil
}

func supportedCatalogExecution(exec *struct {
	Mode      string  `json:"mode"`
	Transport *string `json:"transport"`
}) bool {
	if exec == nil {
		return false
	}
	switch exec.Mode {
	case "http":
		// The platform proxies REST-style tools through the same /calls endpoint.
		return true
	case "connection_revision", "resource_direct":
		return exec.Transport != nil && *exec.Transport == "streamable_http"
	default:
		return false
	}
}

func (b *Broker) postJSON(ctx context.Context, endpoint string, payload any, bearer string) ([]byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := b.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, truncate(body, 300))
	}
	return body, nil
}

func truncate(b []byte, n int) string {
	s := strings.TrimSpace(string(b))
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
