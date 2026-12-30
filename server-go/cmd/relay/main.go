// Command relay 是 Compere 公网中继/云同步服务端的 Go 重写入口。
//
// 当前为 M1/M2 脚手架：已可打开与 Node 版相同的 SQLite 库、执行幂等迁移、
// 预置管理员并提供 /healthz；/cloud/v1 数据面、SSE、/ws 隧道与内嵌控制台
// 将在后续里程碑接入（见 docs/待办/20261230-服务端Go重写里程碑.md）。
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

	if cfg.AdminUsername != "" && cfg.AdminPassword != "" {
		accID := cfg.AdminAccountID
		if accID == "" {
			accID = cfg.AdminUsername
		}
		if _, err := st.EnsureAdminAccount(accID, cfg.AdminUsername, cfg.AdminPassword, ""); err != nil {
			log.Printf("预置管理员失败（不影响启动）: %v", err)
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":         true,
			"service":    "agenthub-relay-go",
			"stage":      "m1-m2-store",
			"serverTime": time.Now().UnixMilli(),
		})
	})

	addr := net.JoinHostPort(cfg.BindHost, cfg.Port)
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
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
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
