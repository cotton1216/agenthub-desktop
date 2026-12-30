// Package api 提供 hub-go 的本机 HTTP API。
//
// 当前 M0/M3 前置切片只暴露锁状态、显式路由规划和分支执行审计；兼容 RPC 与
// 完整执行器在后续里程碑接入。服务默认只监听 127.0.0.1。
package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/branchstore"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
)

// ExecutorFactory 为一次执行创建 Codex 适配器；测试可注入假执行器。
type ExecutorFactory func(ctx context.Context, workdir string) (runner.CodexExecutor, func(), error)

// Deps 是 API 依赖。
type Deps struct {
	Router      *codexroute.Router
	Branches    *branchstore.Store
	Runner      *runner.Runner
	NewExecutor ExecutorFactory
	Token       string
	Now         func() time.Time
}

// Server 是 HTTP 处理器集合。
type Server struct {
	router      *codexroute.Router
	branches    *branchstore.Store
	runner      *runner.Runner
	newExecutor ExecutorFactory
	token       string
	now         func() time.Time
}

// New 创建 API Server。
func New(deps Deps) *Server {
	now := deps.Now
	if now == nil {
		now = time.Now
	}
	return &Server{
		router:      deps.Router,
		branches:    deps.Branches,
		runner:      deps.Runner,
		newExecutor: deps.NewExecutor,
		token:       deps.Token,
		now:         now,
	}
}

// Handler 返回带本机 Token 中间件的路由。
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("GET /v1/codex/locks/{threadId}", s.handleLockStatus)
	mux.HandleFunc("POST /v1/codex/turns/plan", s.handlePlan)
	mux.HandleFunc("POST /v1/codex/turns/run", s.handleRunTurn)
	mux.HandleFunc("GET /v1/codex/branch-runs", s.handleListBranchRuns)
	mux.HandleFunc("POST /v1/codex/branch-runs", s.handleCreateBranchRun)
	mux.HandleFunc("POST /v1/codex/branch-runs/{id}/writeback", s.handleRetryWriteback)
	return s.authorize(mux)
}

func (s *Server) authorize(next http.Handler) http.Handler {
	if strings.TrimSpace(s.token) == "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		if got == "" {
			got = strings.TrimSpace(r.Header.Get("X-Hub-Token"))
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			writeError(w, http.StatusUnauthorized, "unauthorized", "本机 Hub Token 无效或缺失")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"service":     "compere-hub-go",
		"stage":       "m0-m3-codex-lock-route",
		"serverTime":  s.now().UnixMilli(),
		"branchStore": s.branches != nil,
	})
}

