package sessioncollect

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var threadIDRe = regexp.MustCompile(`(?i)^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^_]+)?\.jsonl$`)

var (
	envContextBlockRe = regexp.MustCompile(`(?is)<environment_context\b[^>]*>.*?</environment_context>`)
	envContextOpenRe  = regexp.MustCompile(`(?is)<environment_context\b[^>]*$`)
	dataImageRe       = regexp.MustCompile(`(?i)^data:image/(png|jpe?g|gif|webp);base64,`)
)

var noisePrefixes = []string{
	"# agents.md instructions",
	"<environment_context",
	"<external_automation_run",
	"<heartbeat",
	"<turn_aborted",
	"runtime-owned execution context",
}

// CodexThreadIDFromPath 从 rollout 文件名提取线程 UUID。
func CodexThreadIDFromPath(filePath string) string {
	m := threadIDRe.FindStringSubmatch(filepath.Base(filePath))
	if m == nil {
		return ""
	}
	return strings.ToLower(m[1])
}

func isCodexNoiseText(text string) bool {
	if strings.TrimSpace(text) == "" {
		return true
	}
	head := strings.TrimSpace(strings.ToLower(text))
	for _, p := range noisePrefixes {
		if strings.HasPrefix(head, strings.ToLower(p)) {
			return true
		}
	}
	return false
}

// stripEnvironmentContextBlocks 删除独立的 <environment_context> 注入块；
// 若与真实输入同条则只剥离环境块、保留正文。
func stripEnvironmentContextBlocks(text string) string {
	if text == "" || !strings.Contains(strings.ToLower(text), "<environment_context") {
		return text
	}
	text = envContextBlockRe.ReplaceAllString(text, "")
	text = envContextOpenRe.ReplaceAllString(text, "")
	return strings.TrimSpace(text)
}

func cleanTitle(raw string) string {
	text := strings.TrimSpace(redactSecrets(raw))
	text = strings.Join(strings.Fields(text), " ")
	if text == "" {
		return ""
	}
	return truncateRunes(text, 200, "…")
}

func cleanHumanTitle(raw string) string {
	text := cleanTitle(raw)
	if text != "" && !isCodexNoiseText(text) {
		return text
	}
	return ""
}

// parseTime 兼容毫秒/秒时间戳与 RFC3339 字符串，统一返回毫秒。
func parseTime(v any) int64 {
	switch x := v.(type) {
	case float64:
		if x <= 0 {
			return 0
		}
		if x > 1e12 {
			return int64(x)
		}
		return int64(x * 1000)
	case int64:
		if x > 1e12 {
			return x
		}
		return x * 1000
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0
		}
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return t.UnixMilli()
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t.UnixMilli()
		}
		if n, err := strconv.ParseFloat(s, 64); err == nil {
			if n > 1e12 {
				return int64(n)
			}
			return int64(n * 1000)
		}
	}
	return 0
}

// ListCodexSessionFiles 递归收集 rollout JSONL，按 mtime 倒序，最多 limit 个。
func ListCodexSessionFiles(directory string, limit int) ([]FileInfo, int, bool) {
	if limit <= 0 {
		limit = MaxCodexFiles
	}
	files := make([]FileInfo, 0)
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if depth > maxDepth {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, entry := range entries {
			name := entry.Name()
			if strings.HasPrefix(name, ".") || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			full := filepath.Join(dir, name)
			if entry.IsDir() {
				walk(full, depth+1)
				continue
			}
			if !entry.Type().IsRegular() || !strings.HasSuffix(name, ".jsonl") {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				continue
			}
			files = append(files, FileInfo{
				Path:    full,
				MtimeMS: info.ModTime().UnixMilli(),
				Size:    info.Size(),
			})
		}
	}
	walk(directory, 0)
	sort.Slice(files, func(i, j int) bool {
		if files[i].MtimeMS != files[j].MtimeMS {
			return files[i].MtimeMS > files[j].MtimeMS
		}
		return files[i].Path > files[j].Path
	})
	total := len(files)
	truncated := total > limit
	if truncated {
		files = files[:limit]
	}
	return files, total, truncated
}

