// Package cloudhttp 实现 /cloud 控制台静态资源与 /cloud/v1 云端同步数据面。
//
// 行为逐路由对齐 Node 版 src/cloud/cloud-http.mjs：统一 JSON 错误体、安全头、
// Origin 同源校验、IP 固定窗口限流、请求体上限、Bearer 鉴权与账号隔离，
// 以及账号维度 SSE 事件推送。
package cloudhttp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/server-go/internal/store"
)

// MarkdownRenderer 把消息正文渲染为安全 HTML（M4 由 goldmark+bluemonday 注入）。
type MarkdownRenderer func(body string) string

// Options 是 HTTP 处理器装配参数。
type Options struct {
	Store         *store.Store
	MaxBodyBytes  int64
	RatePerMinute int
	Heartbeat     time.Duration
	Markdown      MarkdownRenderer
	Log           func(format string, args ...any)
	// 控制台静态资源（M4 由 go:embed 注入）；为空时使用内置占位页。
	ConsoleHTML []byte
	ConsoleJS   []byte
	ConsoleCSS  []byte
}

type asset struct {
	body         []byte
	contentType  string
	cacheControl string
}

// Handler 处理 /cloud 命名空间下的全部请求。
type Handler struct {
	store         *store.Store
	hub           *Hub
	global        *Limiter
	login         *Limiter
	maxBody       int64
	ratePerMinute int
	render        MarkdownRenderer
	logf          func(format string, args ...any)
	assets        map[string]asset
}

// New 创建云端 HTTP 处理器。
func New(opts Options) *Handler {
	if opts.Store == nil {
		panic("cloudhttp: store is required")
	}
	if opts.MaxBodyBytes <= 0 {
		opts.MaxBodyBytes = 16 * 1024 * 1024
	}
	if opts.RatePerMinute <= 0 {
		opts.RatePerMinute = 900
	}
	if opts.Log == nil {
		opts.Log = log.Printf
	}
	render := opts.Markdown
	if render == nil {
		render = fallbackMarkdown
	}
	h := &Handler{
		store:         opts.Store,
		hub:           NewHub(opts.Heartbeat),
		global:        NewLimiter(5000),
		login:         NewLimiter(10000),
		maxBody:       opts.MaxBodyBytes,
		ratePerMinute: opts.RatePerMinute,
		render:        render,
		logf:          opts.Log,
		assets:        map[string]asset{},
	}
	html := opts.ConsoleHTML
	if len(html) == 0 {
		html = []byte(placeholderHTML)
	}
	js := opts.ConsoleJS
	css := opts.ConsoleCSS
	h.assets["/cloud"] = asset{html, "text/html; charset=utf-8", "no-cache"}
	h.assets["/cloud/"] = asset{html, "text/html; charset=utf-8", "no-cache"}
	h.assets["/cloud/app.js"] = asset{js, "application/javascript; charset=utf-8", "public, max-age=60"}
	h.assets["/cloud/styles.css"] = asset{css, "text/css; charset=utf-8", "public, max-age=60"}
	return h
}

// Hub 暴露 SSE 事件枢纽（供其他模块/测试发布事件）。
func (h *Handler) Hub() *Hub { return h.hub }

// ServeHTTP 处理 /cloud 与 /cloud/ 前缀请求；其他路径返回 false 由外层路由处理。
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if path != "/cloud" && !strings.HasPrefix(path, "/cloud/") {
		writeError(w, http.StatusNotFound, "云端接口不存在")
		return
	}
	defer func() {
		if rec := recover(); rec != nil {
			h.logf("cloud request panic %s %s: %v", r.Method, path, rec)
			writeError(w, http.StatusInternalServerError, "云端服务内部错误")
		}
	}()

	// 1) 静态控制台资源：在同源校验与限流之前直接返回（对齐 Node STATIC_MAP）。
	if a, ok := h.assets[path]; ok && r.Method == http.MethodGet {
		h.serveAsset(w, a)
		return
	}

	// 2) 同源校验（仅浏览器带 Origin 时）。
	if !checkOrigin(w, r) {
		return
	}

	// 3) 全局 IP 限流（所有 /cloud 非静态请求，含登录）。
	ip := clientIP(r)
	if !h.global.Allow(ip, h.ratePerMinute) {
		writeError(w, http.StatusTooManyRequests, "请求过于频繁，请稍后再试")
		return
	}

	// 4) 匿名登录：独立严格限流 + 32KB body。
	if path == "/cloud/v1/auth/login" && r.Method == http.MethodPost {
		h.handleLogin(w, r, ip)
		return
	}

	// 5) 其余全部需要 Bearer 令牌。
	token := bearerToken(r)
	auth, err := h.store.Authenticate(token)
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	if auth == nil {
		writeError(w, http.StatusUnauthorized, "云端访问令牌无效或已吊销")
		return
	}

	// 6) 路由分发。
	h.route(w, r, auth, token)
}

