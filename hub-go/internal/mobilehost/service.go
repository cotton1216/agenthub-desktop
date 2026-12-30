package mobilehost

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
)

// CodexRunner is the subset of runner.Runner used by mobile RPC.
type CodexRunner interface {
	Run(ctx context.Context, req runner.Request, exec runner.CodexExecutor) (*runner.Result, error)
}

// CodexExecutorFactory creates an initialized Codex app-server client.
type CodexExecutorFactory func(ctx context.Context, workdir string) (runner.CodexExecutor, func(), error)

// RuyiRunner is the mobile-facing Ruyi execution capability.
type RuyiRunner interface {
	Run(ctx context.Context, sessionID, externalID, workdir, text string, create bool) (*TurnResult, error)
	CreateSession(ctx context.Context, workdir string) (string, error)
	Cancel(sessionID string) bool
}

// Service contains all mobile RPC methods. It is transport-independent so
// both LAN WebSocket and relay tunnel sessions can share the same handler.
type Service struct {
	Store        *Store
	Access       *AccessConfig
	Ruyi         RuyiRunner
	Codex        CodexRunner
	NewCodexExec CodexExecutorFactory
	Now          func() time.Time
}

// NewService builds the mobile RPC service.
func NewService(store *Store, access *AccessConfig, ruyi RuyiRunner, codex CodexRunner, codexExec CodexExecutorFactory) *Service {
	return &Service{
		Store:        store,
		Access:       access,
		Ruyi:         ruyi,
		Codex:        codex,
		NewCodexExec: codexExec,
		Now:          time.Now,
	}
}

// Call dispatches a legacy mobile RPC method.
func (s *Service) Call(ctx context.Context, method string, params map[string]any) (any, error) {
	if params == nil {
		params = map[string]any{}
	}
	switch method {
	case "mwAgentSessions":
		return s.listSessions(ctx, params)
	case "mwAgentSession":
		return s.sessionDetail(ctx, params)
	case "mwAgentSessionOpen", "mwAgentSessionContinue":
		return s.sessionDetail(ctx, params)
	case "mwAgentSessionSend":
		return s.sendMessage(ctx, params)
	case "mwAgentSessionCreate":
		return s.createSession(ctx, params)
	case "mwAgentSessionMarkRead":
		return s.markRead(ctx, params)
	case "mwAgentSessionPin":
		return s.setPinned(ctx, params)
	case "mwAgentSessionRename":
		return s.rename(ctx, params)
	case "mwAgentSessionModels":
		return s.models(ctx, params)
	case "mwAgentSessionSetModel":
		return s.setModel(ctx, params)
	case "mwAgentSessionInterrupt":
		return s.interrupt(ctx, params)
	case "mwAgentSessionsSync":
		return map[string]any{"ok": true, "synced": true, "syncedAt": s.nowMS()}, nil
	case "mwAgentSessionsToggle":
		return s.toggleSessions(ctx, params)
	case "mwAgentSendQueue":
		return map[string]any{"items": []any{}, "queue": []any{}, "count": 0}, nil
	case "mwAgentHandoffTargets":
		return map[string]any{"newOptions": []any{}, "sessions": []any{}, "a2aAgents": []any{}}, nil
	case "mwAgentHandoffStart", "mwAgentHandoffs":
		return map[string]any{"ok": false, "code": "handoff_not_ready", "error": "Go Hub 已接管会话读取；交接执行器将在 M2 接入"}, nil
	case "mwNotices":
		return map[string]any{"rows": []any{}, "unread": 0}, nil
	case "mwNoticeSummary":
		return map[string]any{"unread": 0, "rows": []any{}}, nil
	case "mwNoticeRead":
		return map[string]any{"ok": true}, nil
	case "mwWorktreeBoard":
		return s.worktreeBoard(ctx, params)
	case "mwWorktreeBoardProgress":
		return s.worktreeBoard(ctx, params)
	default:
		return nil, &RPCError{Code: -32601, Message: "Go Hub 暂未实现移动端方法：" + method, Data: method}
	}
}

func (s *Service) listSessions(ctx context.Context, p map[string]any) (any, error) {
	return s.Store.ListSessions(
		ctx,
		stringParam(p, "query", "q", "search"),
		stringParam(p, "agentType", "agent_type", "type"),
		boolParam(p, "pinnedOnly", "pinned_only"),
		boolParam(p, "unreadOnly", "unread_only"),
		boolParam(p, "hideEmpty", "hide_empty"),
	)
}

