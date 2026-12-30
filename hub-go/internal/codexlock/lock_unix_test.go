//go:build !windows

package codexlock

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

func TestValidThreadID(t *testing.T) {
	valid := "01a2c6c1-d386-7202-a68e-a7cbcbab4e98"
	if !ValidThreadID(valid) {
		t.Fatalf("expected UUID to be valid: %s", valid)
	}
	for _, invalid := range []string{"", "../etc/passwd", "01a2c6c1", "not-a-uuid", "01a2c6c1-d386-7202-a68e-a7cbcbab4e98/../x"} {
		if ValidThreadID(invalid) {
			t.Fatalf("expected invalid thread id: %q", invalid)
		}
	}
}

func TestProbeMissingLockIsUnlocked(t *testing.T) {
	dir := t.TempDir()
	p := New(dir)
	status, err := p.Probe(context.Background(), "01a2c6c1-d386-7202-a68e-a7cbcbab4e98")
	if err != nil {
		t.Fatalf("probe missing lock: %v", err)
	}
	if status.Exists || status.Locked {
		t.Fatalf("expected missing unlocked lock, got %+v", status)
	}
}

func TestProbeDetectsHeldFlock(t *testing.T) {
	dir := t.TempDir()
	id := "01a2c6c1-d386-7202-a68e-a7cbcbab4e98"
	path := filepath.Join(dir, id+".lock")
	holder, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	if err := syscall.Flock(int(holder.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatalf("acquire test flock: %v", err)
	}
	defer syscall.Flock(int(holder.Fd()), syscall.LOCK_UN)

	p := New(dir)
	p.ResolveHolder = func(string) (int, error) { return 4242, nil }
	status, err := p.Probe(context.Background(), id)
	if err != nil {
		t.Fatalf("probe held lock: %v", err)
	}
	if !status.Exists || !status.Locked {
		t.Fatalf("expected locked status, got %+v", status)
	}
	if status.HolderPID != 4242 {
		t.Fatalf("expected holder pid 4242, got %d", status.HolderPID)
	}
}

func TestProbeDoesNotHoldLockAfterSuccess(t *testing.T) {
	dir := t.TempDir()
	id := "01a2c6c1-d386-7202-a68e-a7cbcbab4e98"
	path := filepath.Join(dir, id+".lock")
	if err := os.WriteFile(path, []byte{}, 0o600); err != nil {
		t.Fatal(err)
	}
	p := New(dir)
	status, err := p.Probe(context.Background(), id)
	if err != nil || status.Locked {
		t.Fatalf("expected unlocked status, got %+v err=%v", status, err)
	}

	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatalf("probe left lock held: %v", err)
	}
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}

func TestLsofHolderExcludesProbeSelf(t *testing.T) {
	if _, err := exec.LookPath("lsof"); err != nil {
		t.Skip("lsof not available")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "holder.lock")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	pid, err := LsofHolder(path)
	if err != nil {
		t.Fatal(err)
	}
	if pid != os.Getpid() {
		t.Fatalf("expected current test pid %d, got %d", os.Getpid(), pid)
	}
}