func (s *Server) handleLockStatus(w http.ResponseWriter, r *http.Request) {
	threadID := r.PathValue("threadId")
	if s.router == nil || s.router.Prober == nil {
		writeError(w, http.StatusServiceUnavailable, "lock_prober_unavailable", "Codex 锁探测器未配置")
		return
	}
	status, err := s.router.Prober.Probe(r.Context(), threadID)
	if err != nil {
		if errors.Is(err, codexlock.ErrInvalidThreadID) {
			writeError(w, http.StatusBadRequest, "invalid_thread_id", "threadId 必须是 Codex UUID")
			return
		}
		writeError(w, http.StatusInternalServerError, "lock_probe_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

type planRequest struct {
	ThreadID       string `json:"threadId"`
	Workdir        string `json:"workdir"`
	Prompt         string `json:"prompt"`
	Policy         string `json:"policy"`
	LockStrategy   string `json:"lockStrategy"`
	WaitTimeoutMS  int64  `json:"waitTimeoutMs"`
	PollIntervalMS int64  `json:"pollIntervalMs"`
	ClientMsgID    string `json:"clientMsgId"`
	RequestID      string `json:"requestId"`
}

func (s *Server) handlePlan(w http.ResponseWriter, r *http.Request) {
	if s.router == nil {
		writeError(w, http.StatusServiceUnavailable, "router_unavailable", "Codex 路由未配置")
		return
	}
	var req planRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	rawPolicy := firstNonEmpty(req.Policy, req.LockStrategy)
	policy, err := codexroute.ParsePolicy(rawPolicy)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_policy", err.Error())
		return
	}
	decision, err := s.router.Plan(r.Context(), codexroute.Request{
		ThreadID:     req.ThreadID,
		Workdir:      req.Workdir,
		Prompt:       req.Prompt,
		Policy:       policy,
		WaitTimeout:  req.WaitTimeoutMS,
		PollInterval: req.PollIntervalMS,
		ClientMsgID:  req.ClientMsgID,
		RequestID:    req.RequestID,
	})
	if err != nil {
		var busy *codexlock.BusyError
		if errors.As(err, &busy) {
			writeJSON(w, http.StatusConflict, map[string]any{
				"decision": decision,
				"error": map[string]any{
					"code":               "codex-lock-busy",
					"message":            busy.Error(),
					"threadId":           busy.ThreadID,
					"holderPid":          busy.HolderPID,
					"waitMs":             busy.Wait.Milliseconds(),
					"recommendedActions": []string{"wait-more", "cancel-wait", "fork-persistent", "fork-ephemeral", "reassign"},
					"silentForkDisabled": true,
				},
			})
			return
		}
		if errors.Is(err, codexlock.ErrInvalidThreadID) {
			writeError(w, http.StatusBadRequest, "invalid_thread_id", "threadId 必须是 Codex UUID")
			return
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			writeError(w, http.StatusRequestTimeout, "plan_canceled", err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "plan_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, decision)
}

type runRequest struct {
	planRequest
	ParentSessionID string `json:"parentSessionId"`
	Title           string `json:"title"`
	Model           string `json:"model"`
	Effort          string `json:"effort"`
	TimeoutMS       int64  `json:"timeoutMs"`
	Writeback       *bool  `json:"writeback"`
}

func (s *Server) handleRunTurn(w http.ResponseWriter, r *http.Request) {
	if s.runner == nil || s.newExecutor == nil {
		writeError(w, http.StatusNotImplemented, "run_unavailable", "Codex 执行器未装配；当前版本仅提供锁规划与分支审计")
		return
	}
	var req runRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if strings.TrimSpace(req.Workdir) == "" {
		writeError(w, http.StatusBadRequest, "missing_workdir", "执行 Codex turn 必须提供绝对工作目录 workdir")
		return
	}
	policy, err := codexroute.ParsePolicy(firstNonEmpty(req.Policy, req.LockStrategy))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_policy", err.Error())
		return
	}
	exec, cleanup, err := s.newExecutor(r.Context(), req.Workdir)
	if err != nil {
		writeError(w, http.StatusBadGateway, "codex_executor_start_failed", err.Error())
		return
	}
	if cleanup != nil {
		defer cleanup()
	}

	timeout := time.Duration(req.TimeoutMS) * time.Millisecond
	if timeout <= 0 {
		timeout = 10 * time.Minute
	}
	result, err := s.runner.Run(r.Context(), runner.Request{
		Request: codexroute.Request{
			ThreadID:     req.ThreadID,
			Workdir:      req.Workdir,
			Prompt:       req.Prompt,
			Policy:       policy,
			WaitTimeout:  req.WaitTimeoutMS,
			PollInterval: req.PollIntervalMS,
			ClientMsgID:  req.ClientMsgID,
			RequestID:    req.RequestID,
		},
		ParentSessionID: req.ParentSessionID,
		Title:           req.Title,
		Model:           req.Model,
		Effort:          req.Effort,
		Timeout:         timeout,
		Writeback:       req.Writeback,
	}, exec)
	if err != nil {
		var busy *codexlock.BusyError
		if errors.As(err, &busy) {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": map[string]any{
					"code":               "codex-lock-busy",
					"message":            busy.Error(),
					"threadId":           busy.ThreadID,
					"holderPid":          busy.HolderPID,
					"waitMs":             busy.Wait.Milliseconds(),
					"recommendedActions": []string{"wait-more", "cancel-wait", "fork-persistent", "fork-ephemeral", "reassign"},
					"silentForkDisabled": true,
				},
			})
			return
		}
		if errors.Is(err, codexlock.ErrInvalidThreadID) {
			writeError(w, http.StatusBadRequest, "invalid_thread_id", "threadId 必须是 Codex UUID")
			return
		}
		if errors.Is(err, context.Canceled) {
			writeError(w, 499, "run_canceled", "执行已取消")
			return
		}
		if errors.Is(err, context.DeadlineExceeded) {
			writeError(w, http.StatusGatewayTimeout, "run_timeout", err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, "codex_run_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleListBranchRuns(w http.ResponseWriter, r *http.Request) {
	if s.branches == nil {
		writeError(w, http.StatusServiceUnavailable, "branch_store_unavailable", "分支记录存储未配置")
		return
	}
	q := r.URL.Query()
	parentThreadID := strings.TrimSpace(q.Get("parentThreadId"))
	parentSessionID := strings.TrimSpace(q.Get("parentSessionId"))
	if parentThreadID == "" && parentSessionID == "" {
		writeError(w, http.StatusBadRequest, "missing_parent", "必须提供 parentThreadId 或 parentSessionId")
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	runs, err := s.branches.ListByParent(r.Context(), parentThreadID, parentSessionID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "list_branch_runs_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": runs, "count": len(runs)})
}

type createBranchRunRequest struct {
	ParentSessionID string `json:"parentSessionId"`
	ParentThreadID  string `json:"parentThreadId"`
	ForkThreadID    string `json:"forkThreadId"`
	Workdir         string `json:"workdir"`
	Mode            string `json:"mode"`
	Reason          string `json:"reason"`
	Policy          string `json:"policy"`
	Status          string `json:"status"`
	RequestID       string `json:"requestId"`
	ClientMsgID     string `json:"clientMsgId"`
	PromptExcerpt   string `json:"promptExcerpt"`
	ResultExcerpt   string `json:"resultExcerpt"`
	ErrorCode       string `json:"errorCode"`
	ErrorMessage    string `json:"errorMessage"`
	HolderPID       int    `json:"holderPid"`
	WaitedMS        int64  `json:"waitedMs"`
	MetaJSON        string `json:"metaJson"`
}

func (s *Server) handleCreateBranchRun(w http.ResponseWriter, r *http.Request) {
	if s.branches == nil {
		writeError(w, http.StatusServiceUnavailable, "branch_store_unavailable", "分支记录存储未配置")
		return
	}
	var req createBranchRunRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if !codexlock.ValidThreadID(req.ParentThreadID) {
		writeError(w, http.StatusBadRequest, "invalid_thread_id", "parentThreadId 必须是 Codex UUID")
		return
	}
	mode := req.Mode
	if mode != branchstore.ModePersistent && mode != branchstore.ModeEphemeral {
		writeError(w, http.StatusBadRequest, "invalid_mode", "mode 必须是 persistent 或 ephemeral")
		return
	}
	run, err := s.branches.Create(r.Context(), branchstore.BranchRun{
		ParentSessionID: req.ParentSessionID,
		ParentThreadID:  req.ParentThreadID,
		ForkThreadID:    req.ForkThreadID,
		Workdir:         req.Workdir,
		Mode:            mode,
		Reason:          req.Reason,
		Policy:          req.Policy,
		Status:          req.Status,
		RequestID:       req.RequestID,
		ClientMsgID:     req.ClientMsgID,
		PromptExcerpt:   req.PromptExcerpt,
		ResultExcerpt:   req.ResultExcerpt,
		ErrorCode:       req.ErrorCode,
		ErrorMessage:    req.ErrorMessage,
		HolderPID:       req.HolderPID,
		WaitedMS:        req.WaitedMS,
		MetaJSON:        req.MetaJSON,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "create_branch_run_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, run)
}

func (s *Server) handleRetryWriteback(w http.ResponseWriter, r *http.Request) {
	if s.runner == nil || s.newExecutor == nil {
		writeError(w, http.StatusNotImplemented, "writeback_unavailable", "Codex 执行器未装配；当前版本仅提供分支审计")
		return
	}
	if s.branches == nil {
		writeError(w, http.StatusServiceUnavailable, "branch_store_unavailable", "分支记录存储未配置")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	run, err := s.branches.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "get_branch_run_failed", err.Error())
		return
	}
	if run == nil {
		writeError(w, http.StatusNotFound, "branch_run_not_found", "分支执行记录不存在")
		return
	}
	exec, cleanup, err := s.newExecutor(r.Context(), run.Workdir)
	if err != nil {
		writeError(w, http.StatusBadGateway, "codex_executor_start_failed", err.Error())
		return
	}
	if cleanup != nil {
		defer cleanup()
	}
	updated, err := s.runner.RetryWriteback(r.Context(), id, exec)
	if err != nil {
		writeError(w, http.StatusBadGateway, "writeback_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := dec.Decode(dst); err != nil {
		return err
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]any{"code": code, "message": message}})
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