func (h *Handler) route(w http.ResponseWriter, r *http.Request, auth *store.Auth, token string) {
	path := r.URL.Path
	method := r.Method
	q := r.URL.Query()

	switch {
	case path == "/cloud/v1/events" && method == http.MethodGet:
		h.handleEvents(w, r, auth.AccountID)
	case path == "/cloud/v1/me" && method == http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"accountId":   auth.AccountID,
			"label":       auth.Label,
			"role":        orDefault(auth.Role, "user"),
			"username":    auth.Username,
			"displayName": auth.DisplayName,
			"serverTime":  nowMs(),
		})
	case path == "/cloud/v1/auth/logout" && method == http.MethodPost:
		_, _ = h.store.RevokeToken(token)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case path == "/cloud/v1/accounts/bootstrap" && method == http.MethodPost:
		var p map[string]any
		if !decodeMap(w, r, 32*1024, &p) {
			return
		}
		acc, err := h.store.BootstrapAdmin(auth.AccountID, strField(p, "username"), strField(p, "password"), strField(p, "displayName"))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "account": acc})

	case path == "/cloud/v1/accounts/password" && method == http.MethodPost:
		var p map[string]any
		if !decodeMap(w, r, 32*1024, &p) {
			return
		}
		if err := h.store.ChangePassword(auth.AccountID, strField(p, "oldPassword"), strField(p, "newPassword")); err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case path == "/cloud/v1/accounts" && method == http.MethodGet:
		accounts, adminExists, err := h.store.ListAccountsScoped(auth.AccountID, auth.Role == "admin")
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "accounts": accounts, "adminExists": adminExists})

	case path == "/cloud/v1/accounts" && method == http.MethodPost:
		if auth.Role != "admin" {
			writeError(w, http.StatusForbidden, "需要管理员权限才能创建账号")
			return
		}
		var p map[string]any
		if !decodeMap(w, r, 32*1024, &p) {
			return
		}
		acc, err := h.store.CreateAccount(store.CreateAccountInput{
			Username:    strField(p, "username"),
			Password:    strField(p, "password"),
			AccountID:   strField(p, "accountId"),
			DisplayName: strField(p, "displayName"),
			Role:        strField(p, "role"),
		})
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "account": acc})

	case path == "/cloud/v1/accounts/update" && method == http.MethodPost:
		if auth.Role != "admin" {
			writeError(w, http.StatusForbidden, "需要管理员权限才能管理账号")
			return
		}
		var p map[string]any
		if !decodeMap(w, r, 32*1024, &p) {
			return
		}
		target := strField(p, "targetAccountId")
		var acc *store.PublicAccount
		var err error
		if strField(p, "action") == "reset-password" {
			newPwd := firstNonEmptyStr(strField(p, "newPassword"), strField(p, "password"))
			revoke := true
			if v, ok := p["revokeTokens"]; ok {
				revoke = boolField(v, true)
			}
			acc, err = h.store.AdminResetAccountPassword(store.AdminResetPasswordInput{
				TargetAccountID: target,
				NewPassword:     newPwd,
				RevokeTokens:    &revoke,
			})
		} else {
			in := store.AdminUpdateAccountInput{
				ActorAccountID:  auth.AccountID,
				TargetAccountID: target,
				Password:        strField(p, "password"),
				RevokeTokens:    boolField(p["revokeTokens"], false),
			}
			if v, ok := p["role"]; ok && v != nil {
				s := strField(p, "role")
				in.Role = &s
			}
			if v, ok := p["status"]; ok && v != nil {
				s := strField(p, "status")
				in.Status = &s
			}
			if v, ok := p["displayName"]; ok && v != nil {
				s := strField(p, "displayName")
				in.DisplayName = &s
			}
			acc, err = h.store.AdminUpdateAccount(in)
		}
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "account": acc})

	case path == "/cloud/v1/send" && method == http.MethodPost:
		h.handleSend(w, r, auth.AccountID)
	case path == "/cloud/v1/send-tasks" && method == http.MethodGet:
		tasks, err := h.store.ListSendTasks(auth.AccountID, q.Get("deviceId"), q.Get("originId"), qInt(r, "limit", 30))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tasks": tasks})
	case path == "/cloud/v1/send-tasks/claim" && method == http.MethodPost:
		var p map[string]any
		if !decodeMap(w, r, 32*1024, &p) {
			return
		}
		out, err := h.store.ClaimSendTasks(auth.AccountID, strField(p, "deviceId"), intField(p, "limit", 3))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tasks": out.Tasks, "serverTime": out.ServerTime})
	case path == "/cloud/v1/send-tasks/complete" && method == http.MethodPost:
		h.handleSendComplete(w, r, auth.AccountID)

	case path == "/cloud/v1/stats" && method == http.MethodGet:
		st, err := h.store.Stats(auth.AccountID)
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stats": st})

	case path == "/cloud/v1/sessions" && method == http.MethodGet:
		out, err := h.store.ListSessions(auth.AccountID, q.Get("query"), orDefault(q.Get("agentType"), "all"),
			q.Get("deviceId"), qInt(r, "limit", 50), qInt(r, "offset", 0))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "sessions": out.Sessions, "total": out.Total, "offset": out.Offset,
			"limit": out.Limit, "serverTime": out.ServerTime,
		})

	case path == "/cloud/v1/messages" && method == http.MethodGet:
		out, err := h.store.GetMessages(auth.AccountID, q.Get("deviceId"), q.Get("originId"),
			qInt(r, "fromSeq", 0), qInt(r, "limit", 500))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		if out == nil {
			writeError(w, http.StatusNotFound, "云端会话不存在或不属于当前账号")
			return
		}
		for i := range out.Messages {
			out.Messages[i].HTML = h.render(out.Messages[i].Body)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "session": out.Session, "messages": out.Messages,
			"maxSeq": out.MaxSeq, "serverTime": out.ServerTime,
		})

	case path == "/cloud/v1/artifacts" && method == http.MethodGet:
		out, err := h.store.ListArtifacts(auth.AccountID, q.Get("query"), orDefault(q.Get("kind"), "all"),
			q.Get("deviceId"), q.Get("originId"), qInt(r, "limit", 100), qInt(r, "offset", 0))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)

	case path == "/cloud/v1/artifact-preview" && method == http.MethodGet:
		prev, err := h.store.GetArtifactPreview(auth.AccountID, q.Get("sha"), h.render)
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		if prev == nil {
			writeError(w, http.StatusNotFound, "产物附件不存在")
			return
		}
		writeJSON(w, http.StatusOK, prev)

	case path == "/cloud/v1/changes" && method == http.MethodGet:
		out, err := h.store.PullChanges(auth.AccountID, qInt(r, "since", 0), qInt(r, "limit", 200))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "cursorExpired": out.CursorExpired, "changes": out.Changes,
			"nextCursor": out.NextCursor, "hasMore": out.HasMore, "serverTime": out.ServerTime,
		})

	case path == "/cloud/v1/push" && method == http.MethodPost:
		h.handlePush(w, r, auth.AccountID)

	case path == "/cloud/v1/blobs" && method == http.MethodPost:
		h.handleBlobUpload(w, r, auth.AccountID)

	case path == "/cloud/v1/raw/prepare" && method == http.MethodPost:
		h.handleRawPrepare(w, r, auth.AccountID)
	case path == "/cloud/v1/raw/events" && method == http.MethodPost:
		h.handleRawEventsPost(w, r, auth.AccountID)
	case path == "/cloud/v1/raw/sources" && method == http.MethodGet:
		out, err := h.store.ListRawSources(auth.AccountID, qInt(r, "limit", 200))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "sources": out.Sources, "usageBytes": out.UsageBytes, "quotaBytes": out.QuotaBytes,
		})
	case path == "/cloud/v1/raw/events" && method == http.MethodGet:
		out, err := h.store.GetRawEvents(auth.AccountID, q.Get("sourceId"), qInt(r, "afterLine", 0), qInt(r, "limit", 200))
		if err != nil {
			h.writeStoreError(w, err)
			return
		}
		if out == nil {
			writeError(w, http.StatusNotFound, "raw 源不存在或不属于当前账号")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "source": out.Source, "events": out.Events, "nextAfterLine": out.NextAfterLine,
			"hasMore": out.HasMore, "maxLine": out.MaxLine, "serverTime": out.ServerTime,
		})

	case strings.HasPrefix(path, "/cloud/v1/blobs/") && method == http.MethodGet:
		h.handleBlobDownload(w, r, auth.AccountID, strings.TrimPrefix(path, "/cloud/v1/blobs/"))

	default:
		writeError(w, http.StatusNotFound, "云端接口不存在")
	}
}

