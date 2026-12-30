package mobilehost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	relayHeartbeat    = 20 * time.Second
	relayIdleTimeout  = 75 * time.Second
	tunnelAuthTimeout = 12 * time.Second
)

// Host is the outbound relay client and mobile tunnel multiplexer.
type Host struct {
	Service    *Service
	Access     *AccessConfig
	RelayURL   string
	RelayKey   string
	Logger     *log.Logger
	HTTPClient *http.Client

	runMu sync.Mutex
	stop  bool

	tunnelsMu sync.Mutex
	tunnels   map[string]*Tunnel
}

// NewHost creates a relay host using access-store credentials.
func NewHost(service *Service, access *AccessConfig, relayURL, relayKey string) *Host {
	if strings.TrimSpace(relayURL) == "" && access != nil {
		relayURL = access.RelayURL
	}
	if strings.TrimSpace(relayKey) == "" && access != nil {
		relayKey = access.RelayKey
	}
	return &Host{
		Service:    service,
		Access:     access,
		RelayURL:   relayURL,
		RelayKey:   relayKey,
		Logger:     log.Default(),
		HTTPClient: http.DefaultClient,
		tunnels:    map[string]*Tunnel{},
	}
}

// Run connects, reconnects with backoff, and stops permanently on 4009.
func (h *Host) Run(ctx context.Context) error {
	if h.Access == nil || h.Service == nil {
		return errors.New("mobile host 缺少 access/service")
	}
	if strings.TrimSpace(h.RelayURL) == "" {
		return errors.New("未配置 relayUrl")
	}
	backoff := time.Second
	for {
		h.runMu.Lock()
		stopped := h.stop
		h.runMu.Unlock()
		if stopped || ctx.Err() != nil {
			return nil
		}
		err := h.runOnce(ctx)
		if ctx.Err() != nil {
			return nil
		}
		var closeErr websocket.CloseError
		if errors.As(err, &closeErr) && (closeErr.Code == 4009 || closeErr.Code == websocket.StatusPolicyViolation) {
			h.logf("中继返回 4009：当前设备已被另一实例接管，停止自动重连")
			return nil
		}
		h.closeAllTunnels()
		h.logf("中继连接断开：%v；%s 后重连", err, backoff)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		if backoff < 20*time.Second {
			backoff *= 2
			if backoff > 20*time.Second {
				backoff = 20 * time.Second
			}
		}
	}
}

// Stop requests a permanent stop.
func (h *Host) Stop() {
	h.runMu.Lock()
	h.stop = true
	h.runMu.Unlock()
	h.closeAllTunnels()
}

