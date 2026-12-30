//go:build !windows

package codexlock

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// LsofHolder 使用 macOS/Linux 常见的 lsof 解析外部持有 PID。
// 解析失败时返回 0,nil：flock 探测本身已经能确认锁状态。
func LsofHolder(lockPath string) (int, error) {
	pids, err := LsofHolders(lockPath)
	if err != nil {
		return 0, err
	}
	self := os.Getpid()
	for _, pid := range pids {
		if pid > 0 && pid != self {
			return pid, nil
		}
	}
	if len(pids) > 0 {
		return pids[0], nil
	}
	return 0, nil
}

// LsofHolders 返回锁文件当前关联的全部 PID（包含探测进程自身时由调用方过滤）。
func LsofHolders(lockPath string) ([]int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "lsof", "-t", lockPath).Output()
	if err != nil {
		return nil, nil
	}
	var pids []int
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if pid, parseErr := strconv.Atoi(line); parseErr == nil && pid > 0 {
			pids = append(pids, pid)
		}
	}
	return pids, nil
}
