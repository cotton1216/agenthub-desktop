// Package wsrelay 实现 /ws/host 与 /ws/mobile 隧道（等价移植 relay/server.mjs
// 中的 host/mobile 编排，帧协议由 coder/websocket 处理，语义与关闭码保持一致）。
//
// 角色：
//   - /ws/host：桌面端出站接入，hostKey 门禁 + deviceId 绑定；同 deviceId 新连接顶掉旧连接（4009）。
//   - /ws/mobile：手机浏览器首帧 connect-host，随后双向转发 JSON（tun-open/tun-msg/tun-close）。
//
// 常规 RPC 保持透明转发；仅在桌面 host 已认证手机隧道后，对 mwAgentSessions/
// mwAgentSession 两个只读查询做云端兜底合并，避免本地 fork 投影清除后手机完全看不到云端会话。
package wsrelay

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

var hostIDRe = regexp.MustCompile(`(?i)^[a-f0-9-]{32,40}$`)

// Hub 持有在线宿主与移动客户端注册表。
type Hub struct {
	hostKey string
	idle    time.Duration
	maxMsg  int64
	logf    func(format string, args ...any)
	now     func() time.Time
	cloud   MobileCloudStore

	mu      sync.Mutex
	hosts   map[string]*hostRecord // deviceId -> record
	clients map[string]*client     // connId -> client
}

type hostRecord struct {
	deviceID string
	peer     *Peer
	clients  map[string]*client
	lastSeen time.Time
}

type client struct {
	connID   string
	deviceID string
	host     *hostRecord
	peer     *Peer
	closed   bool
	authed   bool
	pending  map[string]*mobileRPC
}

// NewHub 创建隧道管理器。idle 为宿主空闲踢除时长（默认 180s），maxMsg 为单帧上限（默认 8MB）。
func NewHub(hostKey string, idle time.Duration, maxMsg int64, logf func(string, ...any)) *Hub {
	if idle <= 0 {
		idle = 180 * time.Second
	}
	if maxMsg <= 0 {
		maxMsg = 8 * 1024 * 1024
	}
	if logf == nil {
		logf = func(string, ...any) {}
	}
	return &Hub{
		hostKey: hostKey,
		idle:    idle,
		maxMsg:  maxMsg,
		logf:    logf,
		now:     time.Now,
		hosts:   make(map[string]*hostRecord),
		clients: make(map[string]*client),
	}
}

// ServeHTTP 路由 /ws/host 与 /ws/mobile。
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/ws/host":
		h.handleHost(w, r)
	case "/ws/mobile":
		h.handleMobile(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (h *Hub) accept(w http.ResponseWriter, r *http.Request) (*Peer, bool) {
	// 与 Node 版一致：不做 Origin 校验（桌面 Electron/本机 webview 的 Origin 可能为 file:// 或空），
	// 门禁由 hostKey 承担；coder 默认的同源 Origin 校验必须关闭。
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		return nil, false
	}
	conn.SetReadLimit(h.maxMsg)
	return newPeer(conn), true
}

// Stats 返回当前在线宿主数与活动移动连接数（对齐 /healthz）。
func (h *Hub) Stats() (hosts, clients int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.hosts), len(h.clients)
}

// StartSweeper 启动 30s 周期的空闲宿主扫描，直到 ctx 取消。
func (h *Hub) StartSweeper(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				h.sweep()
			}
		}
	}()
}

func (h *Hub) sweep() {
	now := h.now()
	h.mu.Lock()
	dead := make([]*Peer, 0)
	for _, rec := range h.hosts {
		if now.Sub(rec.lastSeen) > h.idle {
			dead = append(dead, rec.peer)
		}
	}
	h.mu.Unlock()
	for _, p := range dead {
		p.Terminate() // 读循环退出后走宿主离线清理
	}
}

// CloseAll 关闭全部连接（优雅停机）。
func (h *Hub) CloseAll() {
	h.mu.Lock()
	peers := make([]*Peer, 0)
	for _, rec := range h.hosts {
		peers = append(peers, rec.peer)
		for _, c := range rec.clients {
			peers = append(peers, c.peer)
		}
	}
	for _, c := range h.clients {
		peers = append(peers, c.peer)
	}
	h.hosts = make(map[string]*hostRecord)
	h.clients = make(map[string]*client)
	h.mu.Unlock()
	for _, p := range peers {
		p.Terminate()
	}
}

// ---------- host ----------

