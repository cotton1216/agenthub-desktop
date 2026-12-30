package runner

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/branchstore"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
)

type fakeProber struct {
	status codexlock.Status
}

func (f fakeProber) Probe(_ context.Context, threadID string) (codexlock.Status, error) {
	f.status.ThreadID = threadID
	return f.status, nil
}

type fakeExecutor struct {
	resumeCalls []string
	forkCalls   []forkCall
	runCalls    []runCall
	injectCalls []injectCall
	forkID      string
	runText     string
	injectErr   error
}

type injectCall struct {
	threadID string
	items    []map[string]any
}

type forkCall struct {
	parent    string
	workdir   string
	title     string
	ephemeral bool
}

type runCall struct {
	threadID string
	prompt   string
}

func (e *fakeExecutor) ResumeThread(_ context.Context, threadID, _, _ string) error {
	e.resumeCalls = append(e.resumeCalls, threadID)
	return nil
}

func (e *fakeExecutor) ForkThread(_ context.Context, parent, workdir, title string, ephemeral bool) (string, error) {
	e.forkCalls = append(e.forkCalls, forkCall{parent: parent, workdir: workdir, title: title, ephemeral: ephemeral})
	if e.forkID != "" {
		return e.forkID, nil
	}
	return "01a2c6d0-7795-7fa0-aed0-7be0c4833930", nil
}

func (e *fakeExecutor) RunTurn(_ context.Context, threadID, _, prompt, _, _ string, _ time.Duration) (string, error) {
	e.runCalls = append(e.runCalls, runCall{threadID: threadID, prompt: prompt})
	if e.runText != "" {
		return e.runText, nil
	}
	return "done", nil
}

func (e *fakeExecutor) InjectItems(_ context.Context, threadID string, items []map[string]any) error {
	e.injectCalls = append(e.injectCalls, injectCall{threadID: threadID, items: items})
	return e.injectErr
}

func (e *fakeExecutor) Unsubscribe(context.Context, string) error { return nil }
func (e *fakeExecutor) Archive(context.Context, string) error     { return nil }

