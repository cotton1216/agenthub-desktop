package store

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// RawSource 是 raw 源元数据。
type RawSource struct {
	SourceID       string `json:"sourceId"`
	AgentType      string `json:"agentType"`
	Format         string `json:"format"`
	ExternalID     string `json:"externalId"`
	SourceName     string `json:"sourceName"`
	SourceSha256   string `json:"sourceSha256"`
	EventCount     int64  `json:"eventCount"`
	TotalBytes     int64  `json:"totalBytes"`
	PayloadVersion int64  `json:"payloadVersion"`
	CreatedAt      int64  `json:"createdAt"`
	UpdatedAt      int64  `json:"updatedAt"`
}

type RawSourceUpsert struct {
	SourceID   string `json:"sourceId"`
	Exists     bool   `json:"exists"`
	EventCount int64  `json:"eventCount"`
}

type PrepareRawResult struct {
	OK         bool              `json:"ok"`
	Sources    []RawSourceUpsert `json:"sources"`
	UsageBytes int64             `json:"usageBytes"`
	QuotaBytes int64             `json:"quotaBytes"`
	ServerTime int64             `json:"serverTime"`
}

type RawEvent struct {
	LineNo        int64  `json:"lineNo"`
	EventKind     string `json:"eventKind"`
	EventType     string `json:"eventType"`
	ExternalID    string `json:"externalId"`
	At            *int64 `json:"at"`
	Payload       string `json:"payload"`
	PayloadSha256 string `json:"payloadSha256"`
}

type PutRawResult struct {
	OK         bool   `json:"ok"`
	SourceID   string `json:"sourceId"`
	Inserted   int64  `json:"inserted"`
	EventCount int64  `json:"eventCount"`
	TotalBytes int64  `json:"totalBytes"`
	UsageBytes int64  `json:"usageBytes"`
	QuotaBytes int64  `json:"quotaBytes"`
	ServerTime int64  `json:"serverTime"`
}

type RawSourceListResult struct {
	Sources    []RawSource `json:"sources"`
	UsageBytes int64       `json:"usageBytes"`
	QuotaBytes int64       `json:"quotaBytes"`
}

type RawEventsResult struct {
	Source        RawSource  `json:"source"`
	Events        []RawEvent `json:"events"`
	NextAfterLine int64      `json:"nextAfterLine"`
	HasMore       bool       `json:"hasMore"`
	MaxLine       int64      `json:"maxLine"`
	ServerTime    int64      `json:"serverTime"`
}

// AsMapSlice 把 JSON 解码出的 []any 安全转为 []map[string]any。
func AsMapSlice(v any) []map[string]any {
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]map[string]any, 0, len(arr))
	for _, item := range arr {
		if m, ok := item.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func asFloat64(v any) float64 {
	switch t := v.(type) {
	case nil:
		return 0
	case float64:
		return t
	case float32:
		return float64(t)
	case int64:
		return float64(t)
	case int:
		return float64(t)
	case json.Number:
		f, _ := t.Float64()
		return f
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(t), 64)
		return f
	default:
		return 0
	}
}

