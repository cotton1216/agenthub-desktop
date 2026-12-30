package codexadapter

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// InjectItems appends raw Responses API items to a thread's model-visible
// history without starting a new user turn.
//
// Codex's official app-server exposes this as thread/inject_items. It is the
// safe replacement for editing rollout JSONL while another app-server may own
// the thread writer lock.
func (c *Client) InjectItems(ctx context.Context, threadID string, items []map[string]any) error {
	_, err := c.Call(ctx, "thread/inject_items", map[string]any{
		"threadId": threadID,
		"items":    items,
	}, 60*time.Second)
	return err
}

// UserHistoryItem builds a raw Responses API user message item.
func UserHistoryItem(text string) map[string]any {
	return map[string]any{
		"id":      "msg_" + uuid.NewString(),
		"type":    "message",
		"role":    "user",
		"status":  "completed",
		"content": []map[string]any{{"type": "input_text", "text": text}},
	}
}

// AssistantHistoryItem builds a raw Responses API assistant message item.
func AssistantHistoryItem(text string) map[string]any {
	return map[string]any{
		"id":      "msg_" + uuid.NewString(),
		"type":    "message",
		"role":    "assistant",
		"status":  "completed",
		"content": []map[string]any{{"type": "output_text", "text": text}},
	}
}

// BranchWritebackItems builds the minimal transcript pair needed to make an
// explicit branch run visible in the parent Codex thread.
func BranchWritebackItems(parentThreadID, forkThreadID, prompt, result string) []map[string]any {
	prompt = trimForWriteback(prompt, 8000)
	result = trimForWriteback(result, 20000)
	header := "【Compere 手机/分支执行回写】\n" +
		"原线程：" + parentThreadID + "\n" +
		"实际执行分支：" + forkThreadID + "\n" +
		"以下内容由 Compere Go Hub 通过 thread/inject_items 追加，不代表重新发起模型回合。"
	return []map[string]any{
		UserHistoryItem(header + "\n\n手机/分支输入：\n" + prompt),
		AssistantHistoryItem(header + "\n\n分支执行结果：\n" + result),
	}
}

func trimForWriteback(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "\n…（已截断，完整审计见 Hub branch_runs）"
}