func newRunner(t *testing.T, locked bool) (*Runner, *branchstore.Store, *fakeExecutor) {
	t.Helper()
	st, err := branchstore.Open(filepath.Join(t.TempDir(), "hub-go.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	status := codexlock.Status{Exists: true, Locked: locked}
	if locked {
		status.HolderPID = 37340
	}
	router := codexroute.NewRouter(fakeProber{status: status})
	return New(router, st), st, &fakeExecutor{}
}

func TestRunOnOriginalThreadWhenUnlocked(t *testing.T) {
	r, st, exec := newRunner(t, false)
	ctx := context.Background()
	result, err := r.Run(ctx, Request{
		Request: codexroute.Request{
			ThreadID: "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
			Workdir:  "/tmp/demo",
			Prompt:   "继续统筹",
			Policy:   codexroute.PolicyQueue,
		},
		ParentSessionID: "codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Title:           "ADP｜总统筹（接管）",
	}, exec)
	if err != nil {
		t.Fatal(err)
	}
	if result.ExecutionThreadID != result.ParentThreadID || result.ViaFork {
		t.Fatalf("unexpected result: %+v", result)
	}
	if len(exec.runCalls) != 1 || exec.runCalls[0].threadID != result.ParentThreadID {
		t.Fatalf("run calls=%+v", exec.runCalls)
	}
	runs, err := st.ListByParent(ctx, result.ParentThreadID, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 0 {
		t.Fatalf("expected no branch audit for original run, got %+v", runs)
	}
}

func TestExplicitEphemeralForkIsAuditedAndStillBelongsToParent(t *testing.T) {
	r, st, exec := newRunner(t, true)
	ctx := context.Background()
	result, err := r.Run(ctx, Request{
		Request: codexroute.Request{
			ThreadID:    "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
			Workdir:     "/tmp/demo",
			Prompt:      "手机继续发消息",
			Policy:      codexroute.PolicyEphemeralFork,
			ClientMsgID: "c-mobile-1",
		},
		ParentSessionID: "codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Title:           "ADP｜总统筹（接管）",
	}, exec)
	if err != nil {
		t.Fatal(err)
	}
	if !result.ViaFork || !result.Ephemeral || result.ForkThreadID != "01a2c6d0-7795-7fa0-aed0-7be0c4833930" {
		t.Fatalf("unexpected fork result: %+v", result)
	}
	if result.ParentThreadID != "01a2c6c1-d386-7202-a68e-a7cbcbab4e98" {
		t.Fatalf("parent must remain original thread, got %s", result.ParentThreadID)
	}
	if len(exec.forkCalls) != 1 || !exec.forkCalls[0].ephemeral {
		t.Fatalf("fork calls=%+v", exec.forkCalls)
	}
	if len(exec.runCalls) != 1 || exec.runCalls[0].threadID != result.ForkThreadID {
		t.Fatalf("turn must execute on fork: %+v", exec.runCalls)
	}
	if result.WritebackStatus != branchstore.WritebackPending || result.WritebackError == "" {
		t.Fatalf("expected locked parent writeback pending, result=%+v", result)
	}
	if len(exec.injectCalls) != 0 {
		t.Fatalf("must not inject while parent writer lock is held: %+v", exec.injectCalls)
	}
	runs, err := st.ListByParent(ctx, result.ParentThreadID, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 1 {
		t.Fatalf("expected one audit run, got %d", len(runs))
	}
	run := runs[0]
	if run.ForkThreadID != result.ForkThreadID || run.Status != branchstore.StatusArchived || run.ClientMsgID != "c-mobile-1" {
		t.Fatalf("unexpected audit run: %+v", run)
	}
	if run.WritebackStatus != branchstore.WritebackPending || run.WritebackItems != 0 || run.Workdir != "/tmp/demo" {
		t.Fatalf("unexpected writeback audit: %+v", run)
	}
}

func TestInjectWritebackResumesParentAndUnsubscribes(t *testing.T) {
	st, err := branchstore.Open(filepath.Join(t.TempDir(), "hub-go.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	run, err := st.Create(context.Background(), branchstore.BranchRun{
		ParentThreadID: "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		ForkThreadID:   "01a2c6d0-7795-7fa0-aed0-7be0c4833930",
		Workdir:        "/tmp/demo",
		Mode:           branchstore.ModeEphemeral,
		Status:         branchstore.StatusCompleted,
		PromptExcerpt:  "手机输入",
		ResultExcerpt:  "分支结果",
	})
	if err != nil {
		t.Fatal(err)
	}
	exec := &fakeExecutor{}
	r := New(nil, st)
	status, msg, items := r.injectWriteback(context.Background(), run, exec, "手机输入", "分支结果")
	if status != branchstore.WritebackSucceeded || msg != "" || items != 2 {
		t.Fatalf("unexpected writeback result: %s %q %d", status, msg, items)
	}
	if len(exec.resumeCalls) != 1 || exec.resumeCalls[0] != run.ParentThreadID {
		t.Fatalf("expected parent resume, got %+v", exec.resumeCalls)
	}
	if len(exec.injectCalls) != 1 || exec.injectCalls[0].threadID != run.ParentThreadID || len(exec.injectCalls[0].items) != 2 {
		t.Fatalf("unexpected inject calls: %+v", exec.injectCalls)
	}
}

func TestFailedWritebackIsPersistedAndDoesNotHideForkResult(t *testing.T) {
	st, err := branchstore.Open(filepath.Join(t.TempDir(), "hub-go.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	run, err := st.Create(context.Background(), branchstore.BranchRun{
		ParentThreadID: "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		ForkThreadID:   "01a2c6d0-7795-7fa0-aed0-7be0c4833930",
		Workdir:        "/tmp/demo",
		Mode:           branchstore.ModeEphemeral,
		Status:         branchstore.StatusCompleted,
	})
	if err != nil {
		t.Fatal(err)
	}
	exec := &fakeExecutor{injectErr: context.DeadlineExceeded}
	r := New(nil, st)
	status, msg, _ := r.injectWriteback(context.Background(), run, exec, "手机输入", "分支结果")
	if status != branchstore.WritebackFailed || msg == "" {
		t.Fatalf("expected failed writeback, got %s %q", status, msg)
	}
	updated, err := st.Get(context.Background(), run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.WritebackStatus != branchstore.WritebackFailed || updated.WritebackError == "" {
		t.Fatalf("expected failed writeback persisted: %+v", updated)
	}
}

func TestQueueTimeoutDoesNotExecute(t *testing.T) {
	r, _, exec := newRunner(t, true)
	r.Router.DefaultWait = 20 * time.Millisecond
	r.Router.PollInterval = 5 * time.Millisecond
	_, err := r.Run(context.Background(), Request{
		Request: codexroute.Request{
			ThreadID:    "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
			Policy:      codexroute.PolicyQueue,
			WaitTimeout: 20,
		},
	}, exec)
	var busy *codexlock.BusyError
	if err == nil || !asBusy(err, &busy) {
		t.Fatalf("expected busy error, got %v", err)
	}
	if len(exec.forkCalls) != 0 || len(exec.runCalls) != 0 {
		t.Fatalf("queue timeout must not fork/run: %+v %+v", exec.forkCalls, exec.runCalls)
	}
}

func asBusy(err error, target **codexlock.BusyError) bool {
	for err != nil {
		if b, ok := err.(*codexlock.BusyError); ok {
			*target = b
			return true
		}
		type unwrapper interface{ Unwrap() error }
		u, ok := err.(unwrapper)
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}
