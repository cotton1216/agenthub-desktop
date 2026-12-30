// Package mobilehost implements the phone-facing JSON protocol over LAN or
// the server-go relay tunnel. It is intentionally compatible with the legacy
// Compere mobile client while the Go Hub replaces the Node host runtime.
package mobilehost

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Device is a paired phone record. Only the SHA-256 token hash is stored.
type Device struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	TokenHash  string `json:"tokenHash"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
}

// PairCode is a one-time pairing code hash record.
type PairCode struct {
	ExpiresAt int64 `json:"expiresAt"`
}

// AccessConfig is the subset of ~/.compere/remote-access.json used by Go Host.
type AccessConfig struct {
	Version      int                 `json:"version"`
	DeviceID     string              `json:"deviceId"`
	DeviceSecret string              `json:"deviceSecret"`
	RelayEnabled bool                `json:"relayEnabled"`
	RelayURL     string              `json:"relayUrl"`
	RelayKey     string              `json:"relayKey"`
	LANEnabled   bool                `json:"lanEnabled"`
	LANPort      int                 `json:"lanPort"`
	Devices      []Device            `json:"devices"`
	PairCodes    map[string]PairCode `json:"pairCodes"`
	mu           sync.Mutex          `json:"-"`
	path         string              `json:"-"`
	now          func() time.Time    `json:"-"`
}

// LoadAccess reads the existing remote-access store without modifying it.
func LoadAccess(path string) (*AccessConfig, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg AccessConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("解析 remote-access.json 失败: %w", err)
	}
	if cfg.Version == 0 {
		cfg.Version = 1
	}
	if cfg.Devices == nil {
		cfg.Devices = []Device{}
	}
	if cfg.PairCodes == nil {
		cfg.PairCodes = map[string]PairCode{}
	}
	cfg.path = path
	cfg.now = time.Now
	if strings.TrimSpace(cfg.DeviceID) == "" || len(cfg.DeviceSecret) < 32 {
		return nil, errors.New("remote-access.json 缺少有效 deviceId/deviceSecret")
	}
	return &cfg, nil
}

// Authenticate validates a mobile bearer token and updates lastSeenAt in memory.
// The legacy store is not rewritten on every hello to avoid concurrent writes
// with the still-running desktop process; token hashes are read-only here.
func (c *AccessConfig) Authenticate(token string) (*Device, error) {
	token = strings.TrimSpace(token)
	if len(token) < 32 || len(token) > 256 {
		return nil, errors.New("手机令牌无效")
	}
	hash := hashToken(token)
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.Devices {
		if subtle.ConstantTimeCompare([]byte(c.Devices[i].TokenHash), []byte(hash)) == 1 {
			now := c.now().UnixMilli()
			c.Devices[i].LastSeenAt = now
			d := c.Devices[i]
			return &d, nil
		}
	}
	return nil, errors.New("手机令牌无效或已被吊销，请重新扫码配对")
}

// PairWithCode consumes a one-time code and issues a new mobile token.
func (c *AccessConfig) PairWithCode(code, name string) (string, *Device, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", nil, errors.New("配对码不能为空")
	}
	hash := hashToken(code)
	c.mu.Lock()
	defer c.mu.Unlock()
	rec, ok := c.PairCodes[hash]
	if !ok || rec.ExpiresAt <= c.now().UnixMilli() {
		return "", nil, errors.New("配对码无效、已使用或已过期")
	}
	delete(c.PairCodes, hash)

	token, err := randomToken()
	if err != nil {
		return "", nil, err
	}
	now := c.now().UnixMilli()
	device := Device{
		ID:         newUUID(),
		Name:       strings.TrimSpace(name),
		TokenHash:  hashToken(token),
		CreatedAt:  now,
		LastSeenAt: now,
	}
	if device.Name == "" {
		device.Name = "手机浏览器"
	}
	if len([]rune(device.Name)) > 60 {
		device.Name = string([]rune(device.Name)[:60])
	}
	c.Devices = append(c.Devices, device)
	if len(c.Devices) > 32 {
		c.Devices = c.Devices[len(c.Devices)-32:]
	}
	if err := c.persistLocked(); err != nil {
		return "", nil, err
	}
	d := device
	return token, &d, nil
}

// Persist writes the config atomically with 0600 permissions.
func (c *AccessConfig) Persist() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.persistLocked()
}

func (c *AccessConfig) persistLocked() error {
	if c.path == "" {
		return errors.New("access config path is empty")
	}
	if err := os.MkdirAll(filepath.Dir(c.path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.path + ".tmp-go-" + hex.EncodeToString(make([]byte, 4))
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.path)
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func randomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("dev-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
