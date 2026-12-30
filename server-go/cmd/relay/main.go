// Command relay 是 Compere 公网中继/云同步服务端的 Go 重写入口。
//
// 已接入：配置、SQLite 存储、账号/令牌、/cloud/v1 数据面、SSE 事件与内嵌控制台占位。
// 待接入：/ws/host、/ws/mobile 隧道（M5）、Markdown 渲染与控制台静态资源导出（M4）。
// 见 docs/待办/20261230-服务端Go重写里程碑.md。
package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/cotton1216/compere-desktop/server-go/internal/cloudhttp"
	"github.com/cotton1216/compere-desktop/server-go/internal/config"
	"github.com/cotton1216/compere-desktop/server-go/internal/store"
)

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
		}
	}

	cloudHandler := cloudhttp.New(cloudhttp.Options{
		Store: st,
		Log:   log.Printf,
	})

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":         true,
			"service":    "agenthub-relay-go",
			"stage":      "m3-cloud-http",
			"serverTime": time.Now().UnixMilli(),
		})
	})
	// /cloud 精确路径与 /cloud/ 子树都交给同一处理器（内部含 /cloud/v1 与静态资源）。
	mux.Handle("/cloud", cloudHandler)
	mux.Handle("/cloud/", cloudHandler)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			writeJSONFallback(w, http.StatusNotFound, "not found")
			return
		}
		writeJSONFallback(w, http.StatusOK, map[string]any{
			"ok":      true,
			"service": "agenthub-relay-go",
			"cloud":   "/cloud/",
			"ws":      "/ws/host, /ws/mobile (M5)",
		})
	})

	addr := net.JoinHostPort(cfg.BindHost, cfg.Port)
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		// 不设 ReadTimeout/WriteTimeout：SSE 长连接与大 blob 上传需要长连接。
	}

	go func() {
		log.Printf("agenthub-relay-go 监听 http://%s （cloudDir=%s, cloudSync=%v）", addr, cfg.CloudDir, cfg.CloudSyncEnabled)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP 服务退出: %v", err)
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()
	log.Printf("收到退出信号，开始优雅停机…")

	// 先关闭全部 SSE 长连接，避免 server.Shutdown 被长连接挂住。
	cloudHandler.Hub().CloseAll()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func writeJSONFallback(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
