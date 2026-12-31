package sessioncollect

import (
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type segment struct {
	file   FileInfo
	parsed *ParsedSession
}

type fileGroup struct {
	key   string
	uuid  string
	files []FileInfo
}

func threadGroupKey(f FileInfo) string {
	if uuid := CodexThreadIDFromPath(f.Path); uuid != "" {
		return "tid:" + uuid
	}
	return "file:" + absPath(f.Path)
}

func groupUUID(key string, files []FileInfo) string {
	if strings.HasPrefix(key, "tid:") {
		return strings.TrimPrefix(key, "tid:")
	}
	for _, f := range files {
		if uuid := CodexThreadIDFromPath(f.Path); uuid != "" {
			return uuid
		}
	}
	return ""
}

func signatureOfFiles(files []FileInfo) string {
	ordered := append([]FileInfo(nil), files...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Path < ordered[j].Path })
	parts := make([]string, 0, len(ordered))
	for _, f := range ordered {
		parts = append(parts, absPath(f.Path)+":"+itoa(f.MtimeMS)+":"+itoa(f.Size))
	}
	return strings.Join(parts, "|")
}

func itoa(n int64) string {
	return strconv.FormatInt(n, 10)
}

func segmentOrder(a, b segment) bool {
	la, ra := a.parsed.StartedAt, a.file.MtimeMS
	if la == 0 {
		la = ra
	}
	lb, rb := b.parsed.StartedAt, b.file.MtimeMS
	if lb == 0 {
		lb = rb
	}
	if la != lb {
		return la < lb
	}
	if a.file.MtimeMS != b.file.MtimeMS {
		return a.file.MtimeMS < b.file.MtimeMS
	}
	return a.file.Path < b.file.Path
}

// mergeSegmentParses 合并同一线程的多个 rollout 分段（压缩/跨天续接）。
func mergeSegmentParses(segments []segment) *ParsedSession {
	ordered := append([]segment(nil), segments...)
	sort.SliceStable(ordered, func(i, j int) bool { return segmentOrder(ordered[i], ordered[j]) })

	latestFile := ordered[0].file
	for _, item := range ordered[1:] {
		if item.file.MtimeMS > latestFile.MtimeMS ||
			(item.file.MtimeMS == latestFile.MtimeMS && item.file.Path > latestFile.Path) {
			latestFile = item.file
		}
	}

	seenMsg := map[string]bool{}
	mergedMessages := make([]ChatMessage, 0)
	for _, item := range ordered {
		for _, m := range item.parsed.Messages {
			key := ""
			if m.ExternalID != "" {
				key = "id:" + m.ExternalID
			} else {
				key = "msg:" + m.Role + "\x00" + itoa(m.At) + "\x00" + m.Text
			}
			if seenMsg[key] {
				continue
			}
			seenMsg[key] = true
			mergedMessages = append(mergedMessages, m)
		}
	}

	pickLast := func(pick func(*ParsedSession) string) string {
		for i := len(ordered) - 1; i >= 0; i-- {
			if v := strings.TrimSpace(pick(ordered[i].parsed)); v != "" {
				return v
			}
		}
		return ""
	}

	var startedValues, updatedValues []int64
	for _, item := range ordered {
		if item.parsed.StartedAt > 0 {
			startedValues = append(startedValues, item.parsed.StartedAt)
		}
		if item.parsed.UpdatedAt > 0 {
			updatedValues = append(updatedValues, item.parsed.UpdatedAt)
		}
	}
	startedAt := int64(0)
	if len(startedValues) > 0 {
		startedAt = minInt64Slice(startedValues)
	} else {
		startedAt = latestFile.MtimeMS
	}
	updatedAt := int64(0)
	if len(updatedValues) > 0 {
		updatedAt = maxInt64Slice(updatedValues)
	} else {
		updatedAt = latestFile.MtimeMS
	}

	if len(mergedMessages) > MaxCodexMessages {
		mergedMessages = mergedMessages[len(mergedMessages)-MaxCodexMessages:]
	}

	toolSeen := map[string]bool{}
	toolEvents := make([]ToolEvent, 0)
	for _, item := range ordered {
		for _, ev := range item.parsed.ToolEvents {
			key := ev.Type + "\x00" + firstNonEmptyString(ev.CallID, ev.ExternalID) + "\x00" + itoa(ev.At)
			if toolSeen[key] {
				continue
			}
			toolSeen[key] = true
			toolEvents = append(toolEvents, ev)
		}
	}
	if len(toolEvents) > MaxCodexToolEvents {
		toolEvents = toolEvents[len(toolEvents)-MaxCodexToolEvents:]
	}

	externalID := ""
	for i := len(ordered) - 1; i >= 0; i-- {
		if ordered[i].parsed.ExternalID != "" {
			externalID = ordered[i].parsed.ExternalID
			break
		}
	}

	return &ParsedSession{
		ExternalID:    externalID,
		Title:         codexTitleFromMessages(mergedMessages, strings.TrimSuffix(filepath.Base(latestFile.Path), ".jsonl")),
		Cwd:           pickLast(func(p *ParsedSession) string { return p.Cwd }),
		ModelProvider: pickLast(func(p *ParsedSession) string { return p.ModelProvider }),
		Originator:    pickLast(func(p *ParsedSession) string { return p.Originator }),
		CliVersion:    pickLast(func(p *ParsedSession) string { return p.CliVersion }),
		StartedAt:     startedAt,
		UpdatedAt:     updatedAt,
		Messages:      mergedMessages,
		ToolEvents:    toolEvents,
		TotalMessages: len(mergedMessages),
	}
}

func minInt64Slice(values []int64) int64 {
	m := values[0]
	for _, v := range values[1:] {
		if v < m {
			m = v
		}
	}
	return m
}

func maxInt64Slice(values []int64) int64 {
	m := values[0]
	for _, v := range values[1:] {
		if v > m {
			m = v
		}
	}
	return m
}
