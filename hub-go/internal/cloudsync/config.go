// Package cloudsync 是 Go 本地 Hub 的云端会话同步客户端。
//
// 它对齐旧 Node 桌面 src/cloud 的 push/pull 数据面协议（/cloud/v1/*）：
//   - push：扫描本机 legacy agenthub.sqlite 的 mw_agent_session/mw_agent_message，
//     按会话指纹做增量/全量推送，游标保存在 mw_setting；
//   - pull：按 /cloud/v1/changes 游标拉取其他设备变更，写入本机 mw_cloud_* 镜像表。
//
// 配置文件复用 <home>/cloud-sync.json（与 Node 桌面同一份账号令牌/设备身份），
// 因此 Go Host 接管后无需重新登录。本包只做 HTTP 与 SQLite 读写，不依赖 mobilehost，
// 便于用 httptest + 临时 SQLite 做隔离测试。
package cloudsync

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// ConfigFileName 是云端同步配置文件名（与 Node 端一致）。
const ConfigFileName = "cloud-sync.json"

// DefaultServerURL 是生产中继地址（Node 端 DEFAULT_RELAY）。
const DefaultServerURL = "https://ah-relay.kfxh.work"

// Config 对应 cloud-sync.json 的已知字段；未知字段在 Save 时原样保留。
type Config struct {
	ServerURL      string          `json:"serverUrl"`
	Token          string          `json:"token"`
	AccountID      string          `json:"accountId"`
	DeviceID       string          `json:"deviceId"`
	DeviceName     string          `json:"deviceName"`
	Platform       string          `json:"platform"`
	Enabled        bool            `json:"enabled"`
	AutoPush       bool            `json:"autoPush"`
	AutoPull       bool            `json:"autoPull"`
	RedactSecrets  bool            `json:"redactSecrets"`
	RawSyncEnabled bool            `json:"rawSyncEnabled"`
	IntervalSec    int             `json:"intervalSec"`
	WebSendPollMs  int             `json:"webSendPollMs"`
	LastPushAt     int64           `json:"lastPushAt"`
	LastPullAt     int64           `json:"lastPullAt"`
	LastError      string          `json:"lastError"`
	LastResult     json.RawMessage `json:"lastResult,omitempty"`
}

// DefaultConfig 返回与 Node defaults() 一致的默认值。
func DefaultConfig() *Config {
	return &Config{
		ServerURL:     DefaultServerURL,
		DeviceID:      defaultDeviceID(),
		DeviceName:    defaultDeviceName(),
		Platform:      runtime.GOOS,
		Enabled:       true,
		AutoPush:      true,
		AutoPull:      true,
		RedactSecrets: true,
		IntervalSec:   60,
		WebSendPollMs: 4000,
	}
}

func defaultDeviceID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "dev-" + hex.EncodeToString([]byte("0000000000000000"))
	}
	return "dev-" + hex.EncodeToString(b)
}

// detectLANIP 取第一个非环回 IPv4（对齐 Node detectLanIp）。
func detectLANIP() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return ""
	}
	for _, addr := range addrs {
		if ipnet, ok := addr.(*net.IPNet); ok && !ipnet.IP.IsLoopback() {
			if v4 := ipnet.IP.To4(); v4 != nil {
				return v4.String()
			}
		}
	}
	return ""
}

func defaultDeviceName() string {
	osName := map[string]string{"darwin": "Mac", "windows": "Windows", "linux": "Linux"}[runtime.GOOS]
	if osName == "" {
		osName = runtime.GOOS
	}
	lan := detectLANIP()
	suffix := "local"
	if lan != "" {
		parts := strings.Split(lan, ".")
		if len(parts) >= 2 {
			suffix = strings.Join(parts[len(parts)-2:], ".")
		}
	}
	return osName + "-" + suffix
}

