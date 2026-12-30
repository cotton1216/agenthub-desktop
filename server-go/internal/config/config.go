// Package config 读取 relay 服务端环境变量配置。
// 变量名与 Node 版 relay/server.mjs、src/cloud/cloud-http.mjs 保持一致，
// 便于沿用现有 /etc/agenthub-relay/env 与 systemd unit。
package config

import (
	"os"
	"path/filepath"
	"strings"
)

// Config 是服务端运行配置。
type Config struct {
	// HTTP/WS 监听（生产为 127.0.0.1:43830，由 nginx 反代）。
	Port     string
	BindHost string

	// WS host 隧道共享密钥（AGENTHUB_RELAY_HOST_KEY）。
	RelayHostKey string

	// 云端 SQLite 与 blob 根目录（AGENTHUB_CLOUD_DIR，默认 ~/.agenthub-cloud）。
	CloudDir string

	// 是否启用云端同步数据面（AGENTHUB_CLOUD_SYNC，默认 true）。
	CloudSyncEnabled bool

	// 环境变量预置令牌原始值（Node 版按 JSON 解析：[{token,accountId,label}]
	// 或 {token:accountId}；兼容逗号分隔的裸令牌，见 cmd/relay 播种逻辑）。
	CloudTokensJSON string

	// 环境变量预置管理员（幂等）。
	AdminUsername  string
	AdminPassword  string
	AdminAccountID string

	// 移动 H5 静态目录（RELAY_PUBLIC_DIR，默认使用内嵌资源）。
	PublicDir string
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func getenvBool(key string, def bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if v == "" {
		return def
	}
	return v == "1" || v == "true" || v == "yes" || v == "on"
}

func splitCSV(v string) []string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// DefaultCloudDir 对齐 Node 版默认 ~/.agenthub-cloud。
func DefaultCloudDir() string {
	if v := os.Getenv("AGENTHUB_CLOUD_DIR"); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".agenthub-cloud"
	}
	return filepath.Join(home, ".agenthub-cloud")
}

// FromEnv 从环境变量构造配置。
func FromEnv() Config {
	return Config{
		Port:             getenv("PORT", "43830"),
		BindHost:         getenv("RELAY_BIND_HOST", "127.0.0.1"),
		RelayHostKey:     os.Getenv("AGENTHUB_RELAY_HOST_KEY"),
		CloudDir:         DefaultCloudDir(),
		CloudSyncEnabled: getenvBool("AGENTHUB_CLOUD_SYNC", true),
		CloudTokensJSON:  os.Getenv("AGENTHUB_CLOUD_TOKENS"),
		AdminUsername:    os.Getenv("AGENTHUB_CLOUD_ADMIN_USERNAME"),
		AdminPassword:    os.Getenv("AGENTHUB_CLOUD_ADMIN_PASSWORD"),
		AdminAccountID:   os.Getenv("AGENTHUB_CLOUD_ADMIN_ACCOUNT_ID"),
		PublicDir:        os.Getenv("RELAY_PUBLIC_DIR"),
	}
}