func (s *Service) sessionDetail(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	if id == "" {
		return nil, &RPCError{Code: -32602, Message: "缺少会话 id"}
	}
	fromSeq := int64Param(p, "fromSeq", "from_seq", "afterSeq")
	includeTools := boolParam(p, "includeTools", "include_tool_blocks")
	return s.Store.GetSession(ctx, id, fromSeq, includeTools)
}

func (s *Service) markRead(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	all := boolParam(p, "all", "allSessions")
	if err := s.Store.MarkRead(ctx, id, all); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "id": id, "all": all}, nil
}

func (s *Service) setPinned(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	if id == "" {
		return nil, &RPCError{Code: -32602, Message: "缺少会话 id"}
	}
	pinned := boolParam(p, "pinned", "pin")
	row, err := s.Store.SetPinned(ctx, id, pinned)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "session": row}, nil
}

func (s *Service) rename(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	title := stringParam(p, "title", "name")
	if id == "" || title == "" {
		return nil, &RPCError{Code: -32602, Message: "缺少会话 id 或名称"}
	}
	return s.Store.Rename(ctx, id, title)
}

func (s *Service) models(ctx context.Context, p map[string]any) (any, error) {
	_ = ctx
	agentType := stringParam(p, "agentType", "agent_type", "type")
	models := []map[string]any{}
	if agentType == "" || agentType == "ruyi" || agentType == "all" {
		models = append(models, map[string]any{
			"id":            "aiServer:gpt-6.3-astra",
			"name":          "GPT-6.3 Astra（如意桌面默认）",
			"description":   "通过如意 aiServer 路由，企业 MCP 已注入",
			"defaultEffort": "medium",
			"efforts":       []string{"low", "medium", "high", "xhigh", "max"},
		})
	}
	if agentType == "" || agentType == "codex" || agentType == "all" {
		models = append(models, map[string]any{
			"id":            "",
			"name":          "Codex 默认模型",
			"description":   "跟随本机 Codex CLI / ChatGPT 配置",
			"defaultEffort": "medium",
			"efforts":       []string{"low", "medium", "high", "xhigh", "max"},
		})
	}
	return map[string]any{"models": models}, nil
}

func (s *Service) setModel(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	if id == "" {
		return nil, &RPCError{Code: -32602, Message: "缺少会话 id"}
	}
	model := stringParam(p, "model", "modelId")
	effort := stringParam(p, "effort", "reasoningEffort")
	if err := s.Store.SetSetting(ctx, "agent_session_model:"+id, model); err != nil {
		return nil, err
	}
	if err := s.Store.SetSetting(ctx, "agent_session_effort:"+id, effort); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "id": id, "model": model, "effort": effort}, nil
}

func (s *Service) interrupt(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	interrupted := false
	if s.Ruyi != nil {
		interrupted = s.Ruyi.Cancel(id)
	}
	// Codex interruption is wired with the active-turn bus in the next slice.
	return map[string]any{"ok": true, "interrupted": interrupted, "id": id}, nil
}

func (s *Service) toggleSessions(ctx context.Context, p map[string]any) (any, error) {
	enabled := boolParam(p, "enabled", "enable")
	value := "0"
	if enabled {
		value = "1"
	}
	if err := s.Store.SetSetting(ctx, "agent_sessions_enabled", value); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "enabled": enabled}, nil
}

func (s *Service) worktreeBoard(ctx context.Context, p map[string]any) (any, error) {
	_ = ctx
	_ = p
	// The board is read-only and currently served by the desktop probe. The Go
	// host returns an empty but valid shape so the mobile tab does not crash.
	return map[string]any{
		"ok":     true,
		"total":  0,
		"stages": map[string]any{"doing": []any{}, "review": []any{}, "done": []any{}, "stuck": []any{}},
		"items":  []any{},
		"stats":  map[string]any{"weekCommits": 0},
		"source": "go-host-empty",
	}, nil
}

func (s *Service) createSession(ctx context.Context, p map[string]any) (any, error) {
	agentType := strings.TrimSpace(stringParam(p, "agentType", "agent_type", "type"))
	if agentType == "" {
		agentType = "ruyi"
	}
	title := strings.TrimSpace(stringParam(p, "title", "name"))
	workdir := strings.TrimSpace(stringParam(p, "workdir", "cwd", "directory"))
	if workdir == "" {
		home, _ := os.UserHomeDir()
		workdir = home
	}

	var externalID string
	if agentType == "ruyi" {
		if s.Ruyi == nil {
			return nil, errors.New("如意 ACP 服务未配置")
		}
		id, err := s.Ruyi.CreateSession(ctx, workdir)
		if err != nil {
			return nil, err
		}
		externalID = id
		if title == "" {
			title = "新的如意会话"
		}
	} else if agentType == "codex" {
		return nil, &RPCError{Code: -32002, Message: "Go Hub 暂未开放手机端新建 Codex 会话；请在桌面端创建后从手机继续"}
	} else {
		return nil, &RPCError{Code: -32002, Message: "当前 Go Hub 仅支持新建如意会话，其他智能体请先在桌面端创建"}
	}

	row, err := s.Store.CreateSession(ctx, agentType, title, workdir, externalID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"session": row}, nil
}

