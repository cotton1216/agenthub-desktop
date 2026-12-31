package sessioncollect

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testUUID = "01a2c6c1-d386-7202-a68e-a7cbcbab4e98"

func rolloutName(uuid string, stamp string) string {
	return "rollout-" + stamp + "-" + uuid + ".jsonl"
}

func writeRollout(t *testing.T, dir, name string, records []map[string]any, mtime time.Time) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	var b strings.Builder
	for _, rec := range records {
		raw, err := json.Marshal(rec)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(raw)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	if !mtime.IsZero() {
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func metaRecord(uuid, cwd string) map[string]any {
	return map[string]any{
		"timestamp": "2026-12-31T10:00:00.000Z",
		"type":      "session_meta",
		"payload": map[string]any{
			"id": uuid, "session_id": uuid, "cwd": cwd,
			"model_provider": "custom", "originator": "Codex Desktop", "cli_version": "0.180.0",
		},
	}
}

func msgRecord(ts, role, id, text string, extra map[string]any) map[string]any {
	payload := map[string]any{
		"type": "message", "role": role, "id": id,
		"content": []any{map[string]any{"type": "input_text", "text": text}},
	}
	for k, v := range extra {
		payload[k] = v
	}
	return map[string]any{"timestamp": ts, "type": "response_item", "payload": payload}
}

func reasoningRecord(ts, text string) map[string]any {
	return map[string]any{
		"timestamp": ts, "type": "response_item",
		"payload": map[string]any{
			"type":    "reasoning",
			"summary": []any{map[string]any{"type": "summary_text", "text": text}},
		},
	}
}

func toolCallRecord(ts, callID, name, args string) map[string]any {
	return map[string]any{
		"timestamp": ts, "type": "response_item",
		"payload": map[string]any{"type": "function_call", "call_id": callID, "name": name, "arguments": args},
	}
}

func toolOutputRecord(ts, callID, output string, isErr bool) map[string]any {
	return map[string]any{
		"timestamp": ts, "type": "response_item",
		"payload": map[string]any{
			"type": "function_call_output", "call_id": callID, "output": output, "is_error": isErr,
		},
	}
}

func TestCodexThreadIDFromPath(t *testing.T) {
	got := CodexThreadIDFromPath("/x/2026/12/30/" + rolloutName(testUUID, "2026-12-30T19-42-01"))
	if got != testUUID {
		t.Fatalf("uuid mismatch: %q", got)
	}
	if CodexThreadIDFromPath("/x/other.jsonl") != "" {
		t.Fatal("expected empty id for unrelated file")
	}
}

func TestParseRolloutFiltersRolesAndAttachesReasoning(t *testing.T) {
	dir := t.TempDir()
	records := []map[string]any{
		metaRecord(testUUID, "/Users/binny/workspace-sdd"),
		msgRecord("2026-12-31T10:00:01.000Z", "developer", "d1", "系统开发者指令不应进主表", nil),
		msgRecord("2026-12-31T10:00:02.000Z", "user", "u1", "帮我梳理发布清单", nil),
		reasoningRecord("2026-12-31T10:00:03.000Z", "先看变更范围"),
		msgRecord("2026-12-31T10:00:04.000Z", "assistant", "a1", "好的，先列三项", nil),
		toolCallRecord("2026-12-31T10:00:05.000Z", "call-1", "shell", `{"command":"git status"}`),
		toolOutputRecord("2026-12-31T10:00:06.000Z", "call-1", "On branch feat/x", false),
	}
	path := writeRollout(t, dir, rolloutName(testUUID, "2026-12-31T10-00-00"), records, time.Now())
	parsed, err := ParseCodexSessionFile(path, FileInfo{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if parsed.ExternalID != testUUID || parsed.Cwd != "/Users/binny/workspace-sdd" {
		t.Fatalf("meta not parsed: %#v", parsed)
	}
	if len(parsed.Messages) != 2 {
		t.Fatalf("developer must be dropped, got %d: %#v", len(parsed.Messages), parsed.Messages)
	}
	if parsed.Messages[0].Role != "user" || parsed.Messages[0].Text != "帮我梳理发布清单" {
		t.Fatalf("unexpected first message: %#v", parsed.Messages[0])
	}
	assistant := parsed.Messages[1]
	if assistant.Role != "assistant" || assistant.Text != "好的，先列三项" {
		t.Fatalf("unexpected assistant message: %#v", assistant)
	}
	if assistant.Meta == nil {
		t.Fatal("assistant meta missing")
	}
	blocks, _ := assistant.Meta["blocks"].([]map[string]any)
	if len(blocks) != 2 || blocks[0]["type"] != "reasoning" || blocks[0]["text"] != "先看变更范围" || blocks[1]["type"] != "text" {
		t.Fatalf("reasoning must precede text in meta.blocks: %#v", assistant.Meta["blocks"])
	}
	if len(parsed.ToolEvents) != 2 {
		t.Fatalf("expected call+result, got %d", len(parsed.ToolEvents))
	}
	call := parsed.ToolEvents[0]
	if call.Type != "tool-call" || call.Name != "shell" || !strings.Contains(call.Input, "git status") || call.CallID != "call-1" {
		t.Fatalf("bad tool call: %#v", call)
	}
	result := parsed.ToolEvents[1]
	if result.Type != "tool-result" || result.Output != "On branch feat/x" || result.IsError {
		t.Fatalf("bad tool result: %#v", result)
	}
	if parsed.Title != "帮我梳理发布清单" {
		t.Fatalf("title should come from first real user text: %q", parsed.Title)
	}
}

func TestParseStripsEnvironmentContextAndNoiseTitle(t *testing.T) {
	dir := t.TempDir()
	noise := `<environment_context>
<workdir>/tmp</workdir>
</environment_context>
真正的问题是什么？`
	records := []map[string]any{
		metaRecord(testUUID, "/tmp"),
		msgRecord("2026-12-31T10:00:01.000Z", "user", "u1", noise, nil),
	}
	path := writeRollout(t, dir, rolloutName(testUUID, "2026-12-31T10-00-00"), records, time.Now())
	parsed, err := ParseCodexSessionFile(path, FileInfo{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if got := parsed.Messages[0].Text; got != "真正的问题是什么？" {
		t.Fatalf("environment block not stripped: %q", got)
	}
	if parsed.Title != "真正的问题是什么？" {
		t.Fatalf("noise must not become title: %q", parsed.Title)
	}
}

func TestParseImagesAcceptsRasterRejectsSVG(t *testing.T) {
	// 1x1 transparent PNG
	png := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	dir := t.TempDir()
	records := []map[string]any{
		metaRecord(testUUID, "/tmp"),
		{
			"timestamp": "2026-12-31T10:00:01.000Z", "type": "response_item",
			"payload": map[string]any{
				"type": "message", "role": "user", "id": "u1",
				"content": []any{
					map[string]any{"type": "input_text", "text": "看图"},
					map[string]any{"type": "input_image", "image_url": "data:image/png;base64," + png},
					map[string]any{"type": "input_image", "image_url": "data:image/svg+xml;base64,PHN2Zy8+"},
				},
			},
		},
	}
	path := writeRollout(t, dir, rolloutName(testUUID, "2026-12-31T10-00-00"), records, time.Now())
	parsed, err := ParseCodexSessionFile(path, FileInfo{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	images, _ := parsed.Messages[0].Meta["images"].([]map[string]any)
	if len(images) != 1 || images[0]["mime"] != "png" {
		t.Fatalf("only valid raster image kept: %#v", parsed.Messages[0].Meta)
	}
}

func TestRedactSecretsMasksCredentials(t *testing.T) {
	in := "token=abc1234567890 and sk-abcdefghijklmnop1234 and Bearer abcdefghijklmnopqrstuvwxyz"
	out := redactSecrets(in)
	if strings.Contains(out, "abc1234567890") || strings.Contains(out, "sk-abcdefghijklmnop1234") || strings.Contains(out, "abcdefghijklmnopqrstuvwxyz") {
		t.Fatalf("secret leaked: %s", out)
	}
	if !strings.Contains(out, secretMask) {
		t.Fatalf("mask missing: %s", out)
	}
}

func TestListCodexSessionFilesLimitAndOrder(t *testing.T) {
	dir := t.TempDir()
	base := time.Now()
	uuids := []string{
		"01a2c6c1-d386-7202-a68e-a7cbcbab4e91",
		"01a2c6c1-d386-7202-a68e-a7cbcbab4e92",
		"01a2c6c1-d386-7202-a68e-a7cbcbab4e93",
	}
	for i, u := range uuids {
		name := rolloutName(u, "2026-12-31T10-00-0"+string(rune('0'+i)))
		writeRollout(t, dir, name, []map[string]any{metaRecord(u, "/tmp")}, base.Add(time.Duration(i)*time.Minute))
	}
	files, total, truncated := ListCodexSessionFiles(dir, 2)
	if total != 3 || !truncated || len(files) != 2 {
		t.Fatalf("unexpected listing: total=%d truncated=%v len=%d", total, truncated, len(files))
	}
	if files[0].MtimeMS < files[1].MtimeMS {
		t.Fatal("files must be mtime desc")
	}
}

func TestParseTailReadsHeadMetaAndTail(t *testing.T) {
	dir := t.TempDir()
	records := []map[string]any{
		metaRecord(testUUID, "/tmp"),
		msgRecord("2026-12-31T10:00:01.000Z", "user", "u1", "尾部解析消息", nil),
		msgRecord("2026-12-31T10:00:02.000Z", "assistant", "a1", "尾部回复", nil),
	}
	path := writeRollout(t, dir, rolloutName(testUUID, "2026-12-31T10-00-00"), records, time.Now())
	fi := FileInfo{Path: path}
	st, _ := os.Stat(path)
	fi.Size = st.Size()
	fi.MtimeMS = st.ModTime().UnixMilli()
	parsed, err := ParseCodexSessionTail(path, fi, 8*1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.ExternalID != testUUID || len(parsed.Messages) != 2 {
		t.Fatalf("tail parse failed: %#v", parsed)
	}
}