// ListSpecificCodexFiles 只收集显式给出且位于 sessions 目录之下的文件。
func ListSpecificCodexFiles(directory string, paths []string) []FileInfo {
	base, _ := filepath.Abs(directory)
	baseReal := base
	if real, err := filepath.EvalSymlinks(base); err == nil {
		baseReal = real
	}
	seen := map[string]bool{}
	files := make([]FileInfo, 0)
	for _, raw := range paths {
		if strings.TrimSpace(raw) == "" || !strings.HasSuffix(raw, ".jsonl") || strings.HasPrefix(filepath.Base(raw), ".") {
			continue
		}
		full, err := filepath.Abs(raw)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(base, full)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			if rel2, err2 := filepath.Rel(baseReal, full); err2 != nil || rel2 == ".." || strings.HasPrefix(rel2, ".."+string(os.PathSeparator)) {
				continue
			}
		}
		if seen[full] {
			continue
		}
		st, err := os.Lstat(full)
		if err != nil || !st.Mode().IsRegular() || st.Mode()&os.ModeSymlink != 0 {
			continue
		}
		seen[full] = true
		files = append(files, FileInfo{Path: full, MtimeMS: st.ModTime().UnixMilli(), Size: st.Size()})
	}
	return files
}

func messageText(payload map[string]any) string {
	blocks := asSlice(payload["content"])
	parts := make([]string, 0, len(blocks))
	for _, block := range blocks {
		switch b := block.(type) {
		case string:
			if strings.TrimSpace(b) != "" {
				parts = append(parts, b)
			}
		case map[string]any:
			if s := asString(b["text"]); strings.TrimSpace(s) != "" {
				parts = append(parts, s)
			}
		}
	}
	return strings.TrimSpace(strings.Join(parts, "\n"))
}

// parseDataImageURL 校验并规范化 data:image 光栅图片，拒绝 SVG/坏 base64/魔数不符。
func parseDataImageURL(raw string) (string, string, bool) {
	if raw == "" || len(raw) > MaxDataImageChars {
		return "", "", false
	}
	m := dataImageRe.FindStringSubmatch(raw)
	if m == nil {
		return "", "", false
	}
	declared := strings.ToLower(m[1])
	if declared == "jpg" {
		declared = "jpeg"
	}
	comma := strings.IndexByte(raw, ',')
	b64 := strings.ReplaceAll(raw[comma+1:], " ", "")
	b64 = strings.ReplaceAll(b64, "\n", "")
	b64 = strings.ReplaceAll(b64, "\r", "")
	if b64 == "" || len(b64)%4 == 1 || !base64Valid(b64) {
		return "", "", false
	}
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(decoded) == 0 {
		return "", "", false
	}
	sniffed := sniffRasterMime(decoded)
	if sniffed == "" || sniffed != declared {
		return "", "", false
	}
	return "data:" + sniffed + ";base64," + b64, sniffed, true
}

func base64Valid(s string) bool {
	for _, r := range s {
		if !(r >= 'A' && r <= 'Z') && !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9') && r != '+' && r != '/' && r != '=' {
			return false
		}
	}
	return true
}

func sniffRasterMime(b []byte) string {
	switch {
	case len(b) >= 8 && bytes.Equal(b[:8], []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}):
		return "png"
	case len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF:
		return "jpeg"
	case len(b) >= 6 && (string(b[:6]) == "GIF87a" || string(b[:6]) == "GIF89a"):
		return "gif"
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return "webp"
	default:
		return ""
	}
}

func messageImages(payload map[string]any) []map[string]any {
	blocks := asSlice(payload["content"])
	images := make([]map[string]any, 0, MaxCodexImages)
	for _, block := range blocks {
		b, ok := block.(map[string]any)
		if !ok || asString(b["type"]) != "input_image" {
			continue
		}
		raw := asString(b["image_url"])
		if raw == "" {
			if u, ok := b["image_url"].(map[string]any); ok {
				raw = asString(u["url"])
			}
		}
		dataURL, mime, ok := parseDataImageURL(raw)
		if !ok {
			continue
		}
		images = append(images, map[string]any{"src": dataURL, "mime": mime})
		if len(images) >= MaxCodexImages {
			break
		}
	}
	return images
}

func codexTitleFromMessages(messages []ChatMessage, fallback string) string {
	var first, anyMsg *ChatMessage
	for i := range messages {
		m := &messages[i]
		if m.Role == "user" && !isCodexNoiseText(m.Text) {
			first = m
			break
		}
		if anyMsg == nil && strings.TrimSpace(m.Text) != "" && !isCodexNoiseText(m.Text) {
			anyMsg = m
		}
	}
	chosen := first
	if chosen == nil {
		chosen = anyMsg
	}
	if chosen == nil {
		return fallback
	}
	flat := strings.Join(strings.Fields(chosen.Text), " ")
	if flat == "" {
		return fallback
	}
	return truncateRunes(flat, 80, "…")
}