// ---------- 具体 handler ----------

func (h *Handler) handleLogin(w http.ResponseWriter, r *http.Request, ip string) {
	var p map[string]any
	if !decodeMap(w, r, 32*1024, &p) {
		return
	}
	username := strings.ToLower(strings.TrimSpace(strField(p, "username")))
	if len(username) > 64 {
		username = username[:64]
	}
	if !h.login.Allow("u:"+ip+"|"+username, 8) || !h.login.Allow("ip:"+ip, 30) {
		writeError(w, http.StatusTooManyRequests, "登录尝试过于频繁，请 1 分钟后再试")
		return
	}
	acc, err := h.store.LoginWithPassword(username, strField(p, "password"))
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	if acc == nil {
		writeError(w, http.StatusUnauthorized, "用户名或密码错误（或账号已停用）")
		return
	}
	rawLabel := strings.TrimSpace(strField(p, "deviceLabel"))
	if rawLabel == "" {
		rawLabel = "web"
	}
	label := "登录:" + clipRunes(rawLabel, 60)
	token, err := h.store.IssueToken(acc.AccountID, label, "")
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "token": token, "accountId": acc.AccountID, "username": acc.Username,
		"displayName": acc.DisplayName, "role": acc.Role,
	})
}

func (h *Handler) handleEvents(w http.ResponseWriter, r *http.Request, accountID string) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "服务器不支持流式响应")
		return
	}
	header := w.Header()
	header.Set("Content-Type", "text/event-stream; charset=utf-8")
	header.Set("Cache-Control", "no-cache, no-transform")
	header.Set("Connection", "keep-alive")
	header.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if _, err := io.WriteString(w, "retry: 3000\n: connected\n\n"); err != nil {
		return
	}
	flusher.Flush()

	client := h.hub.Subscribe(accountID)
	defer h.hub.Unsubscribe(client)

	ticker := time.NewTicker(h.hub.Heartbeat())
	defer ticker.Stop()
	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-client.done:
			return
		case frame := <-client.ch:
			if _, err := w.Write(frame); err != nil {
				return
			}
			flusher.Flush()
		case <-ticker.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *Handler) handleSend(w http.ResponseWriter, r *http.Request, accountID string) {
	var p map[string]any
	if !decodeMap(w, r, 128*1024, &p) {
		return
	}
	out, err := h.store.EnqueueSendTask(store.EnqueueSendInput{
		AccountID:   accountID,
		DeviceID:    strField(p, "deviceId"),
		OriginID:    strField(p, "originId"),
		Body:        anyString(p["body"]),
		ClientMsgID: strField(p, "clientMsgId"),
	})
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	h.publishSendTask(accountID, p, out)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "task": out.Task, "deduped": out.Deduped})
}

