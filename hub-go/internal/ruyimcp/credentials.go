package ruyimcp

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	iamCredentialKey        = "ai-server-account/iam"
	enterpriseCredentialKey = "mcp-manager/enterprise"
)

// Credentials is the read-only slice of Ruyi's local credential document needed
// by the Go MCP Capability Broker. The broker never writes tokens back to the
// desktop credential store.
type Credentials struct {
	IAMAccess  string
	IAMRefresh string
	IAMExpires time.Time
	IAMID      string
	AIAPIKey   string

	DisabledEnterprise  []string
	EnabledEnterprise   []string
	EnterpriseVersion   int
	HasEnterpriseRecord bool
}

type credentialsDocument struct {
	Records map[string]credentialRecord `yaml:"records"`
	Refs    map[string]string           `yaml:"refs"`
}

type credentialRecord struct {
	Kind    string    `yaml:"kind"`
	Payload yaml.Node `yaml:"payload"`
}

type iamPayload struct {
	ID        string `yaml:"id"`
	Access    string `yaml:"access"`
	Refresh   string `yaml:"refresh"`
	ExpiresAt int64  `yaml:"expiresAt"`
	Issuer    string `yaml:"issuer"`
	Client    string `yaml:"client"`
}

type enterprisePayload struct {
	Version  int      `yaml:"version"`
	Revision int64    `yaml:"revision"`
	Disabled []string `yaml:"disabled"`
	Enabled  []string `yaml:"enabled"`
}

type accountPayload struct {
	APIKey struct {
		Value string `yaml:"value"`
	} `yaml:"apiKey"`
}

// LoadCredentials reads the same .credentials.yaml used by the Ruyi desktop
// host. A missing enterprise preference means every catalog server is enabled,
// matching the desktop's empty v2 disabled set.
func LoadCredentials(ruyiHome string) (*Credentials, error) {
	path := filepath.Join(ruyiHome, ".credentials.yaml")
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read Ruyi credentials: %w", err)
	}
	var doc credentialsDocument
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("parse Ruyi credentials: %w", err)
	}
	out := &Credentials{}
	if rec, ok := doc.Records[iamCredentialKey]; ok && rec.Kind == "grant" {
		var p iamPayload
		if err := rec.Payload.Decode(&p); err != nil {
			return nil, fmt.Errorf("decode IAM credential: %w", err)
		}
		out.IAMID = p.ID
		out.IAMAccess = p.Access
		out.IAMRefresh = p.Refresh
		if p.ExpiresAt > 0 {
			out.IAMExpires = time.UnixMilli(p.ExpiresAt)
		}
	}
	if rec, ok := doc.Records[enterpriseCredentialKey]; ok && rec.Kind == "grant" {
		var p enterprisePayload
		if err := rec.Payload.Decode(&p); err != nil {
			return nil, fmt.Errorf("decode enterprise MCP preference: %w", err)
		}
		out.HasEnterpriseRecord = true
		out.EnterpriseVersion = p.Version
		out.DisabledEnterprise = p.Disabled
		out.EnabledEnterprise = p.Enabled
	}
	if key := strings.TrimSpace(doc.Refs["AI_SERVER_API_KEY"]); key != "" {
		out.AIAPIKey = key
	} else if rec, ok := doc.Records["ai-server-account/account"]; ok && rec.Kind == "grant" {
		var p accountPayload
		if err := rec.Payload.Decode(&p); err == nil {
			out.AIAPIKey = strings.TrimSpace(p.APIKey.Value)
		}
	}
	return out, nil
}

func (c *Credentials) iamUsable(now time.Time, skew time.Duration) bool {
	return c != nil && c.IAMAccess != "" && (c.IAMExpires.IsZero() || c.IAMExpires.After(now.Add(skew)))
}
