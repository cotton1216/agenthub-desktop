package mobilehost

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store reads and selectively writes the legacy Compere Hub SQLite database.
// The old Node desktop remains the initial data source; Go Host only writes
// mobile-created turns and lightweight user state after taking the relay slot.
type Store struct {
	ro *sql.DB
	rw *sql.DB
}

// OpenStore opens the legacy agenthub.sqlite in WAL mode.
func OpenStore(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("legacy hub database path is empty")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	ro, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	ro.SetMaxOpenConns(1)
	ro.SetMaxIdleConns(1)
	if _, err := ro.Exec(`PRAGMA query_only=ON`); err != nil {
		_ = ro.Close()
		return nil, err
	}
	if _, err := ro.Exec(`PRAGMA busy_timeout=5000`); err != nil {
		_ = ro.Close()
		return nil, err
	}

	rw, err := sql.Open("sqlite", path)
	if err != nil {
		_ = ro.Close()
		return nil, err
	}
	rw.SetMaxOpenConns(1)
	rw.SetMaxIdleConns(1)
	if _, err := rw.Exec(`PRAGMA busy_timeout=8000`); err != nil {
		_ = ro.Close()
		_ = rw.Close()
		return nil, err
	}
	return &Store{ro: ro, rw: rw}, nil
}

// WriteDB exposes the single writer connection for domain collectors that
// share the same legacy SQLite file. Callers must not close it; the Store owns
// the lifecycle and the connection is already configured with busy_timeout.
func (s *Store) WriteDB() *sql.DB { return s.rw }

// Close releases database handles.
func (s *Store) Close() error {
	var first error
	if s.ro != nil {
		first = s.ro.Close()
	}
	if s.rw != nil {
		if err := s.rw.Close(); err != nil && first == nil {
			first = err
		}
	}
	return first
}

var sessionColumns = []string{
	"id", "agent_type", "provider", "external_id", "title", "cwd",
	"model_provider", "originator", "cli_version", "started_at", "updated_at",
	"message_count", "synced_at", "pinned", "pin_manual", "source_pinned",
	"last_read_seq", "title_manual", "title_source",
}

