package branchstore

import (
	"context"
	"path/filepath"
	"testing"
)

func TestBranchRunLifecycleAndList(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "hub-go.sqlite")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()

	run, err := st.Create(ctx, BranchRun{
		ParentSessionID: "codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		ParentThreadID:  "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		Mode:            ModeEphemeral,
		Reason:          "lock-timeout-explicit",
		Policy:          "ephemeral-fork",
		ClientMsgID:     "c-1",
		PromptExcerpt:   "继续统筹",
		HolderPID:       37340,
		WaitedMS:        60000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if run.ID == "" || run.Status != StatusPlanned {
		t.Fatalf("unexpected created run: %+v", run)
	}

	if err := st.MarkForkCreated(ctx, run.ID, "01a2c6d0-7795-7fa0-aed0-7be0c4833930"); err != nil {
		t.Fatal(err)
	}
	if err := st.Complete(ctx, run.ID, "已在分支完成"); err != nil {
		t.Fatal(err)
	}

	got, err := st.Get(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ForkThreadID != "01a2c6d0-7795-7fa0-aed0-7be0c4833930" || got.Status != StatusCompleted {
		t.Fatalf("unexpected final run: %+v", got)
	}

	items, err := st.ListByParent(ctx, "01a2c6c1-d386-7202-a68e-a7cbcbab4e98", "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ID != run.ID {
		t.Fatalf("expected one branch run, got %+v", items)
	}

	// 重新打开验证持久化。
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	items, err = st2.ListByParent(ctx, "", "codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ResultExcerpt != "已在分支完成" {
		t.Fatalf("reopen lost data: %+v", items)
	}
}
