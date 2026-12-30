// Package config 负责 Go 本地 Hub 的路径、端口和默认策略配置。
package config

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Config 是 hub-go 进程的本机运行配置。
type Config struct {
	// HomeDir 是 Compere 本机数据目录，默认 ~/.compere。
	HomeDir string
	// CodexHome 是 Codex CLI 状态目录，默认 ~/.codex；可用 CODEX_HOME 覆盖。
	CodexHome string
	// LockDir 是 Codex thread writer lock 目录。
	LockDir string
	// DBPath 是 hub-go 自己的 SQLite 数据库。
	DBPath string
	// ListenAddr 仅监听本机回环；手机访问必须经 LAN 配对或 server-go 隧道。
	ListenAddr string
	// A2AAddr 是后续 A2A Server 端口，M2 才启用。
	A2AAddr string
	// HubToken 为空时不启用本机 API Token；设置后请求必须携带 Bearer/X-Hub-Token。
	HubToken string
	// CodexBin 是 Hub 自己 spawn 的 Codex app-server 可执行文件；默认从 PATH 查找 codex。
	CodexBin string
	// DefaultLockWait 是 queue 策略等待外部写锁的默认预算。
	DefaultLockWait time.Duration
	// PollInterval 是写锁探测间隔。
	PollInterval time.Duration
}

// FromEnv 读取环境变量并填充本机默认值。
func FromEnv() Config {
	home := firstNonEmpty(os.Getenv("COMPERE_HOME"), os.Getenv("AGENTHUB_HOME"))
	if home == "" {
		if userHome, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(userHome, ".compere")
		} else {
			home = ".compere"
		}
	}

	codexHome := firstNonEmpty(os.Getenv("CODEX_HOME"))
	if codexHome == "" {
		if userHome, err := os.UserHomeDir(); err == nil {
			codexHome = filepath.Join(userHome, ".codex")
		} else {
			codexHome = ".codex"
		}
	}

	cfg := Config{
		HomeDir:         home,
		CodexHome:       codexHome,
		LockDir:         filepath.Join(codexHome, "thread-writer-locks"),
		DBPath:          filepath.Join(home, "hub-go.sqlite"),
		ListenAddr:      firstNonEmpty(os.Getenv("COMPERE_HUB_LISTEN"), "127.0.0.1:43840"),
		A2AAddr:         firstNonEmpty(os.Getenv("COMPERE_HUB_A2A_LISTEN"), "127.0.0.1:43841"),
		HubToken:        strings.TrimSpace(os.Getenv("COMPERE_HUB_TOKEN")),
		CodexBin:        firstNonEmpty(os.Getenv("COMPERE_CODEX_BIN"), os.Getenv("CODEX_BIN"), "codex"),
		DefaultLockWait: durationEnv("COMPERE_HUB_LOCK_WAIT", 60*time.Second),
		PollInterval:    durationEnv("COMPERE_HUB_LOCK_POLL", time.Second),
	}
	if v := strings.TrimSpace(os.Getenv("COMPERE_HUB_DB")); v != "" {
		cfg.DBPath = v
	}
	if v := strings.TrimSpace(os.Getenv("COMPERE_HUB_LOCK_DIR")); v != "" {
		cfg.LockDir = v
	}
	return cfg
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func durationEnv(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return fallback
	}
	return d
}
