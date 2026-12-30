// Command hub 是 Compere 本机 Go Hub 的入口。
//
// 当前阶段提供：
//   - Codex thread writer lock 只读探测；
//   - 写锁等待/显式 fork 路由规划，默认不静默 fork；
//   - Codex 分支执行审计记录查询；
//   - 本机 HTTP API（默认 127.0.0.1:43840）。
//
// 如意企业 MCP Catalog/Broker 已提供只读目录与 ACP mcpServers 投影；兼容 RPC、
// Codex app-server 执行器、事件总线、A2A、remote tunnel 和 ACP 注入仍按
// docs/架构/20261230-Go版A2A通信与AgentBus方案.md 分阶段接入。
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/api"
	"github.com/cotton1216/compere-desktop/hub-go/internal/branchstore"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexadapter"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/config"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyimcp"
)

func main() {
	var (
		homeDir     = flag.String("home", "", "Compere 数据目录（默认 ~/.compere）")
		listen      = flag.String("listen", "", "HTTP API 监听地址（默认 127.0.0.1:43840）")
		dbPath      = flag.String("db", "", "hub-go SQLite 路径")
		lockDir     = flag.String("lock-dir", "", "Codex thread-writer-locks 目录")
		checkLock   = flag.String("check-lock", "", "只探测指定 Codex thread ID 的写锁并输出 JSON")
		ruyiHome    = flag.String("ruyi-home", "", "如意 DSH_HOME（默认 ~/.xianxingtong）")
		ruyiCatalog = flag.Bool("ruyi-mcp-catalog", false, "只读取如意企业 MCP 目录并输出脱敏 JSON")
	)
	flag.Parse()

	cfg := config.FromEnv()
	if *homeDir != "" {
		cfg.HomeDir = *homeDir
		cfg.DBPath = cfg.HomeDir + "/hub-go.sqlite"
	}
	if *listen != "" {
		cfg.ListenAddr = *listen
	}
	if *dbPath != "" {
		cfg.DBPath = *dbPath
	}
	if *lockDir != "" {
		cfg.LockDir = *lockDir
	}

	prober := codexlock.New(cfg.LockDir)
	if *checkLock != "" {
		status, err := prober.Probe(context.Background(), *checkLock)
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if encodeErr := enc.Encode(status); encodeErr != nil {
			log.Fatalf("输出锁状态失败: %v", encodeErr)
		}
		if err != nil {
			os.Exit(2)
		}
		return
	}

	if *ruyiCatalog {
		home := *ruyiHome
		if home == "" {
			userHome, err := os.UserHomeDir()
			if err != nil {
				log.Fatalf("无法定位用户目录: %v", err)
			}
			home = filepath.Join(userHome, ".xianxingtong")
		}
		broker, err := ruyimcp.New(ruyimcp.Config{RuyiHome: home})
		if err != nil {
			log.Fatalf("初始化如意 MCP Broker 失败: %v", err)
		}
		catalog, err := broker.Catalog(context.Background(), false)
		if err != nil {
			log.Fatalf("读取如意企业 MCP 目录失败: %v", err)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(catalog); err != nil {
			log.Fatalf("输出如意 MCP 目录失败: %v", err)
		}
		return
	}

	store, err := branchstore.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("打开 hub-go 分支审计库失败: %v", err)
	}
	defer store.Close()

	router := codexroute.NewRouter(prober)
	router.DefaultWait = cfg.DefaultLockWait
	router.PollInterval = cfg.PollInterval
	runRunner := runner.New(router, store)

	server := api.New(api.Deps{
		Router:      router,
		Branches:    store,
		Runner:      runRunner,
		NewExecutor: codexExecutorFactory(cfg.CodexBin),
		Token:       cfg.HubToken,
	})

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("compere-hub-go 监听 http://%s（db=%s, lockDir=%s）", cfg.ListenAddr, cfg.DBPath, cfg.LockDir)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP 服务退出: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("收到退出信号，开始优雅停机…")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		log.Printf("优雅停机失败: %v", err)
	}
}

func codexExecutorFactory(bin string) api.ExecutorFactory {
	return func(ctx context.Context, workdir string) (runner.CodexExecutor, func(), error) {
		resolved, err := exec.LookPath(bin)
		if err != nil {
			return nil, nil, fmt.Errorf("找不到 Codex CLI %q: %w", bin, err)
		}
		client, err := codexadapter.NewProcessClient(resolved, nil, workdir, os.Environ())
		if err != nil {
			return nil, nil, err
		}
		if err := client.Start(); err != nil {
			_ = client.Close()
			return nil, nil, err
		}
		initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if err := client.Initialize(initCtx); err != nil {
			_ = client.Close()
			return nil, nil, err
		}
		return client, func() { _ = client.Close() }, nil
	}
}
