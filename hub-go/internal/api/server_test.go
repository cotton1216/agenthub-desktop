package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/cotton1216/compere-desktop/hub-go/internal/api"
	"github.com/cotton1216/compere-desktop/hub-go/internal/branchstore"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexlock"
	"github.com/cotton1216/compere-desktop/hub-go/internal/codexroute"
	"github.com/cotton1216/compere-desktop/hub-go/internal/runner"
)

type fakeProber struct {
	status codexlock.Status
}

func (f fakeProber) Probe(_ context.Context, threadID string) (codexlock.Status, error) {
	f.status.ThreadID = threadID
	return f.status, nil
}

func newTestServer(t *testing.T, token string) (*httptest.Server, *branchstore.Store) {
	t.Helper()
	st, err := branchstore.Open(filepath.Join(t.TempDir(), "hub-go.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	prober := fakeProber{status: codexlock.Status{Exists: true, Locked: true, HolderPID: 37340}}
	router := codexroute.NewRouter(prober)
	router.DefaultWait = 20 * time.Millisecond
	router.PollInterval = 5 * time.Millisecond
	srv := api.New(api.Deps{Router: router, Branches: st, Token: token})
	return httptest.NewServer(srv.Handler()), st
}

func TestHealthAndLockStatus(t *testing.T) {
	srv, _ := newTestServer(t, "")
	defer srv.Close()

	res, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("health status=%d", res.StatusCode)
	}

	res, err = http.Get(srv.URL + "/v1/codex/locks/01a2c6c1-d386-7202-a68e-a7cbcbab4e98")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("lock status=%d", res.StatusCode)
	}
	var status codexlock.Status
	if err := json.NewDecoder(res.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	if !status.Locked || status.HolderPID != 37340 {
		t.Fatalf("unexpected status: %+v", status)
	}
}

func TestPlanQueueBusyAndExplicitFork(t *testing.T) {
	srv, _ := newTestServer(t, "")
	defer srv.Close()

	body := map[string]any{
		"threadId":       "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		"policy":         "queue",
		"waitTimeoutMs":  20,
		"pollIntervalMs": 5,
	}
	res, err := http.Post(srv.URL+"/v1/codex/turns/plan", "application/json", mustJSON(t, body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("queue busy status=%d", res.StatusCode)
	}
	var busy map[string]any
	if err := json.NewDecoder(res.Body).Decode(&busy); err != nil {
		t.Fatal(err)
	}
	errObj, _ := busy["error"].(map[string]any)
	if errObj["code"] != "codex-lock-busy" || errObj["silentForkDisabled"] != true {
		t.Fatalf("unexpected busy response: %+v", busy)
	}

	body["policy"] = "ephemeral-fork"
	res, err = http.Post(srv.URL+"/v1/codex/turns/plan", "application/json", mustJSON(t, body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("explicit fork status=%d", res.StatusCode)
	}
	var decision codexroute.Decision
	if err := json.NewDecoder(res.Body).Decode(&decision); err != nil {
		t.Fatal(err)
	}
	if decision.Action != codexroute.ActionForkEphemeral {
		t.Fatalf("unexpected decision: %+v", decision)
	}
}

func TestBranchRunCreateAndList(t *testing.T) {
	srv, _ := newTestServer(t, "")
	defer srv.Close()

	body := map[string]any{
		"parentThreadId":  "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		"parentSessionId": "codex:01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		"mode":            "ephemeral",
		"reason":          "explicit-test",
		"policy":          "ephemeral-fork",
		"promptExcerpt":   "测试",
	}
	res, err := http.Post(srv.URL+"/v1/codex/branch-runs", "application/json", mustJSON(t, body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create status=%d", res.StatusCode)
	}

	res, err = http.Get(srv.URL + "/v1/codex/branch-runs?parentThreadId=01a2c6c1-d386-7202-a68e-a7cbcbab4e98")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("list status=%d", res.StatusCode)
	}
	var list struct {
		Items []branchstore.BranchRun `json:"items"`
		Count int                     `json:"count"`
	}
	if err := json.NewDecoder(res.Body).Decode(&list); err != nil {
		t.Fatal(err)
	}
	if list.Count != 1 || len(list.Items) != 1 || list.Items[0].Reason != "explicit-test" {
		t.Fatalf("unexpected list: %+v", list)
	}
}

func TestTokenAuthRequired(t *testing.T) {
	srv, _ := newTestServer(t, "secret-token")
	defer srv.Close()

	res, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", res.StatusCode)
	}

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/healthz", nil)
	req.Header.Set("Authorization", "Bearer secret-token")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("authorized status=%d", res.StatusCode)
	}
}

func mustJSON(t *testing.T, v any) *bytes.Reader {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(b)
}

type fakeRunExecutor struct{}

func (fakeRunExecutor) ResumeThread(context.Context, string, string, string) error { return nil }
func (fakeRunExecutor) ForkThread(context.Context, string, string, string, bool) (string, error) {
	return "fork-1", nil
}
func (fakeRunExecutor) RunTurn(context.Context, string, string, string, string, string, time.Duration) (string, error) {
	return "go-hub-ok", nil
}
func (fakeRunExecutor) InjectItems(context.Context, string, []map[string]any) error { return nil }
func (fakeRunExecutor) Unsubscribe(context.Context, string) error                   { return nil }
func (fakeRunExecutor) Archive(context.Context, string) error                       { return nil }

func TestRunTurnWithInjectedExecutor(t *testing.T) {
	st, err := branchstore.Open(filepath.Join(t.TempDir(), "hub-go.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	router := codexroute.NewRouter(fakeProber{status: codexlock.Status{Exists: true, Locked: false}})
	runRunner := runner.New(router, st)
	srv := api.New(api.Deps{
		Router:   router,
		Branches: st,
		Runner:   runRunner,
		NewExecutor: func(context.Context, string) (runner.CodexExecutor, func(), error) {
			return fakeRunExecutor{}, func() {}, nil
		},
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	body := map[string]any{
		"threadId": "01a2c6c1-d386-7202-a68e-a7cbcbab4e98",
		"workdir":  "/tmp/demo",
		"prompt":   "继续",
		"policy":   "queue",
	}
	res, err := http.Post(ts.URL+"/v1/codex/turns/run", "application/json", mustJSON(t, body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("run status=%d", res.StatusCode)
	}
	var result runner.Result
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if result.Text != "go-hub-ok" || result.ExecutionThreadID != result.ParentThreadID {
		t.Fatalf("unexpected result: %+v", result)
	}
}
