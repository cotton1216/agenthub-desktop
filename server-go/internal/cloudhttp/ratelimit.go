package cloudhttp

import (
	"sync"
	"time"
)

// rateBucket 是固定 60s 窗口的计数桶。
type rateBucket struct {
	count   int
	resetAt int64 // unix 毫秒
}

// Limiter 是进程内固定窗口限流器（与 Node 版 Map 桶语义一致）。
type Limiter struct {
	mu         sync.Mutex
	buckets    map[string]*rateBucket
	maxEntries int
	windowMs   int64
	now        func() int64
}

// NewLimiter 创建限流器；maxEntries 为 map 容量阈值，超过后惰性清理过期桶。
func NewLimiter(maxEntries int) *Limiter {
	return &Limiter{
		buckets:    make(map[string]*rateBucket),
		maxEntries: maxEntries,
		windowMs:   60_000,
		now:        func() int64 { return time.Now().UnixMilli() },
	}
}

// Allow 记录一次访问；未超过 max 返回 true。窗口过期自动重置。
func (l *Limiter) Allow(key string, max int) bool {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()

	b := l.buckets[key]
	if b == nil || now > b.resetAt {
		l.buckets[key] = &rateBucket{count: 1, resetAt: now + l.windowMs}
		if len(l.buckets) > l.maxEntries {
			for k, v := range l.buckets {
				if now > v.resetAt {
					delete(l.buckets, k)
				}
			}
		}
		return true
	}
	b.count++
	return b.count <= max
}