// safeCloudSourceName 只接受纯文件名，拒绝任何路径分隔符/穿越片段。
func safeCloudSourceName(name string) string {
	base := strings.TrimSpace(name)
	if base == "" || base == "." || base == ".." || strings.ContainsAny(base, `/\`) {
		return ""
	}
	if !reSafeCloudName.MatchString(base) {
		return ""
	}
	return base
}

var reSafeCloudName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,200}$`)

func normalizeRawSourceID(value string) (string, error) {
	id := strings.TrimSpace(value)
	if !reRawSourceID.MatchString(id) {
		return "", fail(400, "无效的 raw sourceId")
	}
	return id, nil
}

func (s *Store) rawUsageQ(q queryer, accountID string) int64 {
	row, err := s.queryMap(q,
		"SELECT COALESCE(SUM(LENGTH(payload)),0) AS bytes FROM cloud_raw_events WHERE account_id=?", accountID)
	if err != nil || row == nil {
		return 0
	}
	return asInt64(row["bytes"])
}

func (s *Store) rawUsageBytes(accountID string) int64 {
	return s.rawUsageQ(s.db, accountID)
}

func mapRawSourceRow(r map[string]any) RawSource {
	return RawSource{
		SourceID:       asString(r["source_id"]),
		AgentType:      asString(r["agent_type"]),
		Format:         asString(r["format"]),
		ExternalID:     asString(r["external_id"]),
		SourceName:     asString(r["source_name"]),
		SourceSha256:   asString(r["source_sha256"]),
		EventCount:     asInt64(r["event_count"]),
		TotalBytes:     asInt64(r["total_bytes"]),
		PayloadVersion: asInt64(r["payload_version"]),
		CreatedAt:      asInt64(r["created_at"]),
		UpdatedAt:      asInt64(r["updated_at"]),
	}
}

// PrepareRawSources 注册/更新 raw 源元数据（不含事件）。
func (s *Store) PrepareRawSources(accountID string, sources []map[string]any) (*PrepareRawResult, error) {
	if len(sources) == 0 {
		return nil, fail(400, "缺少 sources")
	}
	if len(sources) > 100 {
		return nil, fail(400, "单批最多 100 个 raw 源")
	}
	ts := s.nowMs()
	out := make([]RawSourceUpsert, 0, len(sources))
	err := s.withTx(func(q queryer) error {
		for _, item := range sources {
			sourceID := firstNonEmpty(asString(item["sourceId"]), asString(item["id"]))
			sid, err := normalizeRawSourceID(sourceID)
			if err != nil {
				return err
			}
			existing, err := s.queryMap(q,
				"SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?", accountID, sid)
			if err != nil {
				return err
			}
			agentType := clip(firstNonEmpty(asString(item["agentType"]), asString(item["agent_type"]), "unknown"), 40)
			format := clip(firstNonEmpty(asString(item["format"]), "generic-text"), 80)
			externalID := clip(firstNonEmpty(asString(item["externalId"]), asString(item["external_id"])), 300)
			sourceName := safeCloudSourceName(firstNonEmpty(asString(item["sourceName"]), asString(item["source_name"])))
			sourceSha := clip(firstNonEmpty(asString(item["sourceSha256"]), asString(item["sha256"])), 128)
			eventCount := int64(0)
			if ec := asFloat64(firstAny(item["eventCount"], item["event_count"])); ec > 0 {
				eventCount = int64(math.Floor(ec))
			}
			if existing == nil {
				if _, err := s.exec(q,
					`INSERT INTO cloud_raw_sources(account_id,source_id,agent_type,format,external_id,source_name,source_sha256,event_count,total_bytes,payload_version,created_at,updated_at)
					 VALUES(?,?,?,?,?,?,?,?,0,1,?,?)`,
					accountID, sid, agentType, format, externalID, sourceName, sourceSha, eventCount, ts, ts); err != nil {
					return err
				}
			} else {
				if _, err := s.exec(q,
					`UPDATE cloud_raw_sources SET agent_type=?,format=?,external_id=?,
					   source_name=COALESCE(NULLIF(?, ''), source_name),
					   source_sha256=?,event_count=?,updated_at=?
					 WHERE account_id=? AND source_id=?`,
					agentType, format, externalID, sourceName, sourceSha, eventCount, ts, accountID, sid); err != nil {
					return err
				}
			}
			out = append(out, RawSourceUpsert{SourceID: sid, Exists: existing != nil, EventCount: eventCount})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &PrepareRawResult{
		OK: true, Sources: out, UsageBytes: s.rawUsageBytes(accountID),
		QuotaBytes: s.rawQuotaBytes, ServerTime: ts,
	}, nil
}

func firstAny(a, b any) any {
	if a != nil {
		return a
	}
	return b
}

// PutRawEvents 分批幂等上传 raw 事件；整批配额预检，超限整批拒绝。
func (s *Store) PutRawEvents(accountID, sourceID string, events []map[string]any) (*PutRawResult, error) {
	sid, err := normalizeRawSourceID(sourceID)
	if err != nil {
		return nil, err
	}
	source, err := s.queryMap(s.db,
		"SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?", accountID, sid)
	if err != nil {
		return nil, err
	}
	if source == nil {
		return nil, fail(404, "raw 源未注册，请先调用 prepare")
	}
	if len(events) == 0 {
		return nil, fail(400, "缺少 events")
	}
	if len(events) > rawMaxEventsPerBatch {
		return nil, fail(400, "单批最多 200 条事件")
	}

	type cleanedEvent struct {
		lineNo     int64
		eventKind  string
		eventType  string
		externalID string
		at         *int64
		payload    string
		payloadSha string
	}
	cleaned := make([]cleanedEvent, 0, len(events))
	var incomingBytes int64
	for _, ev := range events {
		lineNoF := asFloat64(firstAny(ev["lineNo"], ev["line_no"]))
		lineNo := int64(math.Floor(lineNoF))
		if math.IsNaN(lineNoF) || lineNo <= 0 || lineNo > 10_000_000 {
			continue
		}
		var payload string
		if p, ok := ev["payload"].(string); ok {
			payload = p
		} else if ev["payload"] == nil {
			payload = ""
		} else {
			b, err := marshalNoEscape(ev["payload"])
			if err != nil {
				return nil, err
			}
			payload = b
		}
		payload = clip(payload, rawMaxEventChars)
		incomingBytes += int64(len([]byte(payload)))

		var at *int64
		if ev["at"] != nil {
			atF := asFloat64(ev["at"])
			v := int64(math.Floor(atF))
			if v != 0 {
				at = &v
			}
		}
		cleaned = append(cleaned, cleanedEvent{
			lineNo:     lineNo,
			eventKind:  clip(firstNonEmpty(asString(ev["eventKind"]), asString(ev["event_kind"])), 80),
			eventType:  clip(firstNonEmpty(asString(ev["eventType"]), asString(ev["event_type"])), 80),
			externalID: clip(firstNonEmpty(asString(ev["externalId"]), asString(ev["external_id"])), 300),
			at:         at,
			payload:    payload,
			payloadSha: sha256HexString(payload),
		})
	}
	if len(cleaned) == 0 {
		return &PutRawResult{OK: true, SourceID: sid, Inserted: 0}, nil
	}
	if incomingBytes > int64(rawMaxBatchChars)*2 {
		return nil, fail(413, "单批事件体积过大，请减小分批")
	}

	used := s.rawUsageBytes(accountID)
	if used+incomingBytes > s.rawQuotaBytes {
		return nil, failCode(413, "raw_quota_exceeded",
			"raw 原始层云端配额已用满（"+strconv.FormatInt(used/1024/1024, 10)+"MB / "+strconv.FormatInt(s.rawQuotaBytes/1024/1024, 10)+"MB），请在桌面端关闭 raw 上云或清理旧源")
	}

	inserted := int64(0)
	ts := s.nowMs()
	err = s.withTx(func(q queryer) error {
		for _, ev := range cleaned {
			res, err := s.exec(q,
				`INSERT OR IGNORE INTO cloud_raw_events(account_id,source_id,line_no,event_kind,event_type,external_id,at,payload,payload_sha256)
				 VALUES (?,?,?,?,?,?,?,?,?)`,
				accountID, sid, ev.lineNo, ev.eventKind, ev.eventType, ev.externalID, ev.at, ev.payload, ev.payloadSha)
			if err != nil {
				return err
			}
			n, _ := res.RowsAffected()
			inserted += n
		}
		agg, err := s.queryMap(q,
			"SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(payload)),0) AS bytes, MAX(line_no) AS maxLine FROM cloud_raw_events WHERE account_id=? AND source_id=?",
			accountID, sid)
		if err != nil {
			return err
		}
		if _, err := s.exec(q,
			"UPDATE cloud_raw_sources SET event_count=?,total_bytes=?,updated_at=? WHERE account_id=? AND source_id=?",
			asInt64(agg["c"]), asInt64(agg["bytes"]), ts, accountID, sid); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	agg, err := s.queryMap(s.db,
		"SELECT event_count,total_bytes FROM cloud_raw_sources WHERE account_id=? AND source_id=?", accountID, sid)
	if err != nil {
		return nil, err
	}
	return &PutRawResult{
		OK: true, SourceID: sid, Inserted: inserted,
		EventCount: asInt64(agg["event_count"]), TotalBytes: asInt64(agg["total_bytes"]),
		UsageBytes: s.rawUsageBytes(accountID), QuotaBytes: s.rawQuotaBytes, ServerTime: ts,
	}, nil
}

// ListRawSources 列出账号下 raw 源。
func (s *Store) ListRawSources(accountID string, limit int64) (*RawSourceListResult, error) {
	lim := clamp64(limit, 1, 1000, 200)
	rows, err := s.queryMaps(s.db,
		"SELECT * FROM cloud_raw_sources WHERE account_id=? ORDER BY updated_at DESC LIMIT ?", accountID, lim)
	if err != nil {
		return nil, err
	}
	sources := make([]RawSource, 0, len(rows))
	for _, r := range rows {
		sources = append(sources, mapRawSourceRow(r))
	}
	return &RawSourceListResult{Sources: sources, UsageBytes: s.rawUsageBytes(accountID), QuotaBytes: s.rawQuotaBytes}, nil
}

// GetRawEvents 按 line_no 升序分页下载 raw 事件；源不存在返回 nil。
func (s *Store) GetRawEvents(accountID, sourceID string, afterLine, limit int64) (*RawEventsResult, error) {
	sid, err := normalizeRawSourceID(sourceID)
	if err != nil {
		return nil, err
	}
	source, err := s.queryMap(s.db,
		"SELECT * FROM cloud_raw_sources WHERE account_id=? AND source_id=?", accountID, sid)
	if err != nil {
		return nil, err
	}
	if source == nil {
		return nil, nil
	}
	lim := clamp64(limit, 1, 500, 200)
	after := max64(0, afterLine)
	rows, err := s.queryMaps(s.db,
		`SELECT line_no,event_kind,event_type,external_id,at,payload,payload_sha256
		 FROM cloud_raw_events WHERE account_id=? AND source_id=? AND line_no>? ORDER BY line_no ASC LIMIT ?`,
		accountID, sid, after, lim)
	if err != nil {
		return nil, err
	}
	events := make([]RawEvent, 0, len(rows))
	for _, r := range rows {
		var at *int64
		if r["at"] != nil {
			v := asInt64(r["at"])
			at = &v
		}
		events = append(events, RawEvent{
			LineNo: asInt64(r["line_no"]), EventKind: asString(r["event_kind"]),
			EventType: asString(r["event_type"]), ExternalID: asString(r["external_id"]),
			At: at, Payload: asString(r["payload"]), PayloadSha256: asString(r["payload_sha256"]),
		})
	}
	nextAfter := after
	if len(events) > 0 {
		nextAfter = events[len(events)-1].LineNo
	}
	maxRow, err := s.queryMap(s.db,
		"SELECT COALESCE(MAX(line_no),0) AS m FROM cloud_raw_events WHERE account_id=? AND source_id=?", accountID, sid)
	if err != nil {
		return nil, err
	}
	maxLine := asInt64(maxRow["m"])
	return &RawEventsResult{
		Source: mapRawSourceRow(source), Events: events, NextAfterLine: nextAfter,
		HasMore: nextAfter < maxLine, MaxLine: maxLine, ServerTime: s.nowMs(),
	}, nil
}
