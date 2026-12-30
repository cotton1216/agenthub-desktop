package mobilehost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyiacp"
	"github.com/cotton1216/compere-desktop/hub-go/internal/ruyimcp"
)

// ACPClient is the small subset of ruyiacp.Client used by mobile turns.
type ACPClient interface {
	ResumeSession(ctx context.Context, sessionID, workdir string, servers []ruyimcp.ServerConfig) (json.RawMessage, error)
	NewSession(ctx context.Context, workdir string, servers []ruyimcp.ServerConfig) (json.RawMessage, error)
	Prompt(ctx context.Context, sessionID, text string) (json.RawMessage, error)
	OnNotification(func(ruyiacp.Notification)) func()
	CloseSession(ctx context.Context, sessionID string) error
	Close() error
}

// ACPFactory creates one dsh ACP process per turn.
type ACPFactory func(ctx context.Context, workdir string) (ACPClient, error)

// MCPBroker returns the current enterprise MCP configuration for a session.
type MCPBroker interface {
	ACPServers(ctx context.Context) ([]ruyimcp.ServerConfig, error)
}

// TurnResult contains the normalized assistant output and tool audit data.
type TurnResult struct {
	SessionID  string   `json:"sessionId"`
	Text       string   `json:"text"`
	ToolCalls  []string `json:"toolCalls"`
	StopReason string   `json:"stopReason,omitempty"`
}