func (h *Host) runOnce(parent context.Context) error {
	dialCtx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(dialCtx, h.RelayURL, &websocket.DialOptions{
		HTTPClient: h.HTTPClient,
		HTTPHeader: http.Header{"User-Agent": []string{"Compere-Go-Hub/0.1"}},
	})
	if err != nil {
		return err
	}
	defer conn.Close(websocket.StatusNormalClosure, "shutdown")
	conn.SetReadLimit(8 << 20)

	auth := map[string]any{
		"type":     "host-auth",
		"deviceId": h.Access.DeviceID,
		"secret":   h.Access.DeviceSecret,
		"key":      h.RelayKey,
		"name":     "Compere-Go-Hub",
	}
	if err := writeJSON(conn, auth); err != nil {
		return err
	}

	readCtx, readCancel := context.WithCancel(parent)
	defer readCancel()
	lastInbound := time.Now()
	heartbeat := time.NewTicker(relayHeartbeat)
	defer heartbeat.Stop()
	go func() {
		for {
			select {
			case <-readCtx.Done():
				return
			case <-heartbeat.C:
				if time.Since(lastInbound) > relayIdleTimeout {
					_ = conn.Close(websocket.StatusGoingAway, "heartbeat timeout")
					return
				}
				_ = writeJSON(conn, map[string]any{"type": "ping", "t": time.Now().UnixMilli()})
			}
		}
	}()

	for {
		_, data, err := conn.Read(readCtx)
		if err != nil {
			return err
		}
		lastInbound = time.Now()
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		msgType, _ := msg["type"].(string)
		switch msgType {
		case "pong":
			continue
		case "host-auth-ok":
			h.logf("中继宿主鉴权成功 deviceId=%s", clipID(h.Access.DeviceID))
		case "host-auth-error":
			return fmt.Errorf("中继鉴权失败: %v", msg["error"])
		case "tun-open":
			connID, _ := msg["connId"].(string)
			if connID != "" {
				h.openTunnel(conn, connID)
			}
		case "tun-msg":
			connID, _ := msg["connId"].(string)
			h.tunnelsMu.Lock()
			tunnel := h.tunnels[connID]
			h.tunnelsMu.Unlock()
			if tunnel == nil {
				_ = writeJSON(conn, map[string]any{"type": "tun-close", "connId": connID})
				continue
			}
			tunnel.handleIncoming(msg["data"])
		case "tun-close":
			connID, _ := msg["connId"].(string)
			h.closeTunnel(connID)
		case "ping":
			_ = writeJSON(conn, map[string]any{"type": "pong", "t": msg["t"]})
		default:
			// Ignore unknown relay control frames for forward compatibility.
		}
	}
}

func (h *Host) openTunnel(conn *websocket.Conn, connID string) {
	h.tunnelsMu.Lock()
	if _, exists := h.tunnels[connID]; exists {
		h.tunnelsMu.Unlock()
		return
	}
	tunnel := newTunnel(h.Service, connID, func(payload any) error {
		return writeJSON(conn, map[string]any{"type": "tun-send", "connId": connID, "data": payload})
	}, func() { h.closeTunnel(connID) })
	h.tunnels[connID] = tunnel
	h.tunnelsMu.Unlock()
	tunnel.startAuthTimer()
}

func (h *Host) closeTunnel(connID string) {
	h.tunnelsMu.Lock()
	tunnel := h.tunnels[connID]
	delete(h.tunnels, connID)
	h.tunnelsMu.Unlock()
	if tunnel != nil {
		tunnel.close()
	}
}

func (h *Host) closeAllTunnels() {
	h.tunnelsMu.Lock()
	tunnels := h.tunnels
	h.tunnels = map[string]*Tunnel{}
	h.tunnelsMu.Unlock()
	for _, tunnel := range tunnels {
		tunnel.close()
	}
}

func (h *Host) logf(format string, args ...any) {
	if h.Logger != nil {
		h.Logger.Printf(format, args...)
	}
}

// Tunnel is one multiplexed mobile WebSocket session.
type Tunnel struct {
	Service    *Service
	ConnID     string
	send       func(any) error
	onClose    func()
	mu         sync.Mutex
	authed     bool
	deviceID   string
	deviceName string
	closed     bool
	authTimer  *time.Timer
}

func newTunnel(service *Service, connID string, send func(any) error, onClose func()) *Tunnel {
	return &Tunnel{Service: service, ConnID: connID, send: send, onClose: onClose}
}

func (t *Tunnel) startAuthTimer() {
	t.authTimer = time.AfterFunc(tunnelAuthTimeout, func() {
		t.mu.Lock()
		authed := t.authed
		t.mu.Unlock()
		if !authed {
			_ = t.send(map[string]any{"type": "auth-error", "error": "认证超时"})
			t.close()
		}
	})
}

func (t *Tunnel) close() {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	if t.authTimer != nil {
		t.authTimer.Stop()
	}
	onClose := t.onClose
	t.mu.Unlock()
	if onClose != nil {
		onClose()
	}
}

