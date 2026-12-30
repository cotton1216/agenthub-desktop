//go:build windows

package codexlock

import "errors"

// ErrUnsupportedPlatform 表示当前平台尚未实现该能力。
var ErrUnsupportedPlatform = errors.New("codex lock probing is not implemented on windows yet")

func LsofHolder(_ string) (int, error) { return 0, ErrUnsupportedPlatform }