func (s *Service) sendMessage(ctx context.Context, p map[string]any) (any, error) {
	id := stringParam(p, "id", "sessionId", "session_id")
	text := strings.TrimSpace(stringParam(p, "body", "text", "content", "message"))
	clientMsgID := stringParam(p, "clientMsgId", "client_msg_id", "clientMessageId")
	if clientMsgID == "" {
		clientMsgID = newUUID()
	}
	if id == "" || text == "" {
		return nil, &RPCError{Code: -32602, Message: "缺少会话 id 或消息内容"}
	}
	detail, err := s.Store.GetSession(ctx, id, 0, false)
	if err != nil {
		return nil, err
	}
	session, _ := detail["session"].(map[string]any)
	if session == nil {
		return nil, ErrNotFound
	}
	agentType := asString(session["agent_type"])
	externalID := asString(session["external_id"])
	workdir := asString(session["cwd"])
	if workdir == "" {
		workdir, _ = os.UserHomeDir()
	}

	userExt := "go-mobile:" + clientMsgID + ":user"
	assistantExt := "go-mobile:" + clientMsgID + ":assistant"
	errorExt := "go-mobile:" + clientMsgID + ":error"
	exists, err := s.Store.MessageExists(ctx, userExt)
	if err != nil {
		return nil, err
	}
	if exists {
		// Retried RPC after a timeout: never execute the same client message twice.
		return map[string]any{"ok": true, "deduplicated": true, "sessionId": id}, nil
	}
	if _, err := s.Store.AppendMessage(ctx, id, "user", text, userExt, "chat", map[string]any{
		"source":      "mobile",
		"clientMsgId": clientMsgID,
		"agentType":   agentType,
		"externalId":  externalID,
		"delivery":    "go-host",
	}); err != nil {
		return nil, err
	}

	switch agentType {
	case "ruyi":
		return s.sendRuyi(ctx, id, session, externalID, workdir, text, clientMsgID, assistantExt, errorExt)
	case "codex":
		return s.sendCodex(ctx, id, session, externalID, workdir, text, clientMsgID, assistantExt, errorExt)
	default:
		msg := "Go Hub 已支持会话读取；" + agentType + " 的移动执行器尚未接入"
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", msg, errorExt, "error", map[string]any{"source": "go-host", "error": true})
		return nil, &RPCError{Code: -32002, Message: msg, Data: agentType}
	}
}

func (s *Service) sendRuyi(ctx context.Context, id string, session map[string]any, externalID, workdir, text, clientMsgID, assistantExt, errorExt string) (any, error) {
	if s.Ruyi == nil {
		err := errors.New("如意 ACP 服务未配置")
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", err.Error(), errorExt, "error", map[string]any{"source": "go-host", "error": true})
		return nil, err
	}
	result, err := s.Ruyi.Run(ctx, id, externalID, workdir, text, false)
	if err != nil {
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", "如意执行失败："+err.Error(), errorExt, "error", map[string]any{
			"source": "go-ruyi-acp", "error": true, "clientMsgId": clientMsgID,
		})
		return nil, &RPCError{Code: -32003, Message: "如意执行失败：" + err.Error()}
	}
	if result.SessionID != "" && result.SessionID != externalID {
		if updateErr := s.Store.UpdateExternalID(ctx, id, result.SessionID); updateErr != nil {
			_ = updateErr
		}
	}
	meta := map[string]any{
		"source":      "go-ruyi-acp",
		"clientMsgId": clientMsgID,
		"sessionId":   result.SessionID,
		"toolCalls":   result.ToolCalls,
		"stopReason":  result.StopReason,
		"mcp":         "enterprise-injected",
	}
	seq, err := s.Store.AppendMessage(ctx, id, "assistant", result.Text, assistantExt, "chat", meta)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "sessionId": id, "seq": seq, "text": result.Text, "toolCalls": result.ToolCalls}, nil
}