func (h *Handler) publishSendTask(accountID string, p map[string]any, out *store.EnqueueSendResult) {
	// 对齐 Node 历史行为：事件里的 taskId 取 out.id（存储结果无顶层 id，故为空串）。
	_ = out
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "send-task", "taskId": "",
		"deviceId": strField(p, "deviceId"), "originId": strField(p, "originId"),
	})
}

func (h *Handler) handleSendComplete(w http.ResponseWriter, r *http.Request, accountID string) {
	var p map[string]any
	if !decodeMap(w, r, 128*1024, &p) {
		return
	}
	out, err := h.store.CompleteSendTask(store.CompleteSendInput{
		AccountID: accountID,
		ID:        strField(p, "id"),
		OK:        boolField(p["ok"], false),
		Result:    anyString(p["result"]),
		Error:     anyString(p["error"]),
		Requeue:   boolField(p["requeue"], false),
	})
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "send-complete",
		"taskId": strField(p, "id"), "ok": boolField(p["ok"], false),
	})
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) handlePush(w http.ResponseWriter, r *http.Request, accountID string) {
	var in store.PushInput
	if !decodeJSON(w, r, h.maxBody, &in) {
		return
	}
	if in.Sessions == nil {
		in.Sessions = []store.PushSession{}
	}
	out, err := h.store.PushSessions(accountID, in)
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	// 对齐 Node：pushed 取 out.pushed||out.upserted（Go 结果无该字段，恒为 0）。
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "push",
		"deviceId": in.Device.DeviceID, "deviceName": in.Device.Name,
		"sessionCount": len(in.Sessions), "pushed": 0,
	})
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) handleBlobUpload(w http.ResponseWriter, r *http.Request, accountID string) {
	body, ok := readBody(w, r, 12*1024*1024)
	if !ok {
		return
	}
	sha := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Content-Sha256")))
	mime := strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])
	if mime == "" {
		mime = "application/octet-stream"
	}
	out, err := h.store.PutBlob(accountID, sha, mime, body)
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "assets", "sha256": clipRunes(sha, 12),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sha256": out.Sha256, "size": out.Size, "mime": out.Mime, "deduped": out.Deduped})
}

