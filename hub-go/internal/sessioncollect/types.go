// Package sessioncollect 把本机智能体（首批 Codex）的本地会话文件采集进
// 旧版 Compere SQLite 的 mw_agent_session / mw_agent_message / mw_agent_tool_block
// 表，供手机端、网页端与云端同步只读消费。
//
// 行为对齐 Node 版 src/codex-sessions.mjs 与 src/mw/agent-sessions.mjs 的
// syncAgentSessions：按文件 mtime+size 签名跳过未变化分组；同一线程的多个
// rollout 分段合并；每次重写该会话的消息序列（seq 1..N），并保留 external_id
// 以 local: 开头的手机/回执本地行；工具调用与输出写入 mw_agent_tool_block 旁表。
package sessioncollect

import (
	"log"
	"time"
)

const (
	ProviderCodex = "codex"

	MaxCodexFiles       = 500
	MaxCodexPoolFiles   = MaxCodexFiles * 4 // 2000，用于找回同线程的历史分段
	MaxCodexFileBytes   = 20 * 1024 * 1024
	LargeCodexTailBytes = 8 * 1024 * 1024
	MaxCodexHeadBytes   = 256 * 1024
	MinTailBytes        = 64 * 1024

	MaxCodexMessages        = 2000
	MaxCodexToolEvents      = 400
	MaxCodexBodyChars       = 20000
	MaxCodexReasoningChars  = 12000
	MaxCodexToolInputChars  = 2000
	MaxCodexToolOutputChars = 4000
	MaxCodexToolContent     = 5000
	MaxCodexToolBlockWrite  = 400
	MaxCodexImages          = 4
	MaxDataImageChars       = 9 * 1024 * 1024

	maxDepth = 5

	ParserVersionKey = "agent_sync:codex:parser_version"
	LastSyncKey      = "agent_sync:codex:last_sync"
	EnabledKey       = "agent_sync:codex:enabled"
	MobileEnabledKey = "agent_sessions_enabled"
	IntervalKey      = "agent_sync:auto_interval_ms"
	ParserVersion    = "6"

	LocalPrefix      = "local:"
	LocalTurnGhostMS = int64(30 * time.Minute / time.Millisecond)
	RecentActiveMS   = int64(10 * time.Minute / time.Millisecond)
	TargetedDebounce = 3 * time.Second
	StateCacheTTL    = 30 * time.Second
	DefaultInterval  = 5 * time.Second
)

// FileInfo 是一个待解析的 rollout JSONL 文件。
type FileInfo struct {
	Path    string
	MtimeMS int64
	Size    int64
}

// ChatMessage 是从 rollout 解析出的一条聊天消息（developer/工具消息不进主表）。
type ChatMessage struct {
	Role       string
	Text       string
	At         int64
	ExternalID string
	Meta       map[string]any
}

// ToolEvent 是一次工具调用或其输出，写入 mw_agent_tool_block。
type ToolEvent struct {
	At         int64
	Type       string // tool-call | tool-result
	CallID     string
	Name       string
	Input      string
	Output     string
	IsError    bool
	ExternalID string
}

// ParsedSession 是单个/多个分段合并后的解析结果。
type ParsedSession struct {
	ExternalID    string
	Title         string
	Cwd           string
	ModelProvider string
	Originator    string
	CliVersion    string
	StartedAt     int64
	UpdatedAt     int64
	Messages      []ChatMessage
	ToolEvents    []ToolEvent
	TotalMessages int
}

// Options 配置采集器的目录与运行参数。
type Options struct {
	HomeDir     string // Compere 数据目录（fork 映射文件等）
	CodexHome   string // Codex 状态目录，默认 ~/.codex
	SessionsDir string // 显式 rollout 目录覆盖（AGENTHUB_CODEX_SESSIONS）
	ForkMapFile string // 显式 fork 黑名单文件
	Interval    time.Duration
	StateTTL    time.Duration // Codex state 库缓存时长（测试可设 0 强制重读）
	Logger      *log.Logger
}

// Result 是一次同步的计数与诊断，字段名对齐 Node syncAgentSessions 的 result。
type Result struct {
	OK           bool     `json:"ok"`
	SyncedAt     int64    `json:"syncedAt"`
	TotalFiles   int      `json:"totalFiles"`
	HandledFiles int      `json:"handledFiles"`
	Truncated    bool     `json:"truncated"`
	SyncedCount  int      `json:"syncedCount"`
	SyncedIDs    []string `json:"syncedIds"`
	Renamed      int      `json:"renamed"`
	PinUpdated   int      `json:"pinUpdated"`
	Skipped      int      `json:"skipped"`
	TooLarge     int      `json:"tooLarge"`
	LargeTail    int      `json:"largeTail"`
	ForkPurged   int      `json:"forkPurged"`
	Errors       []string `json:"errors"`
}

func newResult() *Result {
	return &Result{SyncedIDs: []string{}, Errors: []string{}}
}

func (r *Result) toMap() map[string]any {
	return map[string]any{
		"ok":           true,
		"synced":       r.SyncedCount,
		"syncedAt":     r.SyncedAt,
		"totalFiles":   r.TotalFiles,
		"handledFiles": r.HandledFiles,
		"truncated":    r.Truncated,
		"syncedCount":  r.SyncedCount,
		"syncedIds":    r.SyncedIDs,
		"renamed":      r.Renamed,
		"pinUpdated":   r.PinUpdated,
		"skipped":      r.Skipped,
		"tooLarge":     r.TooLarge,
		"largeTail":    r.LargeTail,
		"forkPurged":   r.ForkPurged,
		"errors":       r.Errors,
	}
}

// DisabledError 表示采集开关被关闭（桌面 agent_sync:codex:enabled=0
// 或手机端 agent_sessions_enabled=0）。
type DisabledError struct {
	Reason string
}

func (e *DisabledError) Error() string { return e.Reason }

// Disabled 供上层用 errors.As/接口断言识别。
func (e *DisabledError) Disabled() bool { return true }
