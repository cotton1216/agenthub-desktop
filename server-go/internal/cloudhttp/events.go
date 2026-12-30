package cloudhttp

import (
	"encoding/json"
	"sync"
	"time"
)

// sseClient 是一个 SSE 订阅连接；hub 只向其 ch 投递已编码帧，
// 真正写 ResponseWriter 的只有该连接的 handler goroutine，避免并发写。
type sseClient struct {
	account string
	ch      chan []byte
	done    chan struct{}
	closed  bool
}

// Hub 是账号维度的进程内 SSE 事件枢纽（单进程部署，无需外部 pub/sub）。
type Hub struct {
	mu        sync.Mutex
	clients   map[string]map[*sseClient]struct{}
	heartbeat time.Duration
	closed    chan struct{}
	closeOnce sync.Once
}

// NewHub 创建事件枢纽，heartbeat 为心跳间隔（默认 25s）。
func NewHub(heartbeat time.Duration) *Hub {
	if heartbeat <= 0 {
		heartbeat = 25 * time.Second
	}
	return &Hub{
		clients:   make(map[string]map[*sseClient]struct{}),
		heartbeat: heartbeat,
		closed:    make(chan struct{}),
	}
}

// Heartbeat 返回心跳间隔。
func (h *Hub) Heartbeat() time.Duration { return h.heartbeat }

// Subscribe 订阅某账号的事件；返回的 client 由 handler 负责 Unsubscribe。
func (h *Hub) Subscribe(account string) *sseClient {
	c := &sseClient{
		account: account,
		ch:      make(chan []byte, 256),
		done:    make(chan struct{}),
	}
	h.mu.Lock()
	set := h.clients[account]
	if set == nil {
		set = make(map[*sseClient]struct{})
		h.clients[account] = set
	}
	set[c] = struct{}{}
	h.mu.Unlock()
	return c
}

// Unsubscribe 移除连接并关闭其 done 信号。
func (h *Hub) Unsubscribe(c *sseClient) {
	if c == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if set := h.clients[c.account]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.clients, c.account)
		}
	}
	if !c.closed {
		c.closed = true
		close(c.done)
	}
}

// Publish 向某账号所有在线连接广播一帧 sync 事件；返回投递尝试数。
// 事件只含类型/时间/计数，绝不含消息正文、令牌或密钥。
func (h *Hub) Publish(account string, event map[string]any) int {
	if account == "" {
		return 0
	}
	payload, err := json.Marshal(event)
	if err != nil {
		return 0
	}
	frame := []byte("event: sync\ndata: " + string(payload) + "\n\n")

	h.mu.Lock()
	set := h.clients[account]
	clients := make([]*sseClient, 0, len(set))
	for c := range set {
		clients = append(clients, c)
	}
	h.mu.Unlock()

	delivered := 0
	for _, c := range clients {
		// 非阻塞投递：慢客户端丢弃事件帧，客户端会用 /changes 轮询兜底。
		select {
		case c.ch <- frame:
			delivered++
		case <-c.done:
		default:
		}
	}
	return delivered
}

// Count 返回某账号当前连接数。
func (h *Hub) Count(account string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients[account])
}

// TotalConnections 返回全部账号连接数。
func (h *Hub) TotalConnections() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, set := range h.clients {
		n += len(set)
	}
	return n
}

// CloseAll 关闭全部 SSE 连接（优雅停机，避免 server.Close 被长连接挂住）。
func (h *Hub) CloseAll() {
	h.closeOnce.Do(func() { close(h.closed) })
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, set := range h.clients {
		for c := range set {
			if !c.closed {
				c.closed = true
				close(c.done)
			}
		}
	}
	h.clients = make(map[string]map[*sseClient]struct{})
}