func (h *Handler) handleBlobDownload(w http.ResponseWriter, r *http.Request, accountID, sha string) {
	meta, rc, err := h.store.OpenBlob(accountID, sha)
	if err != nil || meta == nil || rc == nil {
		writeError(w, http.StatusNotFound, "附件不存在")
		return
	}
	defer rc.Close()
	hdr := w.Header()
	hdr.Set("Content-Type", orDefault(meta.Mime, "application/octet-stream"))
	hdr.Set("Content-Length", strconv.FormatInt(meta.Size, 10))
	hdr.Set("Cache-Control", "private, max-age=3600")
	hdr.Set("X-Content-Type-Options", "nosniff")
	hdr.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}

func (h *Handler) handleRawPrepare(w http.ResponseWriter, r *http.Request, accountID string) {
	var p map[string]any
	if !decodeMap(w, r, 2*1024*1024, &p) {
		return
	}
	sources := store.AsMapSlice(p["sources"])
	out, err := h.store.PrepareRawSources(accountID, sources)
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "raw", "phase": "prepare", "count": len(sources),
	})
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) handleRawEventsPost(w http.ResponseWriter, r *http.Request, accountID string) {
	var p map[string]any
	if !decodeMap(w, r, 10*1024*1024, &p) {
		return
	}
	events := store.AsMapSlice(p["events"])
	sourceID := strField(p, "sourceId")
	out, err := h.store.PutRawEvents(accountID, sourceID, events)
	if err != nil {
		h.writeStoreError(w, err)
		return
	}
	h.hub.Publish(accountID, map[string]any{
		"at": nowMs(), "reason": "raw", "phase": "events",
		"sourceId": sourceID, "events": len(events),
	})
	writeJSON(w, http.StatusOK, out)
}

// ---------- 响应/解析/工具 ----------

func (h *Handler) serveAsset(w http.ResponseWriter, a asset) {
	hdr := w.Header()
	hdr.Set("Content-Type", a.contentType)
	hdr.Set("Cache-Control", a.cacheControl)
	hdr.Set("X-Content-Type-Options", "nosniff")
	hdr.Set("Referrer-Policy", "no-referrer")
	hdr.Set("Content-Security-Policy", consoleCSP)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(a.body)
}

const consoleCSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

const placeholderHTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Compere Cloud</title></head><body><p>控制台资源正在由 Go 版内嵌（M4）。</p></body></html>`

func (h *Handler) writeStoreError(w http.ResponseWriter, err error) {
	var he *store.HTTPError
	if errors.As(err, &he) {
		writeError(w, he.Status, he.Msg)
		return
	}
	h.logf("cloud request error: %v", err)
	writeError(w, http.StatusInternalServerError, "云端服务内部错误")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		body = []byte(`{"ok":false,"error":"响应序列化失败"}`)
		status = http.StatusInternalServerError
	}
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Content-Length", strconv.Itoa(len(body)))
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}{OK: false, Error: msg})
}

// readBody 读取请求体，超过 max 字节返回 413 并返回 ok=false。
func readBody(w http.ResponseWriter, r *http.Request, max int64) ([]byte, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	b, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "请求体超过大小限制")
			return nil, false
		}
		writeError(w, http.StatusBadRequest, "读取请求体失败")
		return nil, false
	}
	return b, true
}

func decodeJSON(w http.ResponseWriter, r *http.Request, max int64, dst any) bool {
	b, ok := readBody(w, r, max)
	if !ok {
		return false
	}
	if len(bytes.TrimSpace(b)) == 0 {
		b = []byte("{}")
	}
	if err := json.Unmarshal(b, dst); err != nil {
		writeError(w, http.StatusBadRequest, "请求 JSON 格式错误")
		return false
	}
	return true
}

func decodeMap(w http.ResponseWriter, r *http.Request, max int64, dst *map[string]any) bool {
	return decodeJSON(w, r, max, dst)
}

func bearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(h, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
	}
	return ""
}

func checkOrigin(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		writeError(w, http.StatusForbidden, "无效的 Origin 请求头")
		return false
	}
	if !strings.EqualFold(u.Host, r.Host) {
		writeError(w, http.StatusForbidden, "拒绝跨站来源请求（Origin 不匹配）")
		return false
	}
	return true
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if i := strings.IndexByte(xff, ','); i >= 0 {
			xff = xff[:i]
		}
		return strings.TrimSpace(xff)
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "local"
}

// qInt 复刻 Number(raw) || default：空串/NaN/0 回退默认值，其余转 int64。
func qInt(r *http.Request, key string, def int64) int64 {
	raw := r.URL.Query().Get(key)
	if strings.TrimSpace(raw) == "" {
		return def
	}
	f, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f == 0 {
		return def
	}
	return int64(f)
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	return anyString(m[key])
}

// anyString 对齐 JS String(v) 的常用情形；对象/数组按 JSON 序列化（真实客户端只传字符串/数字/布尔）。
func anyString(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	case bool:
		if t {
			return "true"
		}
		return "false"
	case float64:
		if t == math.Trunc(t) {
			return strconv.FormatInt(int64(t), 10)
		}
		return strconv.FormatFloat(t, 'f', -1, 64)
	case json.Number:
		return t.String()
	default:
		b, err := json.Marshal(t)
		if err != nil {
			return fmt.Sprint(t)
		}
		return string(b)
	}
}

func boolField(v any, def bool) bool {
	switch t := v.(type) {
	case bool:
		return t
	case nil:
		return def
	case string:
		return t == "true" || t == "1"
	case float64:
		return t != 0
	default:
		return def
	}
}

func intField(m map[string]any, key string, def int64) int64 {
	v, ok := m[key]
	if !ok || v == nil {
		return def
	}
	switch t := v.(type) {
	case float64:
		if t == 0 || math.IsNaN(t) {
			return def
		}
		return int64(t)
	case string:
		if n, err := strconv.ParseFloat(strings.TrimSpace(t), 64); err == nil && n != 0 {
			return int64(n)
		}
		return def
	default:
		return def
	}
}

func orDefault(s, def string) string {
	if strings.TrimSpace(s) == "" {
		return def
	}
	return s
}

func firstNonEmptyStr(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// clipRunes 按 rune 截断（避免截断多字节字符），对齐 Node slice(0,n) 的常用场景。
func clipRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func nowMs() int64 { return time.Now().UnixMilli() }

// fallbackMarkdown 是 M4 注入 goldmark 渲染器前的安全兜底：HTML 转义 + 换行转 <br>。
func fallbackMarkdown(body string) string {
	escaped := htmlEscape(body)
	escaped = strings.ReplaceAll(escaped, "\n", "<br>")
	return "<p>" + escaped + "</p>"
}

func htmlEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		case '\'':
			b.WriteString("&#39;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}
