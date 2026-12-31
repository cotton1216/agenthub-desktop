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
	"github.com/cotton1216/compere-desktop/hub-go/internal/cloudsync"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexadapter"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/config"
	"github.com/cotton1216/compere-desktop/hub-go/internal/mobilehost"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyiacp"
	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyimcp"
	"github.com/cotton1216/compere-desktop/hub-go/internal/sessioncollect"
)

func main() {
	var (
		homeDir       = flag.String("home", "", "Compere 数据目录（默认 ~/.compere）")
		listen        = flag.String("listen", "", "HTTP API 监听地址（默认 127.0.0.1:43840）")
		dbPath        = flag.String("db", "", "hub-go SQLite 路径")
		lockDir       = flag.String("lock-dir", "", "Codex thread-writer-locks 目录")
		checkLock     = flag.String("check-lock", "", "只探测指定 Codex thread ID 的写锁并输出 JSON")
		ruyiHome      = flag.String("ruyi-home", "", "如意 DSH_HOME（默认 ~/.xianxingtong）")
		ruyiCatalog   = flag.Bool("ruyi-mcp-catalog", false, "只读取如意企业 MCP 目录并输出脱敏 JSON")
		ruyiACPSmoke  = flag.Bool("ruyi-mcp-acp-smoke", false, "启动 dsh ACP 并注入企业 MCP，验证 session/new")
		ruyiACPPrompt = flag.String("ruyi-mcp-acp-prompt", "", "冒烟时在新 ACP 会话发送一条提示，验证模型可调用企业 MCP")
		mobileHost    = flag.Bool("mobile-host", false, "启动手机兼容 RPC 与 server-go relay host tunnel（会顶替同 deviceId 的旧宿主）")
		lanListen     = flag.String("lan-listen", "", "手机局域网 WS 监听地址（如 :43821；默认不启用，避免与旧 Node 端口冲突）")
		lanWebDir     = flag.String("lan-web-dir", "", "局域网 H5 静态目录（默认 <home>/web/mobile-app）")
		legacyDB      = flag.String("legacy-db", "", "旧版 agenthub.sqlite 路径（默认 <home>/agenthub.sqlite）")
		accessPath    = flag.String("access-path", "", "remote-access.json 路径（默认 <home>/remote-access.json）")

		cloudSyncMode     = flag.String("cloud-sync", "auto", "云端会话同步模式：auto|on|off（auto=存在令牌且 enabled 时启动）")
		cloudSyncOnce     = flag.Bool("cloud-sync-once", false, "执行一轮云端会话同步后退出（可与 --cloud-sync-dry-run 组合做只读演练）")
		cloudSyncDryRun   = flag.Bool("cloud-sync-dry-run", false, "只读演练：不 POST push、不写推送状态/拉取游标/镜像表（pull 仅发起 GET）")
		cloudSyncDir      = flag.String("cloud-sync-direction", "both", "同步方向：both|push|pull")
		cloudSyncFullPull = flag.Bool("cloud-sync-full-pull", false, "pull 跳过 changes 游标，直接走全量会话回退")
		cloudSyncMax      = flag.Int("cloud-sync-max-sessions", 60, "单轮最多处理的脏会话/变更会话数")
		sessionSync       = flag.Bool("session-sync", true, "启用 Codex rollout 会话历史采集（手机同步/详情刷新的数据源）")
		codexSessions     = flag.String("codex-sessions-dir", "", "Codex rollout 目录覆盖（默认 CODEX_HOME/sessions 或 ~/.codex/sessions）")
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

	legacyPath := *legacyDB
	if legacyPath == "" {
		legacyPath = filepath.Join(cfg.HomeDir, "agenthub.sqlite")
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

	if *ruyiACPSmoke {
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
		servers, err := broker.ACPServers(context.Background())
		if err != nil {
			log.Fatalf("生成如意 ACP MCP 配置失败: %v", err)
		}
		workdir, err := os.MkdirTemp("", "compere-ruyi-acp-")
		if err != nil {
			log.Fatalf("创建 ACP 冒烟工作目录失败: %v", err)
		}
		defer os.RemoveAll(workdir)

		client, err := ruyiacp.NewClient(context.Background(), ruyiacp.Config{
			RuyiHome: home,
			Workdir:  workdir,
		})
		if err != nil {
			log.Fatalf("启动如意 ACP 失败: %v", err)
		}
		defer client.Close()

		events := make(chan map[string]any, 1024)
		unsubscribe := client.OnNotification(func(notification ruyiacp.Notification) {
			if notification.Method != "session/update" {
				return
			}
			var params struct {
				SessionID string `json:"sessionId"`
				Update    struct {
					SessionUpdate string          `json:"sessionUpdate"`
					Title         string          `json:"title"`
					Status        string          `json:"status"`
					Content       json.RawMessage `json:"content"`
				} `json:"update"`
			}
			if err := json.Unmarshal(notification.Params, &params); err != nil {
				return
			}
			summary := map[string]any{
				"type":   params.Update.SessionUpdate,
				"title":  params.Update.Title,
				"status": params.Update.Status,
			}
			if len(params.Update.Content) > 0 && string(params.Update.Content) != "null" {
				var content struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}
				if err := json.Unmarshal(params.Update.Content, &content); err == nil && content.Text != "" {
					summary["textPrefix"] = safePrefix(content.Text, 500)
				}
			}
			select {
			case events <- summary:
			default:
			}
		})
		defer unsubscribe()

		result, err := client.NewSession(context.Background(), workdir, servers)
		if err != nil {
			log.Fatalf("如意 session/new 注入企业 MCP 失败: %v", err)
		}
		sessionID := ruyiacp.SessionID(result)
		var decoded struct {
			ConfigOptions []json.RawMessage `json:"configOptions"`
		}
		_ = json.Unmarshal(result, &decoded)
		names := make([]string, 0, len(servers))
		for _, server := range servers {
			names = append(names, server.Name)
		}
		out := map[string]any{
			"ok":                true,
			"sessionIdPrefix":   safePrefix(sessionID, 8),
			"mcpServerCount":    len(servers),
			"mcpServerNames":    names,
			"configOptionCount": len(decoded.ConfigOptions),
			"workdir":           workdir,
		}

		if *ruyiACPPrompt != "" {
			promptResult, promptErr := client.Prompt(context.Background(), sessionID, *ruyiACPPrompt)
			if promptErr != nil {
				out["promptError"] = promptErr.Error()
			} else {
				var promptDecoded map[string]any
				_ = json.Unmarshal(promptResult, &promptDecoded)
				out["promptResult"] = promptDecoded
			}
			time.Sleep(2 * time.Second)
			collected := make([]map[string]any, 0, len(events))
			for {
				select {
				case event := <-events:
					collected = append(collected, event)
				default:
					events = nil
				}
				if events == nil {
					break
				}
			}
			out["events"] = collected
			toolCalls := make([]string, 0)
			assistantText := ""
			for _, event := range collected {
				if event["type"] == "tool_call" || event["type"] == "tool_call_update" {
					if title, _ := event["title"].(string); title != "" {
						toolCalls = append(toolCalls, title)
					}
				}
				if event["type"] == "agent_message_chunk" {
					if text, _ := event["textPrefix"].(string); text != "" {
						assistantText += text
					}
				}
			}
			out["toolCalls"] = toolCalls
			out["assistantTextPrefix"] = safePrefix(assistantText, 1200)
		}

		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(out); err != nil {
			log.Fatalf("输出如意 ACP 冒烟结果失败: %v", err)
		}
		if err := client.CloseSession(context.Background(), sessionID); err != nil {
			log.Printf("关闭如意 ACP session 失败（不影响注入验证）: %v", err)
		}
		return
	}

	if *cloudSyncOnce || *cloudSyncDryRun {
		os.Exit(runCloudSyncOnce(cfg.HomeDir, legacyPath, *cloudSyncDir, *cloudSyncMax, *cloudSyncFullPull, *cloudSyncDryRun))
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

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	codexExecFactory := codexExecutorFactory(cfg.CodexBin)
	server := api.New(api.Deps{
		Router:      router,
		Branches:    store,
		Runner:      runRunner,
		NewExecutor: codexExecFactory,
		Token:       cfg.HubToken,
	})

	var mobileHostRunner *mobilehost.Host
	var legacyStore *mobilehost.Store
	if *mobileHost {
		accessFile := *accessPath
		if accessFile == "" {
			accessFile = filepath.Join(cfg.HomeDir, "remote-access.json")
		}
		access, err := mobilehost.LoadAccess(accessFile)
		if err != nil {
			log.Fatalf("加载手机配对配置失败: %v", err)
		}
		legacyStore, err = mobilehost.OpenStore(legacyPath)
		if err != nil {
			log.Fatalf("打开旧版会话库失败: %v", err)
		}
		ruyiHome := *ruyiHome
		if ruyiHome == "" {
			userHome, err := os.UserHomeDir()
			if err != nil {
				log.Fatalf("定位用户目录失败: %v", err)
			}
			ruyiHome = filepath.Join(userHome, ".xianxingtong")
		}
		ruyiService, err := mobilehost.NewRuyiService(ruyiHome, filepath.Join(cfg.HomeDir, "cache", "ruyi-acp"))
		if err != nil {
			log.Fatalf("初始化如意移动执行器失败: %v", err)
		}
		mobileService := mobilehost.NewService(legacyStore, access, ruyiService, runRunner, mobilehost.CodexExecutorFactory(codexExecFactory))
		if *sessionSync {
			collector, collectErr := sessioncollect.NewWithDB(legacyStore.WriteDB(), sessioncollect.Options{
				HomeDir:     cfg.HomeDir,
				CodexHome:   cfg.CodexHome,
				SessionsDir: *codexSessions,
				Logger:      log.Default(),
			})
			if collectErr != nil {
				log.Printf("会话历史采集器初始化失败，手机仍可读库但不能同步: %v", collectErr)
			} else {
				mobileService.Syncer = collector
				go collector.Run(ctx)
				defer collector.Close()
				log.Printf("Codex 会话历史采集器已启动 sessionsDir=%s", collector.SessionsDir())
			}
		}
		mobileHostRunner = mobilehost.NewHost(mobileService, access, access.RelayURL, access.RelayKey)
		go func() {
			log.Printf("compere-hub-go 手机中继宿主启动 relay=%s legacyDb=%s", access.RelayURL, legacyPath)
			if err := mobileHostRunner.Run(ctx); err != nil {
				log.Printf("手机中继宿主退出: %v", err)
			}
		}()
		if *lanListen != "" {
			webDir := *lanWebDir
			if webDir == "" {
				webDir = filepath.Join(cfg.HomeDir, "web", "mobile-app")
			}
			if info, statErr := os.Stat(webDir); statErr != nil || !info.IsDir() {
				log.Printf("局域网 H5 静态目录不可用，仅提供 /ws: %s", webDir)
				webDir = ""
			}
			lanServer := mobilehost.NewLANServer(mobileService, log.Default(), webDir)
			go func() {
				if err := lanServer.Run(ctx, *lanListen); err != nil {
					log.Printf("手机局域网 WS 退出: %v", err)
				}
			}()
		}
		defer legacyStore.Close()
	}

	// 云端会话同步（push/pull）。独立于 --mobile-host：默认 auto，复用
	// <home>/cloud-sync.json 的账号令牌与 deviceId；关闭用 --cloud-sync=off。
	var cloudSyncSvc *cloudsync.Service
	var cloudSyncSrc cloudsync.Source
	if *cloudSyncMode != "off" {
		csCfg, csErr := cloudsync.LoadConfig(cfg.HomeDir)
		if csErr != nil {
			log.Printf("云端会话同步配置加载失败，本轮不启动: %v", csErr)
		} else if !csCfg.Configured() {
			log.Printf("云端会话同步未启动：缺少 token（%s/cloud-sync.json）", cfg.HomeDir)
		} else {
			if *cloudSyncMode == "on" {
				csCfg.Enabled = true
			}
			if *cloudSyncMode == "on" || (*cloudSyncMode == "auto" && csCfg.Enabled) {
				src, srcErr := cloudsync.OpenLegacy(legacyPath)
				if srcErr != nil {
					log.Printf("云端会话同步打开旧库失败，本轮不启动: %v", srcErr)
				} else {
					cloudSyncSrc = src
					cloudSyncSvc = cloudsync.NewService(csCfg, cloudsync.NewHTTPClient(csCfg), src, cfg.HomeDir, log.Default())
					cloudSyncSvc.Start(ctx)
					log.Printf("云端会话同步已启动 mode=%s interval=%ds device=%s server=%s",
						*cloudSyncMode, csCfg.IntervalSec, csCfg.DeviceID, csCfg.ServerURL)
				}
			} else {
				log.Printf("云端会话同步未启动：enabled=false（mode=%s）", *cloudSyncMode)
			}
		}
	}
	if cloudSyncSvc != nil {
		defer cloudSyncSvc.Stop()
	}
	if cloudSyncSrc != nil {
		defer cloudSyncSrc.Close()
	}

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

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

func safePrefix(value string, n int) string {
	runes := []rune(value)
	if len(runes) <= n {
		return value
	}
	return string(runes[:n])
}

// runCloudSyncOnce 执行一轮云端同步并把结果以 JSON 打到 stdout，返回进程退出码。
// dryRun 时旧库以 query_only 打开，且编排层不写任何状态/镜像/游标。
func runCloudSyncOnce(homeDir, legacyPath, direction string, maxSessions int, fullPull, dryRun bool) int {
	csCfg, err := cloudsync.LoadConfig(homeDir)
	if err != nil {
		log.Printf("加载云端同步配置失败: %v", err)
		return 2
	}
	if !csCfg.Configured() {
		log.Printf("云端同步未配置 token：%s/cloud-sync.json", homeDir)
		return 2
	}
	var src cloudsync.Source
	if dryRun {
		src, err = cloudsync.OpenLegacyReadOnly(legacyPath)
	} else {
		src, err = cloudsync.OpenLegacy(legacyPath)
	}
	if err != nil {
		log.Printf("打开旧版会话库失败 %s: %v", legacyPath, err)
		return 2
	}
	defer src.Close()

	svc := cloudsync.NewService(csCfg, cloudsync.NewHTTPClient(csCfg), src, homeDir, log.Default())
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	res, runErr := svc.RunOnce(ctx, cloudsync.RunOptions{
		Direction:   direction,
		MaxSessions: maxSessions,
		FullPull:    fullPull,
		DryRun:      dryRun,
	})
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if encErr := enc.Encode(res); encErr != nil {
		log.Printf("输出同步结果失败: %v", encErr)
	}
	if runErr != nil {
		log.Printf("云端同步存在阶段错误: %v", runErr)
		return 1
	}
	return 0
}
