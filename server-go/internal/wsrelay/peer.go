package wsrelay

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// errPeerClosed 在 peer 已主动关闭后发送时返回。
var errPeerClosed = errors.New("wsrelay: peer closed")

// Peer 包装一条 WebSocket 连接，串行化所有写帧（coder 连接支持并发读，
// 但隧道可能从多个 goroutine 向同一 peer 写，这里加写锁保证帧不交错）。
type Peer struct {
	conn    *websocket.Conn
	writeMu sync.Mutex
	closed  bool
}

func newPeer(conn *websocket.Conn) *Peer {
	return &Peer{conn: conn}
}

// SendJSON 序列化并发送一条文本 JSON 帧。
func (p *Peer) SendJSON(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	if p.closed {
		return errPeerClosed
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return p.conn.Write(ctx, websocket.MessageText, b)
}

// Read 阻塞读取一帧（文本/二进制）。
func (p *Peer) Read(ctx context.Context) (websocket.MessageType, []byte, error) {
	return p.conn.Read(ctx)
}

// Close 立即标记关闭并异步发送 close 帧（对齐 Node peer.close：只写帧、不阻塞等待握手，
// 避免顶替/离线清理时因对端不读而卡住后续连接；close 帧仍会携带 4009/1013/4404 等状态码）。
func (p *Peer) Close(code websocket.StatusCode, reason string) {
	p.writeMu.Lock()
	if p.closed {
		p.writeMu.Unlock()
		return
	}
	p.closed = true
	conn := p.conn
	p.writeMu.Unlock()

	go func() {
		p.writeMu.Lock()
		defer p.writeMu.Unlock()
		_ = conn.Close(code, reason)
	}()
}

// Terminate 立即销毁连接，不发送 close 帧（对齐 Node terminate()，对端收到 1006）。
func (p *Peer) Terminate() {
	p.writeMu.Lock()
	p.closed = true
	p.writeMu.Unlock()
	_ = p.conn.CloseNow()
}
