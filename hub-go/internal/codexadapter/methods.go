package codexadapter

import (
	"context"
	"encoding/json"
	"sync"
	"time"
)

// ThreadRef 是 thread/resume、thread/fork 返回中的线程引用。
type ThreadRef struct {
	ID    string `json:"id"`
	Title string `json:"title,omitempty"`
	Name  string `json:"name,omitempty"`
}

type threadResult struct {
	Thread ThreadRef `json:"thread"`
}

type turnStartResult struct {
	Turn struct {
		ID string `json:"id"`
	} `json:"turn"`
}

// ResumeThread 恢复指定 Codex 线程；excludeTurns 与旧 Node 行为保持一致，避免重复拉取历史。
func (c *Client) ResumeThread(ctx context.Context, threadID, workdir, model string) error {
	params := map[string]any{
		"threadId":       threadID,
		"cwd":            workdir,
		"excludeTurns":   true,
		"approvalPolicy": "never",
		"sandbox":        "workspace-write",
	}
	if model != "" {
		params["model"] = model
	}
	_, err := c.Call(ctx, "thread/resume", params, 60*time.Second)
	return err
}

// ForkThread 创建分支线程。ephemeral=true 时 Codex 不写持久线程目录；Hub 仍需自行审计。
func (c *Client) ForkThread(ctx context.Context, parentThreadID, workdir, title string, ephemeral bool) (string, error) {
	params := map[string]any{
		"threadId":       parentThreadID,
		"cwd":            workdir,
		"approvalPolicy": "never",
		"sandbox":        "workspace-write",
		"ephemeral":      ephemeral,
		"excludeTurns":   true,
	}
	raw, err := c.Call(ctx, "thread/fork", params, 60*time.Second)
	if err != nil {
		return "", err
	}
	var result threadResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return "", err
	}
	if result.Thread.ID == "" {
		return "", ErrMissingThreadID
	}
	if !ephemeral && title != "" {
		_ = c.SetThreadName(ctx, result.Thread.ID, title)
	}
	return result.Thread.ID, nil
}

// SetThreadName 设置 Codex 线程名称；失败不阻断执行。
func (c *Client) SetThreadName(ctx context.Context, threadID, name string) error {
	_, err := c.Call(ctx, "thread/name/set", map[string]any{
		"threadId": threadID,
		"name":     name,
	}, 15*time.Second)
	return err
}

// StartTurn 发起一轮用户输入，返回 turnId。
func (c *Client) StartTurn(ctx context.Context, threadID, workdir, prompt, model, effort string) (string, error) {
	params := map[string]any{
		"threadId":       threadID,
		"cwd":            workdir,
		"input":          []map[string]string{{"type": "text", "text": prompt}},
		"approvalPolicy": "never",
		"sandboxPolicy":  map[string]string{"type": "workspaceWrite"},
	}
	if model != "" {
		params["model"] = model
	}
	if effort != "" {
		params["effort"] = effort
	}
	raw, err := c.Call(ctx, "turn/start", params, 60*time.Second)
	if err != nil {
		return "", err
	}
	var result turnStartResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return "", err
	}
	if result.Turn.ID == "" {
		return "", ErrMissingTurnID
	}
	return result.Turn.ID, nil
}

// Interrupt 请求中断指定 turn。
func (c *Client) Interrupt(ctx context.Context, threadID, turnID string) error {
	_, err := c.Call(ctx, "turn/interrupt", map[string]any{
		"threadId": threadID,
		"turnId":   turnID,
	}, 5*time.Second)
	return err
}

// Unsubscribe 释放 Hub 客户端对线程的订阅，避免本进程持续持有写句柄。
func (c *Client) Unsubscribe(ctx context.Context, threadID string) error {
	_, err := c.Call(ctx, "thread/unsubscribe", map[string]any{"threadId": threadID}, 8*time.Second)
	return err
}