func (t *Tunnel) handleIncoming(raw any) {
	var msg map[string]any
	switch x := raw.(type) {
	case map[string]any:
		msg = x
	case string:
		if err := json.Unmarshal([]byte(x), &msg); err != nil {
			_ = t.send(map[string]any{"type": "error", "error": "消息不是合法 JSON"})
			return
		}
	default:
		return
	}
	if msg == nil {
		return
	}
	msgType, _ := msg["type"].(string)
	switch msgType {
	case "ping":
		_ = t.send(map[string]any{"type": "pong", "t": msg["t"], "serverTime": time.Now().UnixMilli()})
	case "pair":
		t.handlePair(msg)
	case "hello":
		t.handleHello(msg)
	case "resume":
		// The Go Host currently serves polled snapshots; no event replay is required.
	case "rpc":
		t.handleRPC(msg)
	default:
		// Ignore unknown mobile frames.
	}
}

func (t *Tunnel) handlePair(msg map[string]any) {
	code := stringParam(msg, "code")
	name := stringParam(msg, "name", "deviceName")
	token, device, err := t.Service.Access.PairWithCode(code, name)
	if err != nil {
		_ = t.send(map[string]any{"type": "auth-error", "error": err.Error()})
		return
	}
	t.setAuthed(device.ID, device.Name)
	_ = t.send(map[string]any{
		"type": "paired", "token": token, "mobileDeviceId": device.ID,
		"deviceId": t.Service.Access.DeviceID, "name": device.Name,
		"serverTime": time.Now().UnixMilli(),
	})
}

func (t *Tunnel) handleHello(msg map[string]any) {
	token := stringParam(msg, "token")
	device, err := t.Service.Access.Authenticate(token)
	if err != nil {
		_ = t.send(map[string]any{"type": "auth-error", "error": err.Error()})
		t.close()
		return
	}
	t.setAuthed(device.ID, device.Name)
	_ = t.send(map[string]any{
		"type": "hello-ok", "deviceId": t.Service.Access.DeviceID,
		"mobileDeviceId": device.ID, "deviceName": device.Name,
		"serverTime": time.Now().UnixMilli(),
	})
}

func (t *Tunnel) setAuthed(id, name string) {
	t.mu.Lock()
	t.authed = true
	t.deviceID = id
	t.deviceName = name
	if t.authTimer != nil {
		t.authTimer.Stop()
	}
	t.mu.Unlock()
}

func (t *Tunnel) handleRPC(msg map[string]any) {
	id := msg["id"]
	method, _ := msg["method"].(string)
	params, _ := msg["params"].(map[string]any)
	t.mu.Lock()
	authed := t.authed
	t.mu.Unlock()
	if !authed {
		_ = t.send(map[string]any{"type": "rpc-res", "id": id, "error": "未认证，请先完成配对或登录", "status": 401})
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		result, err := t.Service.Call(ctx, method, params)
		if err != nil {
			status := 500
			code := ""
			var rpcErr *RPCError
			if errors.As(err, &rpcErr) {
				code = fmt.Sprint(rpcErr.Code)
				switch {
				case rpcErr.Code == -32601:
					status = 501
				case rpcErr.Code == -32602:
					status = 400
				case rpcErr.Code == -32003 || rpcErr.Code == -32004:
					status = 502
				case rpcErr.Code == -32002:
					status = 501
				}
			}
			out := map[string]any{"type": "rpc-res", "id": id, "error": err.Error(), "status": status}
			if code != "" {
				out["code"] = code
			}
			_ = t.send(out)
			return
		}
		if result == nil {
			result = map[string]any{}
		}
		_ = t.send(map[string]any{"type": "rpc-res", "id": id, "data": result})
	}()
}

func writeJSON(conn *websocket.Conn, v any) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return conn.Write(ctx, websocket.MessageText, mustJSON(v))
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"type":"error","error":"marshal failed"}`)
	}
	return b
}

func clipID(s string) string {
	if len(s) <= 8 {
		return s
	}
	return s[:8]
}