func (h *Hub) handleHost(w http.ResponseWriter, r *http.Request) {
	peer, ok := h.accept(w, r)
	if !ok {
		return
	}
	ctx := r.Context()

	var authed bool
	var rec *hostRecord
	authTimer := time.AfterFunc(10*time.Second, func() {
		h.mu.Lock()
		done := authed
		h.mu.Unlock()
		if !done {
			peer.Close(4001, "host auth timeout")
		}
	})
	defer authTimer.Stop()

	for {
		_, data, err := peer.Read(ctx)
		if err != nil {
			break
		}
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil || msg == nil {
			continue // 对齐 Node：坏 JSON 静默忽略
		}
		msgType, _ := msg["type"].(string)

		// 应用层心跳必须刷新已鉴权宿主的活跃时间：客户端每 20s 发 ping，
		// 服务端若只回 pong 不续期，会在 180s idle 后误杀仍健康的宿主，
		// 并导致手机隧道每隔约 3.5 分钟被整体断开。
		if msgType == "ping" {
			h.mu.Lock()
			if authed && rec != nil {
				rec.lastSeen = h.now()
			}
			h.mu.Unlock()
			_ = peer.SendJSON(map[string]any{"type": "pong", "t": msg["t"]})
			continue
		}

		if !authed {
			if msgType != "host-auth" {
				continue
			}
			deviceID := asString(msg["deviceId"])
			secret := asString(msg["secret"])
			key := asString(msg["key"])
			if !hostIDRe.MatchString(deviceID) || len(secret) < 32 {
				_ = peer.SendJSON(map[string]any{"type": "host-auth-error", "error": "设备身份格式无效"})
				peer.Close(4403, "invalid device credentials")
				return
			}
			if h.hostKey != "" && !safeEqual(key, h.hostKey) {
				_ = peer.SendJSON(map[string]any{"type": "host-auth-error", "error": "中继接入密钥错误"})
				peer.Close(4403, "bad relay key")
				h.logf("拒绝未授权宿主接入 deviceId=%s", clip(deviceID, 8))
				return
			}
			authTimer.Stop()

			var oldPeer *Peer
			var oldClients []*client
			h.mu.Lock()
			if existing := h.hosts[deviceID]; existing != nil && existing.peer != peer {
				oldPeer = existing.peer
				for _, c := range existing.clients {
					oldClients = append(oldClients, c)
					c.closed = true
					delete(h.clients, c.connID)
				}
				existing.clients = make(map[string]*client)
			}
			rec = &hostRecord{
				deviceID: deviceID,
				peer:     peer,
				clients:  make(map[string]*client),
				lastSeen: h.now(),
			}
			h.hosts[deviceID] = rec
			authed = true
			online := len(h.hosts)
			h.mu.Unlock()

			if oldPeer != nil {
				oldPeer.Close(4009, "replaced by newer connection")
			}
			for _, c := range oldClients {
				_ = c.peer.SendJSON(map[string]any{"type": "host-offline", "error": "桌面端连接已切换，正在重连"})
				c.peer.Close(1013, "host replaced")
			}

			_ = peer.SendJSON(map[string]any{
				"type": "host-auth-ok", "deviceId": deviceID, "serverTime": nowMs(),
			})
			h.logf("宿主上线 deviceId=%s 当前在线宿主=%d", clip(deviceID, 8), online)
			continue
		}

		// 已鉴权非心跳消息也刷新活跃时间；ping 已在上方单独刷新。
		h.mu.Lock()
		if rec != nil {
			rec.lastSeen = h.now()
		}
		h.mu.Unlock()

		switch msgType {
		case "tun-send":
			connID, _ := msg["connId"].(string)
			h.mu.Lock()
			c := h.clients[connID]
			valid := c != nil && !c.closed && c.host == rec
			var target *Peer
			var payload any
			var pending *mobileRPC
			if valid {
				target = c.peer
				payload = msg["data"]
				if data, ok := payload.(map[string]any); ok {
					pending = h.inspectHostTunnelData(c, data)
				}
			}
			h.mu.Unlock()
			if valid {
				if pending != nil {
					go h.resolveHostRPC(c, payload.(map[string]any), pending, target)
				} else {
					_ = target.SendJSON(payload)
				}
			}
		case "tun-close":
			connID, _ := msg["connId"].(string)
			h.mu.Lock()
			c := h.clients[connID]
			var target *Peer
			if c != nil && c.host == rec {
				target = h.removeClientLocked(c)
			}
			h.mu.Unlock()
			if target != nil {
				target.Close(1000, "session closed")
			}
		}
	}

	// 宿主连接结束：仅当当前注册表仍指向自己时清理（被顶替时新记录已接管）。
	h.mu.Lock()
	var offlineClients []*client
	if rec != nil && h.hosts[rec.deviceID] == rec {
		delete(h.hosts, rec.deviceID)
		for _, c := range rec.clients {
			offlineClients = append(offlineClients, c)
			c.closed = true
			delete(h.clients, c.connID)
		}
	}
	online := len(h.hosts)
	h.mu.Unlock()

	for _, c := range offlineClients {
		_ = c.peer.SendJSON(map[string]any{"type": "host-offline", "error": "桌面端已离线或网络断开"})
		c.peer.Close(1013, "host offline")
	}
	if rec != nil {
		h.logf("宿主离线 deviceId=%s 剩余在线=%d", clip(rec.deviceID, 8), online)
	}
}