// LoadConfig 读取 <home>/cloud-sync.json，缺失字段用默认值补齐，并应用环境变量覆盖。
// 与 Node 一致：AGENTHUB_CLOUD_SERVER_URL / AGENTHUB_CLOUD_TOKEN 优先（兼容 COMPERE_ 前缀）。
func LoadConfig(homeDir string) (*Config, error) {
	cfg := DefaultConfig()
	path := filepath.Join(homeDir, ConfigFileName)
	if raw, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(raw, cfg); err != nil {
			// 配置损坏不应阻止 Hub 启动：回退默认值并由调用方记录。
			return nil, errors.New("解析 " + ConfigFileName + " 失败: " + err.Error())
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	if v := firstEnv("AGENTHUB_CLOUD_SERVER_URL", "COMPERE_CLOUD_SERVER_URL"); v != "" {
		cfg.ServerURL = v
	}
	if v := firstEnv("AGENTHUB_CLOUD_TOKEN", "COMPERE_CLOUD_TOKEN"); v != "" {
		cfg.Token = v
		cfg.Enabled = true
	}
	if v := firstEnv("AGENTHUB_CLOUD_DEVICE_ID", "COMPERE_CLOUD_DEVICE_ID"); v != "" {
		cfg.DeviceID = v
	}
	if v := firstEnv("AGENTHUB_CLOUD_DEVICE_NAME", "COMPERE_CLOUD_DEVICE_NAME"); v != "" {
		cfg.DeviceName = v
	}
	if v := firstEnv("AGENTHUB_CLOUD_ACCOUNT_ID", "COMPERE_CLOUD_ACCOUNT_ID"); v != "" {
		cfg.AccountID = v
	}
	if v := firstEnv("AGENTHUB_CLOUD_INTERVAL_SEC", "COMPERE_CLOUD_INTERVAL_SEC"); v != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n > 0 {
			cfg.IntervalSec = n
		}
	}
	if v := firstEnv("AGENTHUB_CLOUD_ENABLED", "COMPERE_CLOUD_ENABLED"); v != "" {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "0", "false", "off", "no":
			cfg.Enabled = false
		case "1", "true", "on", "yes":
			cfg.Enabled = true
		}
	}
	cfg.Normalize()
	return cfg, nil
}

// Normalize 规整 URL/间隔等字段。
func (c *Config) Normalize() {
	c.ServerURL = strings.TrimRight(strings.TrimSpace(c.ServerURL), "/")
	if c.ServerURL == "" {
		c.ServerURL = DefaultServerURL
	}
	if c.IntervalSec <= 0 {
		c.IntervalSec = 60
	}
	if c.IntervalSec < 15 {
		c.IntervalSec = 15
	}
	if c.IntervalSec > 600 {
		c.IntervalSec = 600
	}
	if c.DeviceID == "" {
		c.DeviceID = defaultDeviceID()
	}
	if c.DeviceName == "" {
		c.DeviceName = defaultDeviceName()
	}
	if c.Platform == "" {
		c.Platform = runtime.GOOS
	}
}

// Save 原子写入配置（0600），并保留 JSON 中不属于当前结构体的未知字段。
func (c *Config) Save(homeDir string) error {
	c.Normalize()
	path := filepath.Join(homeDir, ConfigFileName)

	merged := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &merged)
	}
	known, err := json.Marshal(c)
	if err != nil {
		return err
	}
	var knownMap map[string]json.RawMessage
	if err := json.Unmarshal(known, &knownMap); err != nil {
		return err
	}
	for k, v := range knownMap {
		merged[k] = v
	}
	out, err := json.MarshalIndent(merged, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(homeDir, 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	return os.Chmod(path, 0o600)
}

// Configured 表示是否具备发起同步的最低条件。
func (c *Config) Configured() bool {
	return strings.TrimSpace(c.ServerURL) != "" && strings.TrimSpace(c.Token) != ""
}

// TokenHint 返回可展示的令牌掩码（前 10 + 末 4）。
func (c *Config) TokenHint() string {
	t := c.Token
	if len(t) <= 14 {
		if t == "" {
			return ""
		}
		return "••••"
	}
	return t[:10] + "••••" + t[len(t)-4:]
}

// PublicMap 返回可安全输出到日志/状态接口的配置（不含完整令牌）。
func (c *Config) PublicMap() map[string]any {
	return map[string]any{
		"serverUrl":     c.ServerURL,
		"configured":    c.Configured(),
		"tokenHint":     c.TokenHint(),
		"accountId":     c.AccountID,
		"deviceId":      c.DeviceID,
		"deviceName":    c.DeviceName,
		"platform":      c.Platform,
		"enabled":       c.Enabled,
		"autoPush":      c.AutoPush,
		"autoPull":      c.AutoPull,
		"redactSecrets": c.RedactSecrets,
		"intervalSec":   c.IntervalSec,
		"lastPushAt":    c.LastPushAt,
		"lastPullAt":    c.LastPullAt,
		"lastError":     c.LastError,
	}
}

func firstEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}
