// Package codexlock 以只读、非阻塞方式观察 Codex thread writer lock。
//
// 这里只探测 OS flock，不删除锁文件、不 kill 外部进程。Codex 桌面端可能长期持有
// 锁文件；强制删除或解锁会破坏另一个进程的写互斥语义。
package codexlock

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ThreadIDPattern 兼容 Codex UUID v7 形态；拒绝路径穿越和任意文件名。
var ThreadIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Status 是一次锁探测的可审计结果。
type Status struct {
	ThreadID  string    `json:"threadId"`
	Path      string    `json:"path"`
	Exists    bool      `json:"exists"`
	Locked    bool      `json:"locked"`
	HolderPID int       `json:"holderPid,omitempty"`
	ProbedAt  time.Time `json:"probedAt"`
	Error     string    `json:"error,omitempty"`
}

// HolderResolver 尝试从系统进程信息中解析锁持有者；失败时返回 0,nil，不影响 flock 结论。
type HolderResolver func(lockPath string) (int, error)

// Prober 探测指定 lockDir 下的线程锁。
type Prober struct {
	LockDir       string
	ResolveHolder HolderResolver
	Now           func() time.Time
}

// New 创建默认 Prober。
func New(lockDir string) *Prober {
	return &Prober{LockDir: lockDir, ResolveHolder: LsofHolder, Now: time.Now}
}

// ValidThreadID 校验 Codex thread/external ID。
func ValidThreadID(threadID string) bool {
	return ThreadIDPattern.MatchString(strings.TrimSpace(threadID))
}

// LockPath 返回规范化后的锁文件路径；非法 ID 返回错误。
func (p *Prober) LockPath(threadID string) (string, error) {
	id := strings.TrimSpace(threadID)
	if !ValidThreadID(id) {
		return "", ErrInvalidThreadID
	}
	if strings.TrimSpace(p.LockDir) == "" {
		return "", errors.New("codex lock dir is empty")
	}
	return filepath.Join(p.LockDir, id+".lock"), nil
}

// Probe 非阻塞探测锁，并尝试解析持有者 PID。
func (p *Prober) Probe(ctx context.Context, threadID string) (Status, error) {
	return p.probe(ctx, threadID, true)
}

// ProbeLight 只做 flock 探测，不调用 lsof；适合等待循环中高频轮询。
func (p *Prober) ProbeLight(ctx context.Context, threadID string) (Status, error) {
	return p.probe(ctx, threadID, false)
}

func (p *Prober) probe(ctx context.Context, threadID string, resolveHolder bool) (Status, error) {
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	status := Status{ThreadID: strings.TrimSpace(threadID), ProbedAt: now()}
	path, err := p.LockPath(threadID)
	if err != nil {
		status.Error = err.Error()
		return status, err
	}
	status.Path = path

	if err := ctx.Err(); err != nil {
		status.Error = err.Error()
		return status, err
	}

	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return status, nil
		}
		status.Error = err.Error()
		return status, err
	}
	if info.IsDir() {
		err := errors.New("lock path is a directory")
		status.Error = err.Error()
		return status, err
	}
	status.Exists = true

	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		status.Error = err.Error()
		return status, err
	}
	defer f.Close()

	if err := tryLock(f); err != nil {
		if errors.Is(err, ErrWouldBlock) {
			status.Locked = true
			// 先关闭本次探测 fd，避免 lsof 把探测进程自己误报成持有者。
			_ = f.Close()
			if resolveHolder && p.ResolveHolder != nil {
				if pid, holderErr := p.ResolveHolder(path); holderErr == nil {
					status.HolderPID = pid
				}
			}
			return status, nil
		}
		status.Error = err.Error()
		return status, err
	}

	// 探测成功：立即释放本次探测锁，不能把 Hub 自己变成新的持有者。
	_ = unlock(f)
	return status, nil
}