// RuyiService executes mobile Ruyi turns through dsh ACP with enterprise MCP.
type RuyiService struct {
	Broker  MCPBroker
	NewACP  ACPFactory
	Timeout time.Duration

	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

// NewRuyiService wires the real broker and dsh process factory.
func NewRuyiService(ruyiHome, cacheDir string) (*RuyiService, error) {
	broker, err := ruyimcp.New(ruyimcp.Config{RuyiHome: ruyiHome})
	if err != nil {
		return nil, err
	}
	factory := func(ctx context.Context, workdir string) (ACPClient, error) {
		return ruyiacp.NewClient(ctx, ruyiacp.Config{
			RuyiHome: ruyiHome,
			Workdir:  workdir,
			CacheDir: cacheDir,
		})
	}
	return &RuyiService{
		Broker:  broker,
		NewACP:  factory,
		Timeout: 10 * time.Minute,
		cancels: map[string]context.CancelFunc{},
	}, nil
}

// Run resumes or creates a Ruyi ACP session and runs one prompt.
func (s *RuyiService) Run(parent context.Context, sessionID, externalID, workdir, text string, create bool) (*TurnResult, error) {
	if s == nil || s.Broker == nil || s.NewACP == nil {
		return nil, errors.New("如意 ACP 服务未配置")
	}
	if strings.TrimSpace(text) == "" {
		return nil, errors.New("消息内容不能为空")
	}
	if externalID == "" {
		externalID = sessionID
	}
	workdir = ensureExistingWorkdir(workdir)

	ctx, cancel := context.WithTimeout(context.Background(), s.timeout())
	defer cancel()
	s.registerCancel(sessionID, cancel)
	defer s.unregisterCancel(sessionID, cancel)
	if parent != nil {
		go func() {
			select {
			case <-parent.Done():
				cancel()
			case <-ctx.Done():
			}
		}()
	}

	servers, err := s.Broker.ACPServers(ctx)
	if err != nil {
		return nil, fmt.Errorf("读取如意企业 MCP 配置失败: %w", err)
	}
	client, err := s.NewACP(ctx, workdir)
	if err != nil {
		return nil, fmt.Errorf("启动如意 ACP 失败: %w", err)
	}
	defer func() { _ = client.Close() }()

	collector := newEventCollector()
	unsubscribe := client.OnNotification(collector.handle)
	defer unsubscribe()

	actualSessionID := externalID
	if create || externalID == "" || strings.HasPrefix(externalID, "auto:") {
		created, err := client.NewSession(ctx, workdir, servers)
		if err != nil {
			return nil, fmt.Errorf("如意 session/new 失败: %w", err)
		}
		actualSessionID = ruyiacp.SessionID(created)
		if actualSessionID == "" {
			return nil, errors.New("如意 session/new 未返回 sessionId")
		}
	} else {
		if _, err := client.ResumeSession(ctx, externalID, workdir, servers); err != nil {
			// A legacy/ephemeral ID may no longer exist in dsh. Create a new
			// ACP session rather than silently dropping the mobile message.
			created, createErr := client.NewSession(ctx, workdir, servers)
			if createErr != nil {
				return nil, fmt.Errorf("如意 session/resume 失败: %w; session/new 回退也失败: %v", err, createErr)
			}
			actualSessionID = ruyiacp.SessionID(created)
			if actualSessionID == "" {
				return nil, errors.New("如意 session/new 回退未返回 sessionId")
			}
		}
	}

	promptResult, err := client.Prompt(ctx, actualSessionID, text)
	if err != nil {
		return nil, fmt.Errorf("如意 session/prompt 失败: %w", err)
	}
	result := collector.result()
	result.SessionID = actualSessionID
	var decoded struct {
		StopReason string `json:"stopReason"`
	}
	_ = json.Unmarshal(promptResult, &decoded)
	result.StopReason = decoded.StopReason
	if strings.TrimSpace(result.Text) == "" && len(result.ToolCalls) > 0 {
		result.Text = "已完成企业 MCP 工具调用：" + strings.Join(uniqueStrings(result.ToolCalls), "、")
	}
	if strings.TrimSpace(result.Text) == "" {
		result.Text = "如意已完成本次请求，但没有返回文本内容。"
	}

	closeCtx, closeCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer closeCancel()
	_ = client.CloseSession(closeCtx, actualSessionID)
	return result, nil
}

// CreateSession starts a short-lived ACP process and creates a dsh session.
func (s *RuyiService) CreateSession(ctx context.Context, workdir string) (string, error) {
	if s == nil || s.Broker == nil || s.NewACP == nil {
		return "", errors.New("如意 ACP 服务未配置")
	}
	workdir = ensureExistingWorkdir(workdir)
	servers, err := s.Broker.ACPServers(ctx)
	if err != nil {
		return "", fmt.Errorf("读取如意企业 MCP 配置失败: %w", err)
	}
	client, err := s.NewACP(ctx, workdir)
	if err != nil {
		return "", fmt.Errorf("启动如意 ACP 失败: %w", err)
	}
	defer func() { _ = client.Close() }()
	result, err := client.NewSession(ctx, workdir, servers)
	if err != nil {
		return "", fmt.Errorf("如意 session/new 失败: %w", err)
	}
	sessionID := ruyiacp.SessionID(result)
	if sessionID == "" {
		return "", errors.New("如意 session/new 未返回 sessionId")
	}
	closeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = client.CloseSession(closeCtx, sessionID)
	return sessionID, nil
}

// Cancel requests interruption for an active mobile turn.
func (s *RuyiService) Cancel(sessionID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	cancel, ok := s.cancels[sessionID]
	if ok {
		cancel()
	}
	return ok
}

func (s *RuyiService) timeout() time.Duration {
	if s.Timeout > 0 {
		return s.Timeout
	}
	return 10 * time.Minute
}

func (s *RuyiService) registerCancel(id string, cancel context.CancelFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if old, ok := s.cancels[id]; ok {
		old()
	}
	s.cancels[id] = cancel
}

func (s *RuyiService) unregisterCancel(id string, cancel context.CancelFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if current, ok := s.cancels[id]; ok && fmt.Sprintf("%p", current) == fmt.Sprintf("%p", cancel) {
		delete(s.cancels, id)
	}
}

type eventCollector struct {
	mu        sync.Mutex
	text      strings.Builder
	thought   strings.Builder
	tools     []string
	toolOrder map[string]string
}

func newEventCollector() *eventCollector {
	return &eventCollector{toolOrder: map[string]string{}}
}

func (c *eventCollector) handle(n ruyiacp.Notification) {
	if n.Method != "session/update" {
		return
	}
	var params struct {
		SessionID string `json:"sessionId"`
		Update    struct {
			SessionUpdate string          `json:"sessionUpdate"`
			ToolCallID    string          `json:"toolCallId"`
			Title         string          `json:"title"`
			Status        string          `json:"status"`
			Content       json.RawMessage `json:"content"`
		} `json:"update"`
	}
	if err := json.Unmarshal(n.Params, &params); err != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	u := params.Update
	switch u.SessionUpdate {
	case "agent_message_chunk":
		c.text.WriteString(extractTextContent(u.Content))
	case "agent_thought_chunk":
		c.thought.WriteString(extractTextContent(u.Content))
	case "tool_call":
		title := firstNonEmptyString(u.Title, u.ToolCallID, "tool")
		c.toolOrder[u.ToolCallID] = title
		c.tools = append(c.tools, title)
	case "tool_call_update":
		if title, ok := c.toolOrder[u.ToolCallID]; ok && u.Status == "completed" {
			_ = title
		}
	}
}

func (c *eventCollector) result() *TurnResult {
	c.mu.Lock()
	defer c.mu.Unlock()
	return &TurnResult{Text: strings.TrimSpace(c.text.String()), ToolCalls: uniqueStrings(c.tools)}
}

func extractTextContent(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var obj struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &obj); err == nil && obj.Text != "" {
		return obj.Text
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &blocks); err == nil {
		var b strings.Builder
		for _, block := range blocks {
			if block.Text != "" {
				b.WriteString(block.Text)
			}
		}
		return b.String()
	}
	return ""
}

func uniqueStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func userHome() (string, error) {
	return os.UserHomeDir()
}

func ensureExistingWorkdir(workdir string) string {
	if strings.TrimSpace(workdir) != "" {
		if info, err := os.Stat(workdir); err == nil && info.IsDir() {
			return workdir
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return workdir
	}
	return home
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
