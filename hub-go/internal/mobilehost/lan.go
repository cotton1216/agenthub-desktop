package mobilehost

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

// LANServer serves the same mobile protocol directly on the trusted LAN.
// It is intentionally separate from the outbound relay client so the two
// transports can be enabled independently during migration.
type LANServer struct {
	Service *Service
	Logger  *log.Logger
}

// NewLANServer creates a LAN WebSocket server.
func NewLANServer(service *Service, logger *log.Logger) *LANServer {
	if logger == nil {
		logger = log.Default()
	}
	return &LANServer{Service: service, Logger: logger}
}

// Handler returns the HTTP handler for /ws and /healthz.
func (s *LANServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"service":"compere-hub-go-mobile-lan"}`))
	})
	mux.HandleFunc("/ws", s.handleWS)
	return mux
}

// Run listens until ctx is canceled.
func (s *LANServer) Run(ctx context.Context, addr string) error {
	server := &http.Server{
		Addr:              addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()
	s.Logger.Printf("手机局域网 WS 监听 ws://%s/ws", addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (s *LANServer) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Native shells and local H5 pages can have different browser origins;
		// authentication remains bearer-token/pair-code based.
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "shutdown")
	conn.SetReadLimit(8 << 20)

	send := func(v any) error {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		return conn.Write(ctx, websocket.MessageText, mustJSON(v))
	}
	tunnel := newTunnel(s.Service, "lan-"+r.RemoteAddr, send, func() {
		_ = conn.Close(websocket.StatusNormalClosure, "closed")
	})
	tunnel.startAuthTimer()

	readCtx, cancel := context.WithCancel(r.Context())
	defer cancel()
	for {
		_, data, err := conn.Read(readCtx)
		if err != nil {
			return
		}
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil {
			_ = send(map[string]any{"type": "error", "error": "消息不是合法 JSON"})
			continue
		}
		tunnel.handleIncoming(msg)
	}
}