// ListSessions returns mobile list payload rows.
func (s *Store) ListSessions(ctx context.Context, query, agentType string, pinnedOnly, unreadOnly, hideEmpty bool) (map[string]any, error) {
	where := make([]string, 0, 5)
	args := make([]any, 0, 8)
	if agentType != "" && agentType != "all" {
		where = append(where, "agent_type=?")
		args = append(args, agentType)
	}
	if pinnedOnly {
		where = append(where, "pinned=1")
	}
	if hideEmpty {
		where = append(where, "message_count > 0")
	}
	if unreadOnly {
		where = append(where, `EXISTS (SELECT 1 FROM mw_agent_message m WHERE m.session=mw_agent_session.id AND m.role='assistant' AND m.seq>mw_agent_session.last_read_seq)`)
	}
	if q := strings.TrimSpace(query); q != "" {
		pattern := "%" + escapeLike(q) + "%"
		where = append(where, `(title LIKE ? ESCAPE '\' OR COALESCE(cwd,'') LIKE ? ESCAPE '\' OR external_id LIKE ? ESCAPE '\')`)
		args = append(args, pattern, pattern, pattern)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}
	cols := "s." + strings.Join(sessionColumns, ", s.")
	sqlText := fmt.Sprintf(`
SELECT %s,
  (SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=s.id AND m.role='assistant' AND m.seq>s.last_read_seq) AS unread_count,
  (SELECT body FROM mw_agent_message pm WHERE pm.session=s.id ORDER BY pm.seq DESC LIMIT 1) AS preview_body
FROM mw_agent_session s%s
ORDER BY s.pinned DESC, s.updated_at DESC, s.id DESC`, cols, whereSQL)

	rows, err := s.ro.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := make([]map[string]any, 0)
	for rows.Next() {
		row, err := scanRow(rows, append(sessionColumns, "unread_count", "preview_body")...)
		if err != nil {
			return nil, err
		}
		normalizeSessionRow(row)
		row["unread"] = asInt64(row["unread_count"])
		delete(row, "unread_count")
		preview := strings.Join(strings.Fields(asString(row["preview_body"])), " ")
		if len([]rune(preview)) > 80 {
			preview = string([]rune(preview)[:80]) + "…"
		}
		row["preview"] = preview
		delete(row, "preview_body")
		sessions = append(sessions, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for _, row := range sessions {
		s.attachModel(ctx, row)
	}

	unreadSummary, err := s.unreadSummary(ctx)
	if err != nil {
		return nil, err
	}
	total, _ := s.count(ctx, "SELECT COUNT(*) FROM mw_agent_session")
	enabled := s.setting(ctx, "agent_sessions_enabled")
	if enabled == "" {
		enabled = "1"
	}
	return map[string]any{
		"enabled":         enabled != "0",
		"directory":       "",
		"directoryExists": true,
		"lastSyncAt":      nil,
		"autoSyncMs":      5000,
		"totalSessions":   total,
		"query":           strings.TrimSpace(query),
		"agentType":       defaultString(agentType, "all"),
		"pinnedOnly":      pinnedOnly,
		"unreadOnly":      unreadOnly,
		"hideEmpty":       hideEmpty,
		"unreadSummary":   unreadSummary,
		"sessions":        sessions,
	}, nil
}

// GetSession returns one detail payload.
func (s *Store) GetSession(ctx context.Context, id string, fromSeq int64, includeTools bool) (map[string]any, error) {
	return s.GetSessionWithAnchor(ctx, id, fromSeq, includeTools, "")
}

// SessionAgentType returns the agent_type of a session row (used to decide
// whether a targeted collector refresh applies before loading the detail).
func (s *Store) SessionAgentType(ctx context.Context, id string) (string, error) {
	var agentType string
	err := s.ro.QueryRowContext(ctx, `SELECT agent_type FROM mw_agent_session WHERE id=?`, strings.TrimSpace(id)).Scan(&agentType)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return agentType, err
}

// GetSessionWithAnchor returns one detail payload. When the client asks for an
// incremental page (fromSeq>0) and supplies the external_id of the message at
// fromSeq, a mismatch means the collector rewrote seq 1..N: the response falls
// back to a full snapshot with historyRewritten=true so the phone replaces its
// cache instead of merging stale sequence numbers.
func (s *Store) GetSessionWithAnchor(ctx context.Context, id string, fromSeq int64, includeTools bool, anchorExternalID string) (map[string]any, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, ErrNotFound
	}
	row, err := s.queryOne(ctx, `SELECT `+strings.Join(sessionColumns, ",")+` FROM mw_agent_session WHERE id=?`, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	normalizeSessionRow(row)
	s.attachModel(ctx, row)
	unread, _ := s.count(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE session=? AND role='assistant' AND seq>?`, id, asInt64(row["last_read_seq"]))
	row["unread"] = unread

	incremental := fromSeq > 0
	historyRewritten := false
	if incremental && strings.TrimSpace(anchorExternalID) != "" {
		var anchorExt sql.NullString
		anchorErr := s.ro.QueryRowContext(ctx,
			`SELECT external_id FROM mw_agent_message WHERE session=? AND seq=?`, id, fromSeq).Scan(&anchorExt)
		if anchorErr == sql.ErrNoRows || !anchorExt.Valid || anchorExt.String != anchorExternalID {
			incremental = false
			historyRewritten = true
		} else if anchorErr != nil {
			return nil, anchorErr
		}
	}
	queryFromSeq := int64(0)
	if incremental {
		queryFromSeq = fromSeq
	}

	messages, maxSeq, total, err := s.messages(ctx, id, queryFromSeq)
	if err != nil {
		return nil, err
	}
	var minSeq, toolBlocksCount int64
	_ = s.ro.QueryRowContext(ctx, `SELECT COALESCE(MIN(seq),0) FROM mw_agent_message WHERE session=?`, id).Scan(&minSeq)
	_ = s.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_tool_block WHERE session=?`, id).Scan(&toolBlocksCount)
	payload := map[string]any{
		"session":          row,
		"messages":         messages,
		"totalMessages":    total,
		"maxSeq":           maxSeq,
		"minSeq":           minSeq,
		"incremental":      incremental,
		"historyRewritten": historyRewritten,
		"toolBlocksCount":  toolBlocksCount,
		"busy":             false,
		"refreshing":       false,
	}
	if includeTools {
		blocks, blockErr := s.ToolBlocks(ctx, id)
		if blockErr != nil {
			return nil, blockErr
		}
		payload["toolBlocks"] = blocks
	}
	return payload, nil
}

// ToolBlocks returns the tool-call/result side-table rows in the camelCase
// shape consumed by the Android detail screen (blockType/callId/isError/at).
func (s *Store) ToolBlocks(ctx context.Context, id string) ([]map[string]any, error) {
	rows, err := s.ro.QueryContext(ctx, `
SELECT seq,block_type,call_id,name,content,is_error,at
FROM mw_agent_tool_block WHERE session=? ORDER BY seq`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	blocks := make([]map[string]any, 0)
	for rows.Next() {
		var seq int64
		var blockType, content string
		var callID, name sql.NullString
		var isError int64
		var at sql.NullInt64
		if err := rows.Scan(&seq, &blockType, &callID, &name, &content, &isError, &at); err != nil {
			return nil, err
		}
		block := map[string]any{
			"seq":       seq,
			"blockType": blockType,
			"callId":    nil,
			"name":      nil,
			"content":   content,
			"isError":   isError != 0,
			"at":        nil,
		}
		if callID.Valid {
			block["callId"] = callID.String
		}
		if name.Valid {
			block["name"] = name.String
		}
		if at.Valid {
			block["at"] = at.Int64
		}
		blocks = append(blocks, block)
	}
	return blocks, rows.Err()
}

// MarkRead advances last_read_seq. all=true marks every session.
func (s *Store) MarkRead(ctx context.Context, id string, all bool) error {
	tx, err := s.rw.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if all || strings.TrimSpace(id) == "" {
		if _, err := tx.ExecContext(ctx, `UPDATE mw_agent_session SET last_read_seq=COALESCE((SELECT MAX(seq) FROM mw_agent_message WHERE session=mw_agent_session.id),0)`); err != nil {
			return err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE mw_agent_session SET last_read_seq=COALESCE((SELECT MAX(seq) FROM mw_agent_message WHERE session=mw_agent_session.id),0) WHERE id=?`, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// SetPinned updates the mobile pin state.
func (s *Store) SetPinned(ctx context.Context, id string, pinned bool) (map[string]any, error) {
	if _, err := s.rw.ExecContext(ctx, `UPDATE mw_agent_session SET pinned=?, pin_manual=1 WHERE id=?`, boolInt(pinned), id); err != nil {
		return nil, err
	}
	return s.queryOne(ctx, `SELECT `+strings.Join(sessionColumns, ",")+` FROM mw_agent_session WHERE id=?`, id)
}

// Rename updates a session title and marks it manually named. It deliberately
// keeps title_source (the last upstream title): the collector's title state
// machine only overwrites when the upstream title actually changes, so a manual
// rename survives unchanged rollout re-syncs (parity with Node renameAgentSession).
func (s *Store) Rename(ctx context.Context, id, title string) (map[string]any, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return nil, errors.New("会话名称不能为空")
	}
	var cleaned strings.Builder
	for _, r := range title {
		if r < 0x20 || r == 0x7f {
			cleaned.WriteRune(' ')
		} else {
			cleaned.WriteRune(r)
		}
	}
	title = strings.TrimSpace(cleaned.String())
	if title == "" {
		return nil, errors.New("会话名称不能为空")
	}
	if len([]rune(title)) > 120 {
		title = string([]rune(title)[:120])
	}
	if _, err := s.rw.ExecContext(ctx, `UPDATE mw_agent_session SET title=?, title_manual=1 WHERE id=?`, title, id); err != nil {
		return nil, err
	}
	row, err := s.queryOne(ctx, `SELECT `+strings.Join(sessionColumns, ",")+` FROM mw_agent_session WHERE id=?`, id)
	if err != nil {
		return nil, err
	}
	return map[string]any{"renamed": row}, nil
}

// CreateSession inserts a pending/local session row and returns it.
func (s *Store) CreateSession(ctx context.Context, agentType, title, workdir, externalID string) (map[string]any, error) {
	now := time.Now().UnixMilli()
	if strings.TrimSpace(agentType) == "" {
		agentType = "ruyi"
	}
	if strings.TrimSpace(title) == "" {
		title = "新的如意会话"
	}
	if strings.TrimSpace(workdir) == "" {
		home, _ := os.UserHomeDir()
		workdir = home
	}
	id := agentType + ":" + externalID
	sourcePath := "mobile-go:" + id
	_, err := s.rw.ExecContext(ctx, `
INSERT INTO mw_agent_session(
 id,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
 source_mtime,source_size,started_at,updated_at,message_count,synced_at,agent_type,
 pinned,pin_manual,source_pinned,last_read_seq,source_signature,title_manual,title_source
) VALUES(?,?,?,?,?,?,'mobile','go-hub',?, ?,?, ?,?,0,?, ?,0,0,0,0,'',1,'mobile')`,
		id, agentType, externalID, title, workdir, agentType,
		sourcePath, now, 0, now, now, now, agentType)
	if err != nil {
		return nil, err
	}
	return s.queryOne(ctx, `SELECT `+strings.Join(sessionColumns, ",")+` FROM mw_agent_session WHERE id=?`, id)
}

// AppendMessage inserts one message and updates session counters.
func (s *Store) AppendMessage(ctx context.Context, sessionID, role, body, externalID, kind string, meta map[string]any) (int64, error) {
	if role != "user" && role != "assistant" {
		return 0, fmt.Errorf("invalid message role %q", role)
	}
	if kind == "" {
		kind = "chat"
	}
	metaJSON := ""
	if meta != nil {
		b, err := json.Marshal(meta)
		if err != nil {
			return 0, err
		}
		metaJSON = string(b)
	}
	tx, err := s.rw.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	var nextSeq int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq),0)+1 FROM mw_agent_message WHERE session=?`, sessionID).Scan(&nextSeq); err != nil {
		return 0, err
	}
	now := time.Now().UnixMilli()
	if _, err := tx.ExecContext(ctx, `INSERT INTO mw_agent_message(session,seq,role,body,at,external_id,kind,meta) VALUES(?,?,?,?,?,?,?,?)`,
		sessionID, nextSeq, role, body, now, externalID, kind, nullIfEmpty(metaJSON)); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE mw_agent_session SET updated_at=?, message_count=(SELECT COUNT(*) FROM mw_agent_message WHERE session=?), synced_at=? WHERE id=?`,
		now, sessionID, now, sessionID); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return nextSeq, nil
}

// MessageExists reports whether a deterministic external ID was already stored.
func (s *Store) MessageExists(ctx context.Context, externalID string) (bool, error) {
	if externalID == "" {
		return false, nil
	}
	var n int64
	err := s.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE external_id=?`, externalID).Scan(&n)
	return n > 0, err
}

// GetSessionByExternal finds a session by provider external ID.
func (s *Store) GetSessionByExternal(ctx context.Context, agentType, externalID string) (map[string]any, error) {
	return s.queryOne(ctx, `SELECT `+strings.Join(sessionColumns, ",")+` FROM mw_agent_session WHERE agent_type=? AND external_id=? ORDER BY updated_at DESC LIMIT 1`, agentType, externalID)
}

func (s *Store) messages(ctx context.Context, id string, fromSeq int64) ([]map[string]any, int64, int64, error) {
	var rows *sql.Rows
	var err error
	if fromSeq > 0 {
		rows, err = s.ro.QueryContext(ctx, `SELECT seq,role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? AND seq>=? ORDER BY seq`, id, fromSeq)
	} else {
		rows, err = s.ro.QueryContext(ctx, `SELECT seq,role,body,at,external_id,kind,meta FROM mw_agent_message WHERE session=? ORDER BY seq`, id)
	}
	if err != nil {
		return nil, 0, 0, err
	}
	defer rows.Close()
	messages := make([]map[string]any, 0)
	var maxSeq, total int64
	for rows.Next() {
		m, err := scanRow(rows, "seq", "role", "body", "at", "external_id", "kind", "meta")
		if err != nil {
			return nil, 0, 0, err
		}
		if raw, ok := m["meta"].(string); ok && strings.TrimSpace(raw) != "" {
			var parsed any
			if json.Unmarshal([]byte(raw), &parsed) == nil {
				m["meta"] = parsed
			}
		} else {
			m["meta"] = nil
		}
		m["seq"] = asInt64(m["seq"])
		maxSeq = asInt64(m["seq"])
		messages = append(messages, m)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, 0, err
	}
	_ = s.ro.QueryRowContext(ctx, `SELECT COUNT(*) FROM mw_agent_message WHERE session=?`, id).Scan(&total)
	if maxSeq == 0 {
		_ = s.ro.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq),0) FROM mw_agent_message WHERE session=?`, id).Scan(&maxSeq)
	}
	return messages, maxSeq, total, nil
}

func (s *Store) unreadSummary(ctx context.Context) (map[string]any, error) {
	rows, err := s.ro.QueryContext(ctx, `
SELECT agent_type,
 SUM(CASE WHEN n > 0 THEN 1 ELSE 0 END) AS sessions,
 SUM(n) AS messages
FROM (
 SELECT s.agent_type AS agent_type,
  (SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=s.id AND m.role='assistant' AND m.seq>s.last_read_seq) AS n
 FROM mw_agent_session s
) GROUP BY agent_type`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byType := map[string]any{}
	var totalMessages, totalSessions int64
	for rows.Next() {
		var agentType string
		var sessions, messages int64
		if err := rows.Scan(&agentType, &sessions, &messages); err != nil {
			return nil, err
		}
		byType[agentType] = map[string]int64{"messages": messages, "sessions": sessions}
		totalMessages += messages
		totalSessions += sessions
	}
	return map[string]any{"unreadMessages": totalMessages, "unreadSessions": totalSessions, "byType": byType}, rows.Err()
}

func (s *Store) attachModel(ctx context.Context, row map[string]any) {
	id := asString(row["id"])
	if id == "" {
		return
	}
	row["model"] = s.setting(ctx, "agent_session_model:"+id)
	row["effort"] = s.setting(ctx, "agent_session_effort:"+id)
}

func (s *Store) setting(ctx context.Context, key string) string {
	var value string
	err := s.ro.QueryRowContext(ctx, `SELECT value FROM mw_setting WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return ""
	}
	if err != nil {
		return ""
	}
	return value
}

// SetSetting upserts a small Hub setting row.
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.rw.ExecContext(ctx, `
INSERT INTO mw_setting(key,value) VALUES(?,?)
ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
		key, value)
	return err
}

// UpdateExternalID records the real provider session ID after lazy creation.
func (s *Store) UpdateExternalID(ctx context.Context, id, externalID string) error {
	_, err := s.rw.ExecContext(ctx, `UPDATE mw_agent_session SET external_id=? WHERE id=?`, externalID, id)
	return err
}

func (s *Store) count(ctx context.Context, query string, args ...any) (int64, error) {
	var n int64
	err := s.ro.QueryRowContext(ctx, query, args...).Scan(&n)
	return n, err
}

func (s *Store) queryOne(ctx context.Context, query string, args ...any) (map[string]any, error) {
	rows, err := s.ro.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return nil, err
		}
		return nil, sql.ErrNoRows
	}
	values := make([]any, len(columns))
	pointers := make([]any, len(columns))
	for i := range values {
		pointers[i] = &values[i]
	}
	if err := rows.Scan(pointers...); err != nil {
		return nil, err
	}
	out := map[string]any{}
	for i, col := range columns {
		out[col] = normalizeValue(values[i])
	}
	return out, nil
}

type rowScanner interface {
	Scan(dest ...any) error
	Columns() ([]string, error)
}

func scanRow(rows rowScanner, columns ...string) (map[string]any, error) {
	values := make([]any, len(columns))
	pointers := make([]any, len(columns))
	for i := range values {
		pointers[i] = &values[i]
	}
	if err := rows.Scan(pointers...); err != nil {
		return nil, err
	}
	out := make(map[string]any, len(columns))
	for i, col := range columns {
		out[col] = normalizeValue(values[i])
	}
	return out, nil
}

func normalizeValue(v any) any {
	switch x := v.(type) {
	case []byte:
		return string(x)
	case time.Time:
		return x.UnixMilli()
	default:
		return x
	}
}

func normalizeSessionRow(row map[string]any) {
	for _, key := range []string{"pinned", "pin_manual", "source_pinned", "title_manual"} {
		if n := asInt64(row[key]); n != 0 {
			row[key] = true
		} else {
			row[key] = false
		}
	}
	for _, key := range []string{"started_at", "updated_at", "message_count", "synced_at", "last_read_seq"} {
		if _, ok := row[key]; ok {
			row[key] = asInt64(row[key])
		}
	}
}

func asInt64(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return int64(x)
	case string:
		var n int64
		_, _ = fmt.Sscanf(x, "%d", &n)
		return n
	case bool:
		if x {
			return 1
		}
	}
	return 0
}

func asString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case []byte:
		return string(x)
	default:
		return fmt.Sprint(x)
	}
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func defaultString(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// ErrNotFound is returned when a session does not exist.
var ErrNotFound = errors.New("会话不存在或已清空")
