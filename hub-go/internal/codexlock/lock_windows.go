//go:build windows

package codexlock

import (
	"os"
)

// Windows 适配在 M3 接入 Codex 适配器时使用 LockFileEx；当前先明确返回不支持，
// 避免把“无法探测”误判成“锁空闲”。
func tryLock(_ *os.File) error { return ErrUnsupportedPlatform }

func unlock(_ *os.File) error { return nil }