func (s *Service) sendCodex(ctx context.Context, id string, session map[string]any, threadID, workdir, text, clientMsgID, assistantExt, errorExt string) (any, error) {
	if s.Codex == nil || s.NewCodexExec == nil {
		msg := "Codex 移动执行器尚未在当前 Go Host 装配"
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", msg, errorExt, "error", map[string]any{"source": "go-host", "error": true})
		return nil, &RPCError{Code: -32002, Message: msg}
	}
	if threadID == "" {
		msg := "Codex 会话缺少 external_id/threadId"
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", msg, errorExt, "error", map[string]any{"source": "go-host", "error": true})
		return nil, &RPCError{Code: -32602, Message: msg}
	}
	exec, cleanup, err := s.NewCodexExec(ctx, workdir)
	if err != nil {
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", "启动 Codex app-server 失败："+err.Error(), errorExt, "error", map[string]any{"source": "go-codex", "error": true})
		return nil, err
	}
	defer cleanup()

	model := asString(session["model"])
	effort := asString(session["effort"])
	result, err := s.Codex.Run(ctx, runner.Request{
		Request: codexroute.Request{
			ThreadID:    threadID,
			Workdir:     workdir,
			Prompt:      text,
			Policy:      codexroute.PolicyQueue,
			WaitTimeout: 15000,
			ClientMsgID: clientMsgID,
			RequestID:   clientMsgID,
		},
		ParentSessionID: id,
		Title:           asString(session["title"]),
		Model:           model,
		Effort:          effort,
		Timeout:         10 * time.Minute,
		Writeback:       boolPtr(true),
	}, exec)
	if err != nil {
		_, _ = s.Store.AppendMessage(ctx, id, "assistant", "Codex 执行失败："+err.Error(), errorExt, "error", map[string]any{
			"source": "go-codex", "error": true, "clientMsgId": clientMsgID,
		})
		return nil, &RPCError{Code: -32004, Message: "Codex 执行失败：" + err.Error()}
	}
	body := strings.TrimSpace(result.Text)
	if body == "" {
		body = "Codex 已完成本轮执行，但未返回文本。"
	}
	meta := map[string]any{
		"source":            "go-codex-runner",
		"clientMsgId":       clientMsgID,
		"parentThreadId":    result.ParentThreadID,
		"executionThreadId": result.ExecutionThreadID,
		"forkThreadId":      result.ForkThreadID,
		"viaFork":           result.ViaFork,
		"ephemeral":         result.Ephemeral,
		"branchRunId":       result.BranchRunID,
		"writebackStatus":   result.WritebackStatus,
		"writebackError":    result.WritebackError,
		"writebackItems":    result.WritebackItems,
	}
	if result.WritebackStatus == "pending" {
		body += "\n\n[Compere] 原线程仍被写锁占用，本次执行已保存在分支审计；锁释放后可通过 writeback 接口回写原线程。"
	}
	seq, err := s.Store.AppendMessage(ctx, id, "assistant", body, assistantExt, "chat", meta)
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "sessionId": id, "seq": seq, "result": result}, nil
}

func (s *Service) nowMS() int64 {
	if s.Now != nil {
		return s.Now().UnixMilli()
	}
	return time.Now().UnixMilli()
}

func boolPtr(v bool) *bool { return &v }

// RPCError is a JSON-RPC-ish application error carried in rpc-res.error.
type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *RPCError) Error() string { return e.Message }

func stringParam(p map[string]any, keys ...string) string {
	for _, key := range keys {
		if v, ok := p[key]; ok && v != nil {
			switch x := v.(type) {
			case string:
				if strings.TrimSpace(x) != "" {
					return x
				}
			case float64:
				return fmt.Sprintf("%v", x)
			case int64:
				return fmt.Sprintf("%d", x)
			case int:
				return fmt.Sprintf("%d", x)
			}
		}
	}
	return ""
}

func int64Param(p map[string]any, keys ...string) int64 {
	for _, key := range keys {
		if v, ok := p[key]; ok && v != nil {
			return asInt64(v)
		}
	}
	return 0
}

func boolParam(p map[string]any, keys ...string) bool {
	for _, key := range keys {
		if v, ok := p[key]; ok && v != nil {
			switch x := v.(type) {
			case bool:
				return x
			case string:
				return x == "1" || strings.EqualFold(x, "true") || strings.EqualFold(x, "yes")
			case float64:
				return x != 0
			case int64:
				return x != 0
			case int:
				return x != 0
			}
		}
	}
	return false
}
