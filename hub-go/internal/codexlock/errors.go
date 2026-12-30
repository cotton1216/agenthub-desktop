package codexlock

import (
	"errors"
	"strings"
	"time"
)

// ErrInvalidThreadID 表示线程 ID 不合法或可能包含路径穿越。
var ErrInvalidThreadID = errors.New("invalid codex thread id")

// ErrWouldBlock 由平台适配层在非阻塞 flock 失败时返回。
var ErrWouldBlock = errors.New("lock would block")

// BusyError 表示原线程仍被外部写锁占用，且当前策略不允许静默 fork。
type BusyError struct {
	ThreadID  string
	Wait      time.Duration
	HolderPID int
	Status    Status
	Cause     error
}

func (e *BusyError) Error() string {
	shortID := e.ThreadID
	if len(shortID) > 8 {
		shortID = shortID[:8]
	}
	msg := "Codex 会话 " + shortID + " 正被 Codex 桌面端或其它客户端占用写锁"
	if e.Wait > 0 {
		msg += "，已等待 " + e.Wait.Round(time.Second).String()
	}
	if e.HolderPID > 0 {
		msg += "（持有进程 PID " + itoa(e.HolderPID) + "）"
	}
	msg += "。Go Hub 默认继续排队等待，不会静默创建 ephemeral fork；可继续等待、取消、显式临时分支代跑或改派。"
	return msg
}

func (e *BusyError) Unwrap() error { return e.Cause }

// IsActiveWriterError 判断 Codex app-server/CLI 返回是否为活动写锁冲突。
func IsActiveWriterError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, ErrWouldBlock) {
		return true
	}
	msg := strings.ToLower(err.Error())
	markers := []string{
		"already has an active writer",
		"active writer",
		"thread is locked",
		"thread locked",
		"writer lock",
		"lock busy",
		"codex-lock-busy",
		"resource temporarily unavailable",
	}
	for _, marker := range markers {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
