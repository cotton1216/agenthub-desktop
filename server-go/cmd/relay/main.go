// Command relay 是 Compere 公网中继/云同步服务端的 Go 重写入口。
//
// 已接入：配置、SQLite 存储、账号/令牌、/cloud/v1 数据面、SSE、
// 安全 Markdown 渲染、/cloud 控制台与移动 H5 静态资源、
// /ws/host 与 /ws/mobile 透明隧道、健康检查、定时清理与优雅停机。
// 剩余：M6 生产副本联调与蓝绿切换（需明确批准）。
// 见 docs/待办/20261230-服务端Go重写里程碑.md 与
// docs/备忘录/20261230-服务端Go部署切换与回滚Runbook.md。
package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/cotton1216/compere-desktop/server-go/internal/cloudhttp"
	"github.com/cotton1216/compere-desktop/server-go/internal/config"
	"github.com/cotton1216/compere-desktop/server-go/internal/store"
	"github.com/cotton1216/compere-desktop/server-go/internal/webassets"
	"github.com/cotton1216/compere-desktop/server-go/internal/wsrelay"
)

const defaultChangeRetentionMs = int64(14 * 24 * time.Hour / time.Millisecond)

func main() {
	cfg := config.FromEnv()

	st, err := store.Open(store.Config{
		FilePath: filepath.Join(cfg.CloudDir, "cloud-sync.sqlite"),
		BlobDir:  filepath.Join(cfg.CloudDir, "blobs"),
	})
	if err != nil {
		log.Fatalf("打开云端存储失败: %v", err)
	}
	defer st.Close()

	adminAccountID := cfg.AdminAccountID
	if adminAccountID == "" {
		adminAccountID = cfg.AdminUsername
	}
	if cfg.AdminUsername != "" && cfg.AdminPassword != "" {
		if _, err := st.EnsureAdminAccount(adminAccountID, cfg.AdminUsername, cfg.AdminPassword, ""); err != nil {
			log.Printf("预置管理员失败（不影响启动）: %v", err)
		} else {
			log.Printf("云端管理员账号已就绪：%s", cfg.AdminUsername)
		}
	}
	seedEnvTokens(st, cfg.CloudTokensJSON, adminAccountID, log.Printf)

	// 启动时先清理一次过期变更流水与发信任务（对齐 Node createRelayServer）。
	_ = st.PruneChanges(defaultChangeRetentionMs)
	_ = st.PruneSendTasks()

	cloudHandler := cloudhttp.New(cloudhttp.Options{
		Store: st,
		Log:   log.Printf,
	})
	wsHub := wsrelay.NewHub(cfg.RelayHostKey, 180*time.Second, 8*1024*1024, log.Printf)
	wsHub.SetMobileCloudStore(st)
	publicDir := resolvePublicDir(cfg.PublicDir)
	mobileHandler := webassets.NewMobile(publicDir)
	if publicDir != "" {
		log.Printf("移动 H5 静态目录（磁盘热读）：%s", publicDir)
	} else {
		log.Printf("移动 H5 使用内嵌副本（未找到 public/ 目录）")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	wsHub.StartSweeper(ctx)
	startPruneTicker(ctx, st)

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		hosts, clients := wsHub.Stats()
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":            true,
			"service":       "agenthub-relay",
			"stage":         "m4-complete",
			"onlineHosts":   hosts,
			"activeClients": clients,
			"cloudSync":     true,
			"serverTime":    time.Now().UnixMilli(),
		})
	})
	// /cloud 精确路径与 /cloud/ 子树都交给同一处理器（内部含 /cloud/v1 与控制台静态资源）。
	mux.Handle("/cloud", cloudHandler)
	mux.Handle("/cloud/", cloudHandler)
	// WS 隧道：/ws/host、/ws/mobile（Hub 内部按路径分发）。
	mux.Handle("/ws/", wsHub)
	// 其余路径（含 / 与 /index.html、/app.js 等）交给移动 H5 静态处理器，未知路径 404。
	mux.Handle("/", mobileHandler)

	addr := net.JoinHostPort(cfg.BindHost, cfg.Port)
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		// 不设 ReadTimeout/WriteTimeout：SSE 长连接、WS 与大 blob 上传需要长连接。
	}

	go func() {
		log.Printf("agenthub-relay-go 监听 http://%s （cloudDir=%s, cloudSync=%v）", addr, cfg.CloudDir, cfg.CloudSyncEnabled)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP 服务退出: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("收到退出信号，开始优雅停机…")

	// 先关闭 SSE 与 WS 长连接，避免 server.Shutdown 被挂住。
	cloudHandler.Hub().CloseAll()
	wsHub.CloseAll()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func startPruneTicker(ctx context.Context, st *store.Store) {
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = st.PruneChanges(defaultChangeRetentionMs)
				_ = st.PruneSendTasks()
			}
		}
	}()
}

// seedEnvTokens 对齐 Node AGENTHUB_CLOUD_TOKENS：支持 JSON 数组/对象，并兼容逗号分隔裸令牌。
func seedEnvTokens(st *store.Store, raw, defaultAccount string, logf func(string, ...any)) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}
	type tokenItem struct {
		Token     string `json:"token"`
		AccountID string `json:"accountId"`
		Label     string `json:"label"`
	}
	switch {
	case strings.HasPrefix(raw, "["):
		var items []tokenItem
		if err := json.Unmarshal([]byte(raw), &items); err != nil {
			logf("AGENTHUB_CLOUD_TOKENS 数组解析失败（忽略预置）: %v", err)
			return
		}
		for _, it := range items {
			acct := firstNonEmpty(it.AccountID, defaultAccount)
			if strings.TrimSpace(it.Token) == "" || acct == "" {
				continue
			}
			if _, err := st.IssueToken(acct, it.Label, it.Token); err != nil {
				logf("预置令牌失败: %v", err)
			}
		}
	case strings.HasPrefix(raw, "{"):
		var obj map[string]string
		if err := json.Unmarshal([]byte(raw), &obj); err != nil {
			logf("AGENTHUB_CLOUD_TOKENS 对象解析失败（忽略预置）: %v", err)
			return
		}
		for token, acct := range obj {
			if _, err := st.IssueToken(acct, "", token); err != nil {
				logf("预置令牌失败: %v", err)
			}
		}
	default:
		for _, part := range strings.Split(raw, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			token, acct := part, defaultAccount
			if i := strings.IndexByte(part, ':'); i >= 0 {
				token = strings.TrimSpace(part[:i])
				acct = strings.TrimSpace(part[i+1:])
			}
			if token == "" || acct == "" {
				continue
			}
			if _, err := st.IssueToken(acct, "", token); err != nil {
				logf("预置令牌失败: %v", err)
			}
		}
	}
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// resolvePublicDir 对齐 Node relay/server.mjs 的 publicDir 解析顺序：
// RELAY_PUBLIC_DIR 显式优先；否则采用可执行文件同级 public/（含 index.html）；
// 都没有时返回空串，由 webassets 使用 go:embed 内嵌副本。
func resolvePublicDir(envDir string) string {
	if strings.TrimSpace(envDir) != "" {
		return envDir
	}
	if exe, err := os.Executable(); err == nil {
		candidate := filepath.Join(filepath.Dir(exe), "public")
		if webassets.HasIndex(candidate) {
			return candidate
		}
	}
	return ""
}
