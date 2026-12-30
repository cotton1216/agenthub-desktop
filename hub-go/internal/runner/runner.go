// Package runner 把锁路由决策、Codex 适配器和分支审计存储串成一次可审计执行。
package runner

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/branchstore"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
)

// CodexExecutor 是 runner 对 Codex app-server 的最小依赖。
type CodexExecutor interface {
	ResumeThread(ctx context.Context, threadID, workdir, model string) error
	ForkThread(ctx context.Context, parentThreadID, workdir, title string, ephemeral bool) (string, error)
	RunTurn(ctx context.Context, threadID, workdir, prompt, model, effort string, timeout time.Duration) (string, error)
	Unsubscribe(ctx context.Context, threadID string) error
	Archive(ctx context.Context, threadID string) error
}

// BranchStore 是 runner 需要的审计存储能力。
type BranchStore interface {
	Create(ctx context.Context, in branchstore.BranchRun) (*branchstore.BranchRun, error)
	MarkForkCreated(ctx context.Context, id, forkThreadID string) error
	Complete(ctx context.Context, id, resultExcerpt string) error
	Fail(ctx context.Context, id, code, message string) error
	Archive(ctx context.Context, id string) error
}

// Request 是一次手机/桌面/云端消息执行请求。
type Request struct {
	codexroute.Request
	ParentSessionID string
	Title           string
	Model           string
	Effort          string
	Timeout         time.Duration
}

// Result 保留“对外归属原会话”和“实际执行线程”两个 ID，避免再次把两者混为一谈。
type Result struct {
	Decision          codexroute.Decision `json:"decision"`
	ParentThreadID    string              `json:"parentThreadId"`
	ExecutionThreadID string              `json:"executionThreadId"`
	ForkThreadID      string              `json:"forkThreadId,omitempty"`
	BranchRunID       string              `json:"branchRunId,omitempty"`
	ViaFork           bool                `json:"viaFork"`
	Ephemeral         bool                `json:"ephemeral"`
	Text              string              `json:"text"`
}

// Runner 编排单会话 FIFO 之外的单次执行；FIFO/lease 调度在 M1 Bus 中接入。
type Runner struct {
	Router   *codexroute.Router
	Branches BranchStore
	Now      func() time.Time
}

// New 创建 Runner。
func New(router *codexroute.Router, branches BranchStore) *Runner {
	return &Runner{Router: router, Branches: branches, Now: time.Now}
}

// Run 先做锁路由，再在原线程或显式分支上执行；任何 fork 都写审计记录。
func (r *Runner) Run(ctx context.Context, req Request, exec CodexExecutor) (*Result, error) {
	if r.Router == nil {
		return nil, errors.New("codex router is not configured")
	}
	if exec == nil {
		return nil, errors.New("codex executor is not configured")
	}

	decision, err := r.Router.Plan(ctx, req.Request)
	if err != nil {
		return nil, err
	}

	switch decision.Action {
	case codexroute.ActionResumeOriginal:
		if err := exec.ResumeThread(ctx, req.ThreadID, req.Workdir, req.Model); err != nil {
			if codexlock.IsActiveWriterError(err) {
				return nil, &codexlock.BusyError{ThreadID: req.ThreadID, Cause: err}
			}
			return nil, err
		}
		text, err := exec.RunTurn(ctx, req.ThreadID, req.Workdir, req.Prompt, req.Model, req.Effort, req.Timeout)
		if err != nil {
			return nil, err
		}
		return &Result{
			Decision:          decision,
			ParentThreadID:    req.ThreadID,
			ExecutionThreadID: req.ThreadID,
			Text:              text,
		}, nil

	case codexroute.ActionForkPersistent, codexroute.ActionForkEphemeral:
		return r.runOnFork(ctx, req, exec, decision)

	case codexroute.ActionProbeUnavailable:
		// 锁探测不可用时仍允许 app-server resume 做最终判定；若返回 active writer，再交给上层处理。
		if err := exec.ResumeThread(ctx, req.ThreadID, req.Workdir, req.Model); err != nil {
			if codexlock.IsActiveWriterError(err) {
				return nil, &codexlock.BusyError{ThreadID: req.ThreadID, Cause: err}
			}
			return nil, err
		}
		text, err := exec.RunTurn(ctx, req.ThreadID, req.Workdir, req.Prompt, req.Model, req.Effort, req.Timeout)
		if err != nil {
			return nil, err
		}
		return &Result{
			Decision:          decision,
			ParentThreadID:    req.ThreadID,
			ExecutionThreadID: req.ThreadID,
			Text:              text,
		}, nil

	default:
		return nil, errors.New("unsupported codex route action: " + string(decision.Action))
	}
}

func (r *Runner) runOnFork(ctx context.Context, req Request, exec CodexExecutor, decision codexroute.Decision) (*Result, error) {
	if r.Branches == nil {
		return nil, errors.New("branch store is required for fork execution")
	}
	ephemeral := decision.Action == codexroute.ActionForkEphemeral
	mode := branchstore.ModePersistent
	if ephemeral {
		mode = branchstore.ModeEphemeral
	}
	run, err := r.Branches.Create(ctx, branchstore.BranchRun{
		ParentSessionID: req.ParentSessionID,
		ParentThreadID:  req.ThreadID,
		Mode:            mode,
		Reason:          "explicit-lock-policy",
		Policy:          string(req.Policy),
		Status:          branchstore.StatusPlanned,
		RequestID:       req.RequestID,
		ClientMsgID:     req.ClientMsgID,
		PromptExcerpt:   req.Prompt,
		HolderPID:       decision.HolderPID,
		WaitedMS:        decision.WaitMS,
	})
	if err != nil {
		return nil, err
	}

	forkID, err := exec.ForkThread(ctx, req.ThreadID, req.Workdir, branchTitle(req.Title), ephemeral)
	if err != nil {
		_ = r.Branches.Fail(ctx, run.ID, "fork_failed", err.Error())
		return nil, err
	}
	if err := r.Branches.MarkForkCreated(ctx, run.ID, forkID); err != nil {
		return nil, err
	}

	if err := exec.ResumeThread(ctx, forkID, req.Workdir, req.Model); err != nil {
		_ = r.Branches.Fail(ctx, run.ID, "fork_resume_failed", err.Error())
		return nil, err
	}

	text, err := exec.RunTurn(ctx, forkID, req.Workdir, req.Prompt, req.Model, req.Effort, req.Timeout)
	if err != nil {
		_ = r.Branches.Fail(ctx, run.ID, "turn_failed", err.Error())
		if ephemeral {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = exec.Unsubscribe(cleanupCtx, forkID)
			_ = exec.Archive(cleanupCtx, forkID)
		}
		return nil, err
	}

	if err := r.Branches.Complete(ctx, run.ID, text); err != nil {
		return nil, err
	}
	if ephemeral {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = exec.Unsubscribe(cleanupCtx, forkID)
		if err := exec.Archive(cleanupCtx, forkID); err == nil {
			_ = r.Branches.Archive(cleanupCtx, run.ID)
		}
	}

	return &Result{
		Decision:          decision,
		ParentThreadID:    req.ThreadID,
		ExecutionThreadID: forkID,
		ForkThreadID:      forkID,
		BranchRunID:       run.ID,
		ViaFork:           true,
		Ephemeral:         ephemeral,
		Text:              text,
	}, nil
}

func branchTitle(title string) string {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "Codex 会话"
	}
	runes := []rune(title)
	if len(runes) > 46 {
		title = string(runes[:46])
	}
	return title + " · Go 分支"
}
