// Package codexroute 实现 Codex 原线程写锁冲突时的显式路由策略。
//
// 核心原则：默认排队等待；任何 fork（尤其 ephemeral fork）都必须由用户或上层
// 显式选择，并在 Hub 侧留下可查询的分支执行记录。不能再像旧 Node chat-auto 那样
// 等 15 秒后静默创建一次性 fork，再把 fork ID 放进同步黑名单。
package codexroute

import (
	"errors"
	"strings"
)

// Policy 是写锁冲突处理策略。
type Policy string

const (
	// PolicyQueue 默认策略：保留 FIFO 位置并周期探测，超时返回 codex-lock-busy。
	PolicyQueue Policy = "queue"
	// PolicyPersistentFork 显式创建持久分支（ephemeral:false），桌面可见、可复用。
	PolicyPersistentFork Policy = "persistent-fork"
	// PolicyEphemeralFork 显式创建一次性临时分支；Hub 仍持久化执行审计。
	PolicyEphemeralFork Policy = "ephemeral-fork"
	// PolicyReject 立即返回忙错误，不等待也不 fork。
	PolicyReject Policy = "reject"
	// PolicyChatAutoCompat 兼容旧 Node 入参；Go 版不允许静默 fork，统一降级为 queue。
	PolicyChatAutoCompat Policy = "chat-auto"
)

// Action 是路由决策动作。
type Action string

const (
	ActionResumeOriginal   Action = "resume-original"
	ActionWait             Action = "wait"
	ActionBusy             Action = "busy"
	ActionForkPersistent   Action = "fork-persistent"
	ActionForkEphemeral    Action = "fork-ephemeral"
	ActionReject           Action = "reject"
	ActionProbeUnavailable Action = "probe-unavailable"
)

// ParsePolicy 规范化移动端/桌面端传入的策略字符串。
func ParsePolicy(raw string) (Policy, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "auto", "wait", "queue", "default":
		return PolicyQueue, nil
	case "fork", "persistent", "persistent-fork", "explicit-persistent-fork", "fork-persistent":
		return PolicyPersistentFork, nil
	case "ephemeral", "ephemeral-fork", "explicit-ephemeral-fork", "fork-ephemeral":
		return PolicyEphemeralFork, nil
	case "error", "reject", "fail":
		return PolicyReject, nil
	case "chat-auto", "chat_auto":
		return PolicyChatAutoCompat, nil
	default:
		return "", errors.New("不支持的 Codex 写锁策略：" + raw)
	}
}

// ForkMode 返回策略对应的 Codex thread/fork ephemeral 参数。
func (p Policy) ForkMode() (ephemeral bool, ok bool) {
	switch p {
	case PolicyPersistentFork:
		return false, true
	case PolicyEphemeralFork:
		return true, true
	default:
		return false, false
	}
}

// Decision 是一次锁路由决策，供 API、Bus 和适配器共同使用。
type Decision struct {
	Action             Action   `json:"action"`
	ThreadID           string   `json:"threadId"`
	ForkThreadID       string   `json:"forkThreadId,omitempty"`
	Mode               string   `json:"mode,omitempty"`
	Policy             Policy   `json:"policy"`
	Locked             bool     `json:"locked"`
	WaitMS             int64    `json:"waitMs"`
	HolderPID          int      `json:"holderPid,omitempty"`
	Message            string   `json:"message"`
	Warning            string   `json:"warning,omitempty"`
	RecommendedActions []string `json:"recommendedActions,omitempty"`
}

// Request 是路由规划输入。
type Request struct {
	ThreadID     string
	Workdir      string
	Prompt       string
	Policy       Policy
	WaitTimeout  int64 // 毫秒；<=0 使用 Router.DefaultWait
	PollInterval int64 // 毫秒；<=0 使用 Router.PollInterval
	ClientMsgID  string
	RequestID    string
}
