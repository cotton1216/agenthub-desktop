package codexroute

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
)

type fakeProber struct {
	statuses []codexlock.Status
	current  codexlock.Status
	calls    int
}

func (f *fakeProber) Probe(_ context.Context, threadID string) (codexlock.Status, error) {
	f.calls++
	if len(f.statuses) > 0 {
		s := f.statuses[0]
		f.statuses = f.statuses[1:]
		s.ThreadID = threadID
		return s, nil
	}
	f.current.ThreadID = threadID
	return f.current, nil
}

func lockedStatus(pid int) codexlock.Status {
	return codexlock.Status{Exists: true, Locked: true, HolderPID: pid}
}

func unlockedStatus() codexlock.Status {
	return codexlock.Status{Exists: true, Locked: false}
}

func TestQueueTimesOutWithoutSilentFork(t *testing.T) {
	p := &fakeProber{current: lockedStatus(37340)}
	r := NewRouter(p)
	r.DefaultWait = 40 * time.Millisecond
	r.PollInterval = 10 * time.Millisecond

	decision, err := r.Plan(context.Background(), Request{
		ThreadID:     "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Policy:       PolicyQueue,
		WaitTimeout:  40,
		PollInterval: 10,
	})
	if err == nil {
		t.Fatalf("expected busy error, decision=%+v", decision)
	}
	var busy *codexlock.BusyError
	if !errors.As(err, &busy) {
		t.Fatalf("expected BusyError, got %T: %v", err, err)
	}
	if decision.Action != ActionBusy {
		t.Fatalf("expected busy decision, got %q", decision.Action)
	}
	if busy.HolderPID != 37340 {
		t.Fatalf("expected holder pid, got %d", busy.HolderPID)
	}
	if p.calls < 2 {
		t.Fatalf("expected repeated probes, got %d", p.calls)
	}
}

func TestQueueResumesWhenLockReleases(t *testing.T) {
	p := &fakeProber{statuses: []codexlock.Status{lockedStatus(37340), unlockedStatus()}}
	r := NewRouter(p)
	r.DefaultWait = time.Second
	r.PollInterval = 10 * time.Millisecond

	decision, err := r.Plan(context.Background(), Request{
		ThreadID:     "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Policy:       PolicyQueue,
		WaitTimeout:  1000,
		PollInterval: 10,
	})
	if err != nil {
		t.Fatalf("expected resume after release, got %v", err)
	}
	if decision.Action != ActionResumeOriginal {
		t.Fatalf("expected resume-original, got %+v", decision)
	}
	if p.calls != 2 {
		t.Fatalf("expected exactly 2 probes, got %d", p.calls)
	}
}

func TestExplicitEphemeralForkRequiresPolicy(t *testing.T) {
	p := &fakeProber{current: lockedStatus(37340)}
	r := NewRouter(p)
	decision, err := r.Plan(context.Background(), Request{
		ThreadID: "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Policy:   PolicyEphemeralFork,
	})
	if err != nil {
		t.Fatal(err)
	}
	if decision.Action != ActionForkEphemeral || decision.Mode != "ephemeral" {
		t.Fatalf("unexpected decision: %+v", decision)
	}
}

func TestChatAutoCompatDoesNotSilentlyFork(t *testing.T) {
	p := &fakeProber{current: lockedStatus(37340)}
	r := NewRouter(p)
	r.DefaultWait = 20 * time.Millisecond
	r.PollInterval = 5 * time.Millisecond

	_, err := r.Plan(context.Background(), Request{
		ThreadID:     "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Policy:       PolicyChatAutoCompat,
		WaitTimeout:  20,
		PollInterval: 5,
	})
	var busy *codexlock.BusyError
	if !errors.As(err, &busy) {
		t.Fatalf("chat-auto must degrade to queue busy, got %v", err)
	}
}

func TestInvalidThreadID(t *testing.T) {
	r := NewRouter(&fakeProber{})
	_, err := r.Plan(context.Background(), Request{ThreadID: "../evil"})
	if !errors.Is(err, codexlock.ErrInvalidThreadID) {
		t.Fatalf("expected invalid thread id, got %v", err)
	}
}

func TestParsePolicy(t *testing.T) {
	cases := map[string]Policy{
		"":                PolicyQueue,
		"queue":           PolicyQueue,
		"chat-auto":       PolicyChatAutoCompat,
		"fork":            PolicyPersistentFork,
		"persistent-fork": PolicyPersistentFork,
		"ephemeral-fork":  PolicyEphemeralFork,
		"explicit-fork":   "", // unknown should error, handled below
	}
	for raw, want := range cases {
		got, err := ParsePolicy(raw)
		if raw == "explicit-fork" {
			if err == nil {
				t.Fatalf("expected error for %q", raw)
			}
			continue
		}
		if err != nil || got != want {
			t.Fatalf("ParsePolicy(%q)=%q,%v want %q", raw, got, err, want)
		}
	}
}