type parsedState struct {
	meta           map[string]any
	firstMessageAt int64
	latestAt       int64
	messages       []ChatMessage
	toolEvents     []ToolEvent
}

// parseRolloutText 逐行解析 JSONL 文本。initialMeta 非空时（尾部解析）使用头部 meta。
func parseRolloutText(raw string, fileMtime int64, initialMeta map[string]any) parsedState {
	state := parsedState{meta: map[string]any{}}
	fixedMeta := initialMeta != nil
	if fixedMeta {
		state.meta = initialMeta
	}
	var pendingReasoning string

	reader := bufio.NewReaderSize(strings.NewReader(raw), 64*1024)
	for {
		line, err := reader.ReadString('\n')
		if line != "" {
			line = strings.TrimSpace(line)
			if line != "" {
				var record map[string]any
				if json.Unmarshal([]byte(line), &record) == nil {
					at := parseTime(record["timestamp"])
					if at > 0 {
						if state.latestAt == 0 || at > state.latestAt {
							state.latestAt = at
						}
					}
					recordType := asString(record["type"])
					if recordType == "session_meta" {
						if payload := asMap(record["payload"]); payload != nil && !fixedMeta {
							state.meta = payload
						}
					} else if recordType == "response_item" {
						if payload := asMap(record["payload"]); payload != nil {
							parseResponseItem(payload, at, &state, &pendingReasoning)
						}
					}
				}
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			break
		}
	}
	_ = fileMtime
	return state
}

func parseResponseItem(p map[string]any, at int64, state *parsedState, pendingReasoning *string) {
	switch asString(p["type"]) {
	case "reasoning":
		if rs := reasoningSummaryText(p["summary"]); rs != "" {
			if *pendingReasoning != "" {
				*pendingReasoning = *pendingReasoning + "\n" + rs
			} else {
				*pendingReasoning = rs
			}
		}
		return
	case "function_call", "custom_tool_call":
		callID := asString(p["call_id"])
		input := toolValueToText(firstNonNil(p["arguments"], p["input"]), MaxCodexToolInputChars)
		ev := ToolEvent{
			At: at, Type: "tool-call", CallID: callID,
			Name:  truncateRunes(asString(p["name"]), 120, ""),
			Input: input,
		}
		if callID != "" {
			ev.ExternalID = callID
		}
		state.toolEvents = append(state.toolEvents, ev)
		return
	case "function_call_output", "custom_tool_call_output":
		callID := asString(p["call_id"])
		output := toolValueToText(p["output"], MaxCodexToolOutputChars)
		ev := ToolEvent{
			At: at, Type: "tool-result", CallID: callID,
			Output:  output,
			IsError: asBool(p["is_error"]),
		}
		if callID != "" {
			ev.ExternalID = "out:" + callID
		}
		state.toolEvents = append(state.toolEvents, ev)
		return
	case "message":
		// 仅 user/assistant 进主表；developer 等角色丢弃。
		role := asString(p["role"])
		if role != "user" && role != "assistant" {
			return
		}
		rawText := messageText(p)
		if role == "user" {
			rawText = stripEnvironmentContextBlocks(rawText)
		}
		images := messageImages(p)
		if strings.TrimSpace(rawText) == "" && len(images) == 0 {
			return
		}
		text := redactSecrets(rawText)
		if utf8RuneCount(text) > MaxCodexBodyChars {
			text = truncateRunes(text, MaxCodexBodyChars, "\n…（内容过长，已截断）")
		}
		if state.firstMessageAt == 0 && at > 0 {
			state.firstMessageAt = at
		}
		reasoning := ""
		if role == "assistant" {
			reasoning = *pendingReasoning
			*pendingReasoning = ""
		}
		var baseMeta map[string]any
		if len(images) > 0 {
			baseMeta = map[string]any{"images": images}
		}
		meta := withChatBlocks(baseMeta, text, reasoning)
		msg := ChatMessage{
			Role:       role,
			Text:       text,
			At:         at,
			ExternalID: asString(p["id"]),
			Meta:       meta,
		}
		state.messages = append(state.messages, msg)
	}
}

func utf8RuneCount(s string) int { return len([]rune(s)) }

func buildParsedResult(state parsedState, file string, fileMtime int64) *ParsedSession {
	meta := state.meta
	metaAt := parseTime(meta["timestamp"])
	externalID := firstNonEmptyString(asString(meta["id"]), asString(meta["session_id"]), strings.TrimSuffix(filepath.Base(file), ".jsonl"))
	title := codexTitleFromMessages(state.messages, strings.TrimSuffix(filepath.Base(file), ".jsonl"))
	startedAt := firstPositive(metaAt, state.firstMessageAt, fileMtime)
	updatedAt := firstPositive(state.latestAt, fileMtime)

	messages := state.messages
	if len(messages) > MaxCodexMessages {
		messages = messages[len(messages)-MaxCodexMessages:]
	}
	toolEvents := state.toolEvents
	if len(toolEvents) > MaxCodexToolEvents {
		toolEvents = toolEvents[len(toolEvents)-MaxCodexToolEvents:]
	}
	return &ParsedSession{
		ExternalID:    externalID,
		Title:         title,
		Cwd:           asString(meta["cwd"]),
		ModelProvider: asString(meta["model_provider"]),
		Originator:    asString(meta["originator"]),
		CliVersion:    asString(meta["cli_version"]),
		StartedAt:     startedAt,
		UpdatedAt:     updatedAt,
		Messages:      messages,
		ToolEvents:    toolEvents,
		TotalMessages: len(state.messages),
	}
}

func firstNonEmptyString(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func firstPositive(values ...int64) int64 {
	for _, v := range values {
		if v > 0 {
			return v
		}
	}
	return 0
}

// ParseCodexSessionFile 全量解析（调用方保证文件不超过 20MB）。
func ParseCodexSessionFile(file string, fi FileInfo) (*ParsedSession, error) {
	st, err := os.Stat(file)
	if err != nil {
		return nil, err
	}
	size := fi.Size
	if size <= 0 {
		size = st.Size()
	}
	if size > MaxCodexFileBytes {
		return nil, errFileTooLarge
	}
	fileMtime := fi.MtimeMS
	if fileMtime == 0 {
		fileMtime = st.ModTime().UnixMilli()
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, errFileUnreadable
	}
	return buildParsedResult(parseRolloutText(string(raw), fileMtime, nil), file, fileMtime), nil
}

// ParseCodexSessionTail 只读头部 session_meta + 末尾 tailBytes，解析最近消息（超大文件）。
func ParseCodexSessionTail(file string, fi FileInfo, tailBytes int64) (*ParsedSession, error) {
	st, err := os.Stat(file)
	if err != nil {
		return nil, err
	}
	size := fi.Size
	if size <= 0 {
		size = st.Size()
	}
	fileMtime := fi.MtimeMS
	if fileMtime == 0 {
		fileMtime = st.ModTime().UnixMilli()
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, errFileUnreadable
	}
	defer f.Close()

	headLen := minInt64(size, MaxCodexHeadBytes)
	headBuf := make([]byte, headLen)
	headRead := 0
	if headLen > 0 {
		headRead, _ = io.ReadFull(f, headBuf)
	}
	headText := string(headBuf[:headRead])
	metaLine := headText
	if idx := strings.IndexByte(headText, '\n'); idx >= 0 {
		metaLine = headText[:idx]
	}
	metaLine = strings.TrimSpace(metaLine)
	var initialMeta map[string]any
	if metaLine != "" {
		var rec map[string]any
		if json.Unmarshal([]byte(metaLine), &rec) == nil && asString(rec["type"]) == "session_meta" {
			initialMeta = asMap(rec["payload"])
		}
	}

	readLen := minInt64(size, maxInt64(MinTailBytes, tailBytes))
	tailBuf := make([]byte, readLen)
	tailRead := 0
	if readLen > 0 {
		if _, err := f.Seek(size-readLen, io.SeekStart); err == nil {
			tailRead, _ = io.ReadFull(f, tailBuf)
		}
	}
	tailText := string(tailBuf[:tailRead])
	if readLen < size {
		if idx := strings.IndexByte(tailText, '\n'); idx >= 0 {
			tailText = tailText[idx+1:]
		} else {
			tailText = ""
		}
	}
	combined := tailText
	if metaLine != "" {
		combined = metaLine + "\n" + tailText
	}
	return buildParsedResult(parseRolloutText(combined, fileMtime, initialMeta), file, fileMtime), nil
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

var (
	errFileTooLarge   = &collectorError{msg: "文件超过大小上限"}
	errFileUnreadable = &collectorError{msg: "文件无法读取"}
)

type collectorError struct{ msg string }

func (e *collectorError) Error() string { return e.msg }
