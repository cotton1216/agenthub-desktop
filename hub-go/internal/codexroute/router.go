package codexroute

import (
	"context"
	"errors"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
)

// LockProber 抽象 OS 锁探测，便于测试注入假状态。
type LockProber interface {
	Probe(ctx context.Context, threadID string) (codexlock.Status, error)
}

// LightLockProber 可选能力：等待循环中跳过 lsof 等较重的持有者解析。
type LightLockProber interface {
	ProbeLight(ctx context.Context, threadID string) (codexlock.Status, error)
}

// Router 负责写锁等待与显式 fork 决策；它不直接启动 Codex 进程。
type Router struct {
	Prober       LockProber
	DefaultWait  time.Duration
	PollInterval time.Duration
	Now          func() time.Time
}

// NewRouter 创建路由规划器。
func NewRouter(prober LockProber) *Router {
	return &Router{
		Prober:       prober,
		DefaultWait:  60 * time.Second,
		PollInterval: time.Second,
		Now:          time.Now,
	}
}

// Plan 按策略给出下一步动作。
func (r *Router) Plan(ctx context.Context, req Request) (Decision, error) {
	if !codexlock.ValidThreadID(req.ThreadID) {
		return Decision{}, codexlock.ErrInvalidThreadID
	}
	policy := req.Policy
	if policy == "" {
		policy = PolicyQueue
	}
	legacyChatAuto := policy == PolicyChatAutoCompat
	if legacyChatAuto {
		// 旧 Node chat-auto 会在超时后静默 ephemeral fork；Go 版不继承这个危险默认值。
		policy = PolicyQueue
	}

	waitTimeout := r.DefaultWait
	if req.WaitTimeout > 0 {
		waitTimeout = time.Duration(req.WaitTimeout) * time.Millisecond
	}
	pollInterval := r.PollInterval
	if req.PollInterval > 0 {
		pollInterval = time.Duration(req.PollInterval) * time.Millisecond
	}
	if pollInterval <= 0 {
		pollInterval = time.Second
	}

	probe, err := r.probe(ctx, req.ThreadID)
	if err != nil {
		if errors.Is(err, codexlock.ErrInvalidThreadID) {
			return Decision{}, err
		}
		return Decision{
			Action:   ActionProbeUnavailable,
			ThreadID: req.ThreadID,
			Policy:   policy,
			Message:  "无法读取本机 Codex 锁文件，将交由 app-server resume 做最终冲突判定",
			Warning:  err.Error(),
		}, nil
	}

	if !probe.Locked {
		return Decision{
			Action:   ActionResumeOriginal,
			ThreadID: req.ThreadID,
			Policy:   policy,
			Locked:   false,
			Message:  "原线程未被外部写锁占用，应直接 resume 原 Codex thread",
		}, nil
	}
	holderPID := probe.HolderPID

	switch policy {
	case PolicyReject:
		decision := busyDecision(req.ThreadID, policy, probe, 0)
		return decision, busyError(req.ThreadID, 0, probe)
	case PolicyPersistentFork, PolicyEphemeralFork:
		ephemeral, _ := policy.ForkMode()
		mode := "persistent"
		action := ActionForkPersistent
		message := "已显式选择持久分支代跑；Hub 会保存分支执行记录并在桌面/Codex 侧保留分支"
		if ephemeral {
			mode = "ephemeral"
			action = ActionForkEphemeral
			message = "已显式选择临时分支代跑；Codex 侧可能归档，但 Hub 审计与手机/桌面执行记录仍保留"
		}
		return Decision{
			Action:             action,
			ThreadID:           req.ThreadID,
			Mode:               mode,
			Policy:             policy,
			Locked:             true,
			HolderPID:          probe.HolderPID,
			Message:            message,
			RecommendedActions: []string{"cancel", "fork-persistent", "fork-ephemeral", "reassign"},
		}, nil
	case PolicyQueue:
		// 继续等待。
	default:
		return Decision{}, errors.New("unsupported codex lock policy: " + string(policy))
	}

	start := time.Now()
	for {
		waited := time.Since(start)
		if waited >= waitTimeout {
			if probe.HolderPID == 0 {
				probe.HolderPID = holderPID
			}
			decision := busyDecision(req.ThreadID, policy, probe, waited.Milliseconds())
			decision.Warning = "Go Hub 不会因等待超时自动创建 ephemeral fork"
			return decision, busyError(req.ThreadID, waited, probe)
		}

		select {
		case <-ctx.Done():
			if probe.HolderPID == 0 {
				probe.HolderPID = holderPID
			}
			return Decision{
				Action:    ActionWait,
				ThreadID:  req.ThreadID,
				Policy:    policy,
				Locked:    true,
				WaitMS:    waited.Milliseconds(),
				HolderPID: probe.HolderPID,
				Message:   "等待写锁释放已取消",
			}, ctx.Err()
		case <-time.After(pollInterval):
		}

		probe, err = r.probeLight(ctx, req.ThreadID)
		if err != nil {
			if errors.Is(err, codexlock.ErrInvalidThreadID) {
				return Decision{}, err
			}
			return Decision{
				Action:    ActionProbeUnavailable,
				ThreadID:  req.ThreadID,
				Policy:    policy,
				Locked:    true,
				WaitMS:    waited.Milliseconds(),
				HolderPID: probe.HolderPID,
				Message:   "等待期间锁探测失败，将交由 app-server resume 做最终冲突判定",
				Warning:   err.Error(),
			}, nil
		}
		if !probe.Locked {
			return Decision{
				Action:    ActionResumeOriginal,
				ThreadID:  req.ThreadID,
				Policy:    policy,
				Locked:    false,
				WaitMS:    waited.Milliseconds(),
				HolderPID: probe.HolderPID,
				Message:   "原线程写锁已释放，恢复原 Codex thread 执行",
			}, nil
		}
	}
}

func (r *Router) probe(ctx context.Context, threadID string) (codexlock.Status, error) {
	if r.Prober == nil {
		return codexlock.Status{}, errors.New("codex lock prober is not configured")
	}
	return r.Prober.Probe(ctx, threadID)
}

func (r *Router) probeLight(ctx context.Context, threadID string) (codexlock.Status, error) {
	if r.Prober == nil {
		return codexlock.Status{}, errors.New("codex lock prober is not configured")
	}
	if light, ok := r.Prober.(LightLockProber); ok {
		return light.ProbeLight(ctx, threadID)
	}
	return r.Prober.Probe(ctx, threadID)
}

func busyDecision(threadID string, policy Policy, status codexlock.Status, waitMS int64) Decision {
	return Decision{
		Action:             ActionBusy,
		ThreadID:           threadID,
		Policy:             policy,
		Locked:             true,
		WaitMS:             waitMS,
		HolderPID:          status.HolderPID,
		Message:            "原 Codex 线程仍被外部写锁占用",
		RecommendedActions: []string{"wait-more", "cancel-wait", "fork-persistent", "fork-ephemeral", "reassign"},
	}
}

func busyError(threadID string, wait time.Duration, status codexlock.Status) *codexlock.BusyError {
	return &codexlock.BusyError{
		ThreadID:  threadID,
		Wait:      wait,
		HolderPID: status.HolderPID,
		Status:    status,
	}
}