// Archive 归档分支线程；Hub 审计记录不受影响。
func (c *Client) Archive(ctx context.Context, threadID string) error {
	_, err := c.Call(ctx, "thread/archive", map[string]any{"threadId": threadID}, 15*time.Second)
	return err
}

type turnCompletion struct {
	ID           string
	Status       string
	ErrorMessage string
	Items        []struct {
		Type string
		Text string
	}
}

// RunTurn 启动 turn 并等待 turn/completed，返回 agentMessage 文本。
//
// 监听器必须在 turn/start 之前注册，避免极快完成的 turn/completed 通知丢失。
func (c *Client) RunTurn(ctx context.Context, threadID, workdir, prompt, model, effort string, timeout time.Duration) (string, error) {
	if timeout <= 0 {
		timeout = 10 * time.Minute
	}

	completions := make(chan turnCompletion, 16)
	var messagesMu sync.Mutex
	var messages []string
	var turnIDMu sync.RWMutex
	var expectedTurnID string

	off := c.OnNotification(func(n Notification) {
		if n.Method != "turn/completed" && n.Method != "item/completed" {
			return
		}
		var params struct {
			ThreadID string `json:"threadId"`
			Turn     *struct {
				ID     string `json:"id"`
				Status string `json:"status"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
				Items []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"items"`
			} `json:"turn"`
			Item *struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"item"`
		}
		if err := json.Unmarshal(n.Params, &params); err != nil {
			return
		}
		if params.ThreadID != "" && params.ThreadID != threadID {
			return
		}
		if n.Method == "item/completed" && params.Item != nil && params.Item.Type == "agentMessage" && params.Item.Text != "" {
			messagesMu.Lock()
			messages = append(messages, params.Item.Text)
			messagesMu.Unlock()
		}
		if n.Method == "turn/completed" && params.Turn != nil {
			turnIDMu.RLock()
			expected := expectedTurnID
			turnIDMu.RUnlock()
			if expected != "" && params.Turn.ID != expected {
				return
			}
			comp := turnCompletion{ID: params.Turn.ID, Status: params.Turn.Status}
			if params.Turn.Error != nil {
				comp.ErrorMessage = params.Turn.Error.Message
			}
			for _, item := range params.Turn.Items {
				comp.Items = append(comp.Items, struct {
					Type string
					Text string
				}{Type: item.Type, Text: item.Text})
			}
			select {
			case completions <- comp:
			default:
			}
		}
	})
	defer off()
	defer func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = c.Unsubscribe(cleanupCtx, threadID)
	}()

	turnID, err := c.StartTurn(ctx, threadID, workdir, prompt, model, effort)
	if err != nil {
		return "", err
	}
	turnIDMu.Lock()
	expectedTurnID = turnID
	turnIDMu.Unlock()

	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		select {
		case comp := <-completions:
			if comp.ID != "" && comp.ID != turnID {
				continue
			}
			if comp.Status != "" && comp.Status != "completed" {
				msg := "Codex turn 未完成：" + comp.Status
				if comp.ErrorMessage != "" {
					msg += "：" + comp.ErrorMessage
				}
				return "", &RPCError{Code: -32001, Message: msg}
			}
			text := ""
			for _, item := range comp.Items {
				if item.Type == "agentMessage" && item.Text != "" {
					text += item.Text + "\n\n"
				}
			}
			if text == "" {
				messagesMu.Lock()
				for _, msg := range messages {
					text += msg + "\n\n"
				}
				messagesMu.Unlock()
			}
			return text, nil
		case <-runCtx.Done():
			interruptCtx, cancelInterrupt := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancelInterrupt()
			_ = c.Interrupt(interruptCtx, threadID, turnID)
			return "", runCtx.Err()
		}
	}
}

var (
	ErrMissingThreadID = &RPCError{Code: -32002, Message: "Codex thread/fork 未返回 thread.id"}
	ErrMissingTurnID   = &RPCError{Code: -32003, Message: "Codex turn/start 未返回 turn.id"}
)
