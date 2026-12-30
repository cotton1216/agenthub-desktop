// Package codexadapter 是 Codex app-server JSON-RPC 客户端的 Go 适配层。
//
// 本包只负责 Hub 自己 spawn 的 app-server 进程/流：initialize、thread/resume、
// thread/fork、turn/start、turn/interrupt、thread/unsubscribe 和 archive。
// 不接管 ChatGPT 桌面端已经持有的 app-server 进程，也不强制删除外部锁文件。
package codexadapter

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const defaultCallTimeout = 60 * time.Second

// RPCError 是 JSON-RPC error 对象。
type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return "codex app-server rpc error"
	}
	return fmt.Sprintf("codex app-server error %d: %s", e.Code, e.Message)
}

// Notification 是 app-server 主动推送的通知。
type Notification struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type wireMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      *int64          `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type pendingCall struct {
	ch chan *wireMessage
}

// Client 是一个 Codex app-server JSON-RPC 连接。
type Client struct {
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr io.Reader
	closer io.Closer

	writeMu sync.Mutex
	nextID  int64

	pendingMu sync.Mutex
	pending   map[int64]*pendingCall

	listenerMu sync.RWMutex
	listeners  map[int64]func(Notification)
	nextListen int64

	closeOnce sync.Once
	closed    chan struct{}

	stderrMu   sync.Mutex
	stderrTail bytes.Buffer
}

// NewStreamClient 用任意双向流构造客户端，主要用于测试和未来的隧道传输。
func NewStreamClient(stdin io.WriteCloser, stdout io.ReadCloser, stderr io.Reader, closer io.Closer) *Client {
	c := &Client{
		stdin:     stdin,
		stdout:    stdout,
		stderr:    stderr,
		closer:    closer,
		pending:   make(map[int64]*pendingCall),
		listeners: make(map[int64]func(Notification)),
		closed:    make(chan struct{}),
	}
	if stderr == nil {
		c.stderr = strings.NewReader("")
	}
	return c
}

// NewProcessClient 创建 codex app-server 子进程客户端；调用 Start 后才会启动。
func NewProcessClient(bin string, args []string, cwd string, env []string) (*Client, error) {
	return NewCommandProcessClient(bin, append([]string{"app-server"}, args...), cwd, env)
}

// NewCommandProcessClient 创建任意 newline-delimited JSON-RPC stdio 子进程客户端。
// 目前也用于如意 dsh ACP 进程；Codex 专属握手仍由 Initialize 完成。
func NewCommandProcessClient(bin string, args []string, cwd string, env []string) (*Client, error) {
	if bin == "" {
		return nil, errors.New("binary path is empty")
	}
	cmd := exec.Command(bin, args...)
	if cwd != "" {
		cmd.Dir = cwd
	}
	if len(env) > 0 {
		cmd.Env = env
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		return nil, err
	}
	return &Client{
		stdin:     stdin,
		stdout:    stdout,
		stderr:    stderr,
		closer:    &processCloser{cmd: cmd},
		pending:   make(map[int64]*pendingCall),
		listeners: make(map[int64]func(Notification)),
		closed:    make(chan struct{}),
	}, nil
}

type processCloser struct {
	cmd *exec.Cmd
}

func (p *processCloser) Close() error {
	if p.cmd.Process == nil {
		return nil
	}
	_ = p.cmd.Process.Kill()
	_, _ = p.cmd.Process.Wait()
	return nil
}

// Start 启动进程（如适用）、读取 stdout/stderr 并分发消息。
func (c *Client) Start() error {
	if pc, ok := c.closer.(*processCloser); ok && pc.cmd.Process == nil {
		if err := pc.cmd.Start(); err != nil {
			return err
		}
	}
	go c.readStdout()
	go c.drainStderr()
	return nil
}

// Initialize 执行 Codex app-server JSON-RPC 握手并发送 initialized 通知。
func (c *Client) Initialize(ctx context.Context) error {
	_, err := c.Call(ctx, "initialize", map[string]any{
		"clientInfo": map[string]string{
			"name":    "compere-hub-go",
			"title":   "Compere Go Hub",
			"version": "0.1.0",
		},
	}, defaultCallTimeout)
	if err != nil {
		return err
	}
	return c.Notify(ctx, "initialized", map[string]any{})
}

// InitializeACP 执行 ACP v1 握手。dsh-acp 不要求 initialized 通知，保持与旧 Node 客户端一致。
func (c *Client) InitializeACP(ctx context.Context) error {
	_, err := c.Call(ctx, "initialize", map[string]any{
		"protocolVersion": 1,
		"clientInfo": map[string]string{
			"name":    "compere-hub-go",
			"title":   "Compere Go Hub",
			"version": "0.1.0",
		},
		"clientCapabilities": map[string]any{
			"fs":       map[string]bool{"readTextFile": false, "writeTextFile": false},
			"terminal": false,
		},
	}, 30*time.Second)
	return err
}

// Call 发起 JSON-RPC 请求并等待 result。
func (c *Client) Call(ctx context.Context, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	if timeout <= 0 {
		timeout = defaultCallTimeout
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	id := c.nextRequestID()
	ch := make(chan *wireMessage, 1)
	c.pendingMu.Lock()
	if c.isClosedLocked() {
		c.pendingMu.Unlock()
		return nil, ErrClosed
	}
	c.pending[id] = &pendingCall{ch: ch}
	c.pendingMu.Unlock()
	defer c.deletePending(id)

	req := wireMessage{JSONRPC: "2.0", ID: &id, Method: method, Params: mustJSONRaw(params)}
	if err := c.write(req); err != nil {
		return nil, err
	}

	select {
	case msg := <-ch:
		if msg.Error != nil {
			return nil, msg.Error
		}
		return msg.Result, nil
	case <-callCtx.Done():
		return nil, callCtx.Err()
	case <-c.closed:
		return nil, ErrClosed
	}
}

// Notify 发送无 ID 的 JSON-RPC 通知。
func (c *Client) Notify(_ context.Context, method string, params any) error {
	return c.write(wireMessage{JSONRPC: "2.0", Method: method, Params: mustJSONRaw(params)})
}

// OnNotification 注册通知监听器，返回取消订阅函数。
func (c *Client) OnNotification(fn func(Notification)) func() {
	c.listenerMu.Lock()
	id := c.nextListen
	c.nextListen++
	c.listeners[id] = fn
	c.listenerMu.Unlock()
	return func() {
		c.listenerMu.Lock()
		delete(c.listeners, id)
		c.listenerMu.Unlock()
	}
}

// Close 关闭连接和由本客户端 spawn 的进程。
func (c *Client) Close() error {
	c.closeOnce.Do(func() {
		close(c.closed)
		c.rejectAllPending(ErrClosed)
		_ = c.stdin.Close()
		if c.closer != nil {
			_ = c.closer.Close()
		}
	})
	return nil
}

// StderrTail 返回最近的 stderr 摘要，仅用于错误信息，不记录完整环境。
func (c *Client) StderrTail() string {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	return c.stderrTail.String()
}

func (c *Client) nextRequestID() int64 {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	c.nextID++
	return c.nextID
}

func (c *Client) write(msg wireMessage) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.isClosedLocked() {
		return ErrClosed
	}
	if _, err := c.stdin.Write(b); err != nil {
		return err
	}
	return nil
}

func (c *Client) readStdout() {
	scanner := bufio.NewScanner(c.stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var msg wireMessage
		if err := json.Unmarshal(line, &msg); err != nil {
			continue
		}
		c.handleMessage(msg)
	}
	_ = scanner.Err()
	c.Close()
}

func (c *Client) handleMessage(msg wireMessage) {
	if msg.ID != nil {
		if msg.Method != "" {
			// app-server 主动请求（例如审批）：当前 Hub 以 never approval 运行，明确回方法不存在。
			id := *msg.ID
			_ = c.write(wireMessage{JSONRPC: "2.0", ID: &id, Error: &RPCError{Code: -32601, Message: "Compere Go Hub does not handle server request: " + msg.Method}})
			return
		}
		c.pendingMu.Lock()
		pending := c.pending[*msg.ID]
		if pending != nil {
			delete(c.pending, *msg.ID)
		}
		c.pendingMu.Unlock()
		if pending != nil {
			pending.ch <- &msg
		}
		return
	}
	if msg.Method == "" {
		return
	}
	n := Notification{Method: msg.Method, Params: msg.Params}
	c.listenerMu.RLock()
	listeners := make([]func(Notification), 0, len(c.listeners))
	for _, fn := range c.listeners {
		listeners = append(listeners, fn)
	}
	c.listenerMu.RUnlock()
	for _, fn := range listeners {
		fn(n)
	}
}

func (c *Client) drainStderr() {
	_, _ = io.Copy(&stderrWriter{client: c}, c.stderr)
}

type stderrWriter struct{ client *Client }

func (w *stderrWriter) Write(p []byte) (int, error) {
	w.client.stderrMu.Lock()
	defer w.client.stderrMu.Unlock()
	w.client.stderrTail.Write(p)
	if w.client.stderrTail.Len() > 8192 {
		b := w.client.stderrTail.Bytes()
		w.client.stderrTail.Reset()
		w.client.stderrTail.Write(b[len(b)-4096:])
	}
	return len(p), nil
}

func (c *Client) deletePending(id int64) {
	c.pendingMu.Lock()
	delete(c.pending, id)
	c.pendingMu.Unlock()
}

func (c *Client) rejectAllPending(err error) {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()
	for id, p := range c.pending {
		p.ch <- &wireMessage{Error: &RPCError{Code: -32000, Message: err.Error()}}
		delete(c.pending, id)
	}
}

func (c *Client) isClosedLocked() bool {
	select {
	case <-c.closed:
		return true
	default:
		return false
	}
}

var ErrClosed = errors.New("codex app-server client closed")

func mustJSONRaw(v any) json.RawMessage {
	if v == nil {
		return json.RawMessage(`{}`)
	}
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return b
}