// ---------- mobile ----------

func (h *Hub) handleMobile(w http.ResponseWriter, r *http.Request) {
	peer, ok := h.accept(w, r)
	if !ok {
		return
	}
	ctx := r.Context()

	var cl *client
	openTimer := time.AfterFunc(10*time.Second, func() {
		h.mu.Lock()
		none := cl == nil
		h.mu.Unlock()
		if none {
			peer.Close(4001, "connect-host timeout")
		}
	})
	defer openTimer.Stop()

	for {
		_, data, err := peer.Read(ctx)
		if err != nil {
			break
		}
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil || msg == nil {
			continue
		}
		msgType, _ := msg["type"].(string)

		if cl == nil {
			if msgType != "connect-host" {
				continue
			}
			deviceID := asString(msg["deviceId"])
			h.mu.Lock()
			host := h.hosts[deviceID]
			var hostPeer *Peer
			if host != nil {
				hostPeer = host.peer
			}
			h.mu.Unlock()

			if hostPeer == nil {
				_ = peer.SendJSON(map[string]any{
					"type":  "host-offline",
					"error": "桌面端当前不在线，请先打开电脑上的 Compere 并确认中继已连接",
				})
				peer.Close(4404, "host offline")
				return
			}

			openTimer.Stop()
			connID := newUUID()
			cl = &client{
				connID:   connID,
				deviceID: deviceID,
				host:     host,
				peer:     peer,
				pending:  make(map[string]*mobileRPC),
			}
			h.mu.Lock()
			h.clients[connID] = cl
			host.clients[connID] = cl
			h.mu.Unlock()

			if err := hostPeer.SendJSON(map[string]any{"type": "tun-open", "connId": connID}); err != nil {
				h.mu.Lock()
				h.removeClientLocked(cl)
				h.mu.Unlock()
				peer.Close(1013, "host unreachable")
				return
			}
			continue
		}

		if cl.closed {
			continue
		}

		h.mu.Lock()
		hostPeer := cl.host.peer
		h.mu.Unlock()
		pending := h.registerMobileRPC(cl, msg)

		if err := hostPeer.SendJSON(map[string]any{
			"type": "tun-msg", "connId": cl.connID, "data": msg,
		}); err != nil {
			h.removeMobileRPC(cl, pending)
			h.mu.Lock()
			h.removeClientLocked(cl)
			h.mu.Unlock()
			peer.Close(1013, "forward error")
			return
		}
	}

	// 移动连接结束：通知宿主关闭该隧道。
	h.mu.Lock()
	var hostPeer *Peer
	var connID string
	if cl != nil && !cl.closed {
		connID = cl.connID
		if cl.host != nil {
			hostPeer = cl.host.peer
		}
		h.removeClientLocked(cl)
	}
	h.mu.Unlock()
	if hostPeer != nil {
		_ = hostPeer.SendJSON(map[string]any{"type": "tun-close", "connId": connID})
	}
}

// removeClientLocked 从全局与宿主注册表移除客户端并标记关闭；返回其 peer（调用方在锁外关闭）。
func (h *Hub) removeClientLocked(c *client) *Peer {
	if c == nil || c.closed {
		return nil
	}
	c.closed = true
	c.pending = nil
	delete(h.clients, c.connID)
	if c.host != nil {
		delete(c.host.clients, c.connID)
	}
	return c.peer
}

// ---------- helpers ----------

func safeEqual(a, b string) bool {
	ab := []byte(a)
	bb := []byte(b)
	if len(ab) != len(bb) {
		return false
	}
	return subtle.ConstantTimeCompare(ab, bb) == 1
}

func asString(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case nil:
		return ""
	default:
		b, err := json.Marshal(t)
		if err != nil {
			return ""
		}
		return strings.Trim(string(b), `"`)
	}
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func nowMs() int64 { return time.Now().UnixMilli() }

func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return hex.EncodeToString(b[:])
	}
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // variant 10
	return hex.EncodeToString(b[0:4]) + "-" +
		hex.EncodeToString(b[4:6]) + "-" +
		hex.EncodeToString(b[6:8]) + "-" +
		hex.EncodeToString(b[8:10]) + "-" +
		hex.EncodeToString(b[10:16])
}
