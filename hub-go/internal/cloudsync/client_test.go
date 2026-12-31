package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHTTPClientPushAndChanges(t *testing.T) {
	var gotAuth, gotContentType, gotPath, gotQuery string
	var gotBody PushRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotContentType = r.Header.Get("Content-Type")
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/cloud/v1/push":
			_, _ = io.WriteString(w, `{"ok":true,"sessionsUpserted":1,"messagesUpserted":2,"serverTime":999}`)
		case "/cloud/v1/changes":
			_, _ = io.WriteString(w, `{"ok":true,"nextCursor":42,"hasMore":false,"changes":[{"changeId":42,"deviceId":"d1","originId":"o1","rev":1,"at":1}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := NewHTTPClient(&Config{ServerURL: srv.URL, Token: "ahcs_secret_token_0123456789"})
	res, err := c.Push(context.Background(), &PushRequest{
		Device:   PushDevice{DeviceID: "dev-1", Name: "Mac", Platform: "darwin"},
		Sessions: []PushSession{{OriginID: "s1", AgentType: "codex", FullSnapshot: true, Messages: []PushMessage{{Seq: 1, Role: "user", Body: "hi"}}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.SessionsUpserted != 1 || res.MessagesUpserted != 2 {
		t.Fatalf("bad push result %+v", res)
	}
	if gotAuth != "Bearer ahcs_secret_token_0123456789" || !strings.HasPrefix(gotContentType, "application/json") {
		t.Fatalf("bad headers auth=%q ct=%q", gotAuth, gotContentType)
	}
	if gotPath != "/cloud/v1/push" || gotBody.Device.DeviceID != "dev-1" || len(gotBody.Sessions) != 1 {
		t.Fatalf("bad push request path=%s body=%+v", gotPath, gotBody)
	}

	ch, err := c.PullChanges(context.Background(), 10, 200)
	if err != nil {
		t.Fatal(err)
	}
	if ch.NextCursor != 42 || len(ch.Changes) != 1 || ch.Changes[0].OriginID != "o1" {
		t.Fatalf("bad changes %+v", ch)
	}
	if gotPath != "/cloud/v1/changes" || !strings.Contains(gotQuery, "since=10") || !strings.Contains(gotQuery, "limit=200") {
		t.Fatalf("bad changes query path=%s query=%s", gotPath, gotQuery)
	}
}

func TestHTTPClientMessagesQueryAnd401(t *testing.T) {
	var gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery = r.URL.RawQuery
		if r.URL.Path == "/cloud/v1/messages" {
			_, _ = io.WriteString(w, `{"ok":true,"maxSeq":3,"session":{"deviceId":"d","originId":"o","title":"T"},"messages":[{"seq":1,"role":"user","body":"a"},{"seq":2,"role":"assistant","body":"b"},{"seq":3,"role":"user","body":"c"}]}`)
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"message":"invalid token"}}`)
	}))
	defer srv.Close()

	c := NewHTTPClient(&Config{ServerURL: srv.URL, Token: "ahcs_x"})
	out, err := c.GetMessages(context.Background(), "d", "o", 0, 500)
	if err != nil {
		t.Fatal(err)
	}
	if out.MaxSeq != 3 || len(out.Messages) != 3 || out.Session.Title != "T" {
		t.Fatalf("bad messages %+v", out)
	}
	if !strings.Contains(gotQuery, "deviceId=d") || !strings.Contains(gotQuery, "originId=o") || !strings.Contains(gotQuery, "fromSeq=0") || !strings.Contains(gotQuery, "limit=500") {
		t.Fatalf("bad query: %s", gotQuery)
	}

	_, err = c.Me(context.Background())
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusUnauthorized {
		t.Fatalf("expected APIError 401, got %v", err)
	}
	if !strings.Contains(apiErr.Message, "invalid token") {
		t.Fatalf("error message not parsed: %+v", apiErr)
	}
}

func TestHTTPClientEmptyBaseURL(t *testing.T) {
	c := NewHTTPClient(&Config{ServerURL: "", Token: "ahcs_x"})
	if _, err := c.Me(context.Background()); err == nil {
		t.Fatal("empty base URL should error")
	}
}
