// Package ruyiacp is the Go ACP client for Ruyi's bundled dsh runtime.
//
// It is intentionally thin: process lifecycle, ACP handshake, session/new and
// session/resume. Enterprise MCP declarations are produced by ruyimcp.Broker
// and injected on every session creation/resume because the ACP session is
// closed after each turn to release the desktop write handle.
package ruyiacp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/codexadapter"
	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyimcp"
)

// Notification is an ACP JSON-RPC notification.
type Notification = codexadapter.Notification

const defaultSessionTimeout = 60 * time.Second

// Config controls the local Ruyi/dsh process.
type Config struct {
	NodeBin  string
	Entry    string
	Profile  string
	RuyiHome string
	Workdir  string
	CacheDir string
	ExtraEnv []string
}

// Client owns one dsh ACP stdio process.
type Client struct {
	rpc *codexadapter.Client
	cfg Config
}

// ResolveRuntime fills defaults using the installed Ruyi desktop app.
func ResolveRuntime(cfg Config) (Config, error) {
	if cfg.Profile == "" {
		cfg.Profile = "acp"
	}
	if cfg.RuyiHome == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return cfg, err
		}
		cfg.RuyiHome = filepath.Join(home, ".xianxingtong")
	}
	if cfg.Workdir == "" {
		cfg.Workdir, _ = os.UserHomeDir()
	}
	if cfg.CacheDir == "" {
		home, err := os.UserHomeDir()
		if err == nil {
			cfg.CacheDir = filepath.Join(home, ".compere", "cache", "ruyi-acp")
		}
	}
	if cfg.Entry == "" {
		candidates := []string{
			"/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js",
		}
		if home, err := os.UserHomeDir(); err == nil {
			candidates = append(candidates, filepath.Join(home, "Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"))
		}
		for _, candidate := range candidates {
			if _, err := os.Stat(candidate); err == nil {
				cfg.Entry = candidate
				break
			}
		}
	}
	if cfg.Entry == "" {
		return cfg, errors.New("未找到如意 AI 内置 dsh 入口，请确认桌面端已安装")
	}
	if cfg.NodeBin == "" {
		if found, err := exec.LookPath("node"); err == nil {
			cfg.NodeBin = found
		} else {
			for _, candidate := range []string{
				"/Users/binny/.nvm/versions/node/v22.21.1/bin/node",
				"/opt/homebrew/bin/node",
				"/usr/local/bin/node",
			} {
				if _, err := os.Stat(candidate); err == nil {
					cfg.NodeBin = candidate
					break
				}
			}
		}
	}
	if cfg.NodeBin == "" {
		return cfg, errors.New("未找到 node 可执行文件")
	}
	return cfg, nil
}

// NewClient starts dsh and performs the ACP initialize handshake.
func NewClient(ctx context.Context, cfg Config) (*Client, error) {
	cfg, err := ResolveRuntime(cfg)
	if err != nil {
		return nil, err
	}
	credentials, err := ruyimcp.LoadCredentials(cfg.RuyiHome)
	if err != nil {
		return nil, err
	}
	patchFile, err := PrepareModelPatch(cfg.RuyiHome, cfg.CacheDir)
	if err != nil {
		return nil, err
	}
	args := []string{cfg.Entry, "--profile", cfg.Profile}
	if patchFile != "" {
		args = append(args, "--patch", patchFile)
	}

	env := os.Environ()
	env = append(env,
		"DSH_HOME="+cfg.RuyiHome,
		"ELECTRON_RUN_AS_NODE=1",
	)
	if credentials.AIAPIKey != "" && os.Getenv("AI_SERVER_API_KEY") == "" {
		env = append(env, "AI_SERVER_API_KEY="+credentials.AIAPIKey)
	}
	pathDirs := []string{filepath.Dir(cfg.NodeBin), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"}
	env = append(env, "PATH="+strings.Join(append(pathDirs, os.Getenv("PATH")), string(os.PathListSeparator)))
	env = append(env, cfg.ExtraEnv...)

	rpc, err := codexadapter.NewCommandProcessClient(cfg.NodeBin, args, cfg.Workdir, env)
	if err != nil {
		return nil, err
	}
	if err := rpc.Start(); err != nil {
		_ = rpc.Close()
		return nil, err
	}
	initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := rpc.InitializeACP(initCtx); err != nil {
		tail := rpc.StderrTail()
		_ = rpc.Close()
		if tail != "" {
			return nil, fmt.Errorf("如意 ACP 握手失败: %w; stderr: %s", err, tail)
		}
		return nil, fmt.Errorf("如意 ACP 握手失败: %w", err)
	}
	return &Client{rpc: rpc, cfg: cfg}, nil
}

// NewSession creates an ACP session with the current enterprise MCP declarations.
func (c *Client) NewSession(ctx context.Context, workdir string, servers []ruyimcp.ServerConfig) (json.RawMessage, error) {
	if workdir == "" {
		workdir = c.cfg.Workdir
	}
	return c.callSession(ctx, "session/new", map[string]any{
		"cwd":        workdir,
		"mcpServers": servers,
	})
}

// OnNotification subscribes to ACP session/update and other server notifications.
func (c *Client) OnNotification(fn func(Notification)) func() {
	return c.rpc.OnNotification(fn)
}

// Prompt sends one user turn. The returned result normally contains stopReason.
func (c *Client) Prompt(ctx context.Context, sessionID, text string) (json.RawMessage, error) {
	if sessionID == "" {
		return nil, errors.New("sessionId is required")
	}
	if strings.TrimSpace(text) == "" {
		return nil, errors.New("prompt text is empty")
	}
	callCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	result, err := c.rpc.Call(callCtx, "session/prompt", map[string]any{
		"sessionId": sessionID,
		"prompt": []map[string]string{{
			"type": "text",
			"text": text,
		}},
	}, 5*time.Minute)
	if err != nil {
		return nil, fmt.Errorf("session/prompt: %w", err)
	}
	return result, nil
}

// ResumeSession resumes an existing ACP session and reinjects MCP declarations.
func (c *Client) ResumeSession(ctx context.Context, sessionID, workdir string, servers []ruyimcp.ServerConfig) (json.RawMessage, error) {
	if sessionID == "" {
		return nil, errors.New("sessionId is required")
	}
	if workdir == "" {
		workdir = c.cfg.Workdir
	}
	return c.callSession(ctx, "session/resume", map[string]any{
		"sessionId":  sessionID,
		"cwd":        workdir,
		"mcpServers": servers,
	})
}

func (c *Client) callSession(ctx context.Context, method string, params map[string]any) (json.RawMessage, error) {
	callCtx, cancel := context.WithTimeout(ctx, defaultSessionTimeout)
	defer cancel()
	result, err := c.rpc.Call(callCtx, method, params, defaultSessionTimeout)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", method, err)
	}
	return result, nil
}

// SessionID extracts sessionId from a session/new|resume result.
func SessionID(result json.RawMessage) string {
	var decoded struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(result, &decoded)
	return decoded.SessionID
}

// CloseSession best-effort releases the dsh write handle.
func (c *Client) CloseSession(ctx context.Context, sessionID string) error {
	if sessionID == "" {
		return nil
	}
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	_, err := c.rpc.Call(callCtx, "session/close", map[string]any{"sessionId": sessionID}, 15*time.Second)
	return err
}

// Close terminates the dsh process.
func (c *Client) Close() error {
	if c == nil || c.rpc == nil {
		return nil
	}
	return c.rpc.Close()
}
