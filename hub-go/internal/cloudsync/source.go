package cloudsync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	_ "modernc.org/sqlite"
)

// 本文件把云端同步需要的本机 SQLite 访问收敛到 Source 接口。
// 生产实现 LegacySource 直接读旧版 agenthub.sqlite（与 mobilehost 同一个库），
// 只写 mw_setting 同步游标与 mw_cloud_* 镜像表，绝不改 mw_agent_session/message。

// SyncSession 是推送所需的会话行（已补 model/effort/preview/unread）。
type SyncSession struct {
	ID           string
	AgentType    string
	ExternalID   string
	Title        string
	Cwd          *string // 保留 NULL 语义：quickSig 中序列化为 null（Node 原样取库值）
	Model        string
	Effort       string
	Preview      string
	UpdatedAt    *float64 // 真实库有 REAL/INTEGER/NULL 混合存储；NULL 在指纹中为 null
	MessageCount int64
	Unread       int64
	LastReadSeq  int64
	Pinned       bool
}

// SyncMessage 是一条原始消息行（脱敏/清洗在编排层完成）。
type SyncMessage struct {
	Seq        int64
	Role       string
	Kind       string
	Body       string
	At         int64
	ExternalID string
	Meta       string // 原始 meta JSON 文本，空串表示 NULL
}

// Source 是同步编排依赖的本机存储能力（测试可替换为内存 fake）。
type Source interface {
	ListCandidateSessions(ctx context.Context, onlyIDs []string) ([]SyncSession, error)
	GetMessages(ctx context.Context, sessionID string) ([]SyncMessage, error)
	GetSetting(ctx context.Context, key string) (string, error)
	SetSetting(ctx context.Context, key, value string) error
	UpsertMirrorSession(ctx context.Context, s CloudSession) (string, error)
	UpsertMirrorMessages(ctx context.Context, key string, msgs []CloudMessage, fullSnapshot bool) error
	Close() error
}

// LegacySource 基于旧版 agenthub.sqlite 的 Source 实现。
type LegacySource struct {
	db *sql.DB
}

// OpenLegacy 以读写方式打开旧库（同步游标/镜像需要写），并确保镜像表存在。
func OpenLegacy(path string) (*LegacySource, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("legacy database path is empty")
	}
	if err := ensureDir(filepath.Dir(path)); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if _, err := db.Exec(`PRAGMA busy_timeout=8000`); err != nil {
		_ = db.Close()
		return nil, err
	}
	s := &LegacySource{db: db}
	if err := s.ensureMirrorTables(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

// OpenLegacyReadOnly 以 query_only 方式打开，供 dry-run 演练，保证不写任何数据。
func OpenLegacyReadOnly(path string) (*LegacySource, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if _, err := db.Exec(`PRAGMA query_only=ON`); err != nil {
		_ = db.Close()
		return nil, err
	}
	if _, err := db.Exec(`PRAGMA busy_timeout=5000`); err != nil {
		_ = db.Close()
		return nil, err
	}
	return &LegacySource{db: db}, nil
}

// Close 释放数据库句柄。
func (s *LegacySource) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

const candidateSQLHead = `
SELECT s.id, s.agent_type, COALESCE(s.external_id,''), s.title, s.cwd,
       s.updated_at, s.message_count, s.pinned, s.last_read_seq,
       (SELECT COUNT(*) FROM mw_agent_message m WHERE m.session=s.id AND m.role='assistant' AND m.seq>s.last_read_seq) AS unread_count,
       (SELECT body FROM mw_agent_message pm WHERE pm.session=s.id ORDER BY pm.seq DESC LIMIT 1) AS preview_body
FROM mw_agent_session s
WHERE s.agent_type IN ('codex','doubao','ruyi','workbuddy')
  AND COALESCE(s.external_id,'') NOT LIKE 'auto:%'
`

const candidateSQLTail = `
ORDER BY s.pinned DESC, s.updated_at DESC, s.id DESC`

// ListCandidateSessions 列出可同步会话；onlyIDs 非空时仅返回指定会话。
func (s *LegacySource) ListCandidateSessions(ctx context.Context, onlyIDs []string) ([]SyncSession, error) {
	whereExtra := ""
	args := make([]any, 0, len(onlyIDs))
	if len(onlyIDs) > 0 {
		placeholders := make([]string, 0, len(onlyIDs))
		for _, id := range onlyIDs {
			if strings.TrimSpace(id) == "" {
				continue
			}
			placeholders = append(placeholders, "?")
			args = append(args, id)
		}
		if len(placeholders) == 0 {
			return []SyncSession{}, nil
		}
		whereExtra = "AND s.id IN (" + strings.Join(placeholders, ",") + ")"
	}
	rows, err := s.db.QueryContext(ctx, candidateSQLHead+whereExtra+candidateSQLTail, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SyncSession, 0)
	for rows.Next() {
		// 真实库存在 INTEGER/REAL/NULL 混合存储（个别 ruyi 行 updated_at 为 REAL，
		// 个别 codex 行为 NULL），统一扫到 any 再宽松转换，避免驱动类型扫描失败。
		values := make([]any, 11)
		ptrs := make([]any, 11)
		for i := range values {
			ptrs[i] = &values[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := SyncSession{
			ID:           toText(values[0]),
			AgentType:    toText(values[1]),
			ExternalID:   toText(values[2]),
			Title:        toText(values[3]),
			Cwd:          toTextPtr(values[4]),
			MessageCount: toInt64(values[6]),
			Pinned:       toInt64(values[7]) != 0,
			LastReadSeq:  toInt64(values[8]),
			Unread:       toInt64(values[9]),
			Preview:      previewForSync(toText(values[10])),
		}
		if values[5] != nil {
			f := toFloat64(values[5])
			row.UpdatedAt = &f
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	if err := s.attachModelEffort(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// attachModelEffort 一次性加载 agent_session_model:/effort: 设置，避免逐行查询。
func (s *LegacySource) attachModelEffort(ctx context.Context, sessions []SyncSession) error {
	rows, err := s.db.QueryContext(ctx,
		`SELECT key, value FROM mw_setting
		 WHERE key LIKE 'agent_session_model:%' OR key LIKE 'agent_session_effort:%'`)
	if err != nil {
		return err
	}
	defer rows.Close()
	models := map[string]string{}
	efforts := map[string]string{}
	for rows.Next() {
		var keyRaw, valueRaw any
		if err := rows.Scan(&keyRaw, &valueRaw); err != nil {
			return err
		}
		key, value := toText(keyRaw), toText(valueRaw)
		switch {
		case strings.HasPrefix(key, "agent_session_model:"):
			models[strings.TrimPrefix(key, "agent_session_model:")] = value
		case strings.HasPrefix(key, "agent_session_effort:"):
			efforts[strings.TrimPrefix(key, "agent_session_effort:")] = value
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range sessions {
		sessions[i].Model = models[sessions[i].ID]
		sessions[i].Effort = efforts[sessions[i].ID]
	}
	return nil
}

// GetMessages 读取一个会话的全部消息（按 seq 升序）。
func (s *LegacySource) GetMessages(ctx context.Context, sessionID string) ([]SyncMessage, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT seq, role, COALESCE(body,''), COALESCE(at,0), COALESCE(external_id,''), COALESCE(kind,'chat'), COALESCE(meta,'')
		 FROM mw_agent_message WHERE session=? ORDER BY seq`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SyncMessage, 0)
	for rows.Next() {
		values := make([]any, 7)
		ptrs := make([]any, 7)
		for i := range values {
			ptrs[i] = &values[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := SyncMessage{
			Seq:        toInt64(values[0]),
			Role:       toText(values[1]),
			Body:       toText(values[2]),
			At:         toInt64(values[3]),
			ExternalID: toText(values[4]),
			Kind:       toText(values[5]),
			Meta:       toText(values[6]),
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// GetSetting 读取 mw_setting；不存在返回空串。
func (s *LegacySource) GetSetting(ctx context.Context, key string) (string, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM mw_setting WHERE key=?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return value, err
}

// SetSetting upsert 一个 mw_setting 键值。
func (s *LegacySource) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO mw_setting(key,value) VALUES(?,?)
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

func (s *LegacySource) ensureMirrorTables(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS mw_cloud_session(
  key TEXT PRIMARY KEY,device_id TEXT NOT NULL,device_name TEXT NOT NULL DEFAULT '',platform TEXT NOT NULL DEFAULT '',
  origin_id TEXT NOT NULL,agent_type TEXT NOT NULL,title TEXT NOT NULL,cwd TEXT,model TEXT NOT NULL DEFAULT '',effort TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,message_count INTEGER NOT NULL DEFAULT 0,preview TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,unread INTEGER NOT NULL DEFAULT 0,rev INTEGER NOT NULL DEFAULT 1,synced_at INTEGER NOT NULL,
  source_external_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_mw_cloud_session_list ON mw_cloud_session(updated_at DESC);
CREATE TABLE IF NOT EXISTS mw_cloud_message(
  session_key TEXT NOT NULL,seq INTEGER NOT NULL,role TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'chat',
  body TEXT NOT NULL,at INTEGER NOT NULL,external_id TEXT NOT NULL DEFAULT '',meta TEXT,blocks TEXT,
  PRIMARY KEY(session_key,seq)
);`); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx, `PRAGMA table_info(mw_cloud_message)`)
	if err != nil {
		return err
	}
	hasBlocks := false
	for rows.Next() {
		var cid, notNull, pk int
		var name, ctype string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		if name == "blocks" {
			hasBlocks = true
		}
	}
	rows.Close()
	if !hasBlocks {
		if _, err := s.db.ExecContext(ctx, `ALTER TABLE mw_cloud_message ADD COLUMN blocks TEXT`); err != nil {
			return err
		}
	}
	return nil
}

// UpsertMirrorSession 写入/更新一条云端会话镜像（rev 防乱序，对齐 Node）。
func (s *LegacySource) UpsertMirrorSession(ctx context.Context, cs CloudSession) (string, error) {
	key := cs.DeviceID + ":" + cs.OriginID
	now := time.Now().UnixMilli()
	cwd := ""
	if cs.Cwd != nil {
		cwd = *cs.Cwd
	}
	updatedAt := cs.UpdatedAt
	if updatedAt <= 0 {
		updatedAt = now
	}
	rev := cs.Rev
	if rev <= 0 {
		rev = 1
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO mw_cloud_session(key,device_id,device_name,platform,origin_id,agent_type,title,cwd,model,effort,
  updated_at,message_count,preview,pinned,unread,rev,synced_at,source_external_id)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(key) DO UPDATE SET
  device_name=excluded.device_name,platform=excluded.platform,agent_type=excluded.agent_type,
  title=CASE WHEN excluded.rev>=mw_cloud_session.rev THEN excluded.title ELSE mw_cloud_session.title END,
  cwd=COALESCE(excluded.cwd,mw_cloud_session.cwd),
  updated_at=MAX(mw_cloud_session.updated_at,excluded.updated_at),message_count=excluded.message_count,
  preview=excluded.preview,pinned=excluded.pinned,unread=excluded.unread,
  rev=MAX(mw_cloud_session.rev,excluded.rev),synced_at=excluded.synced_at,
  source_external_id=excluded.source_external_id`,
		key, cs.DeviceID, cs.DeviceName, cs.Platform, cs.OriginID, defaultStr(cs.AgentType, "codex"),
		defaultStr(cs.Title, "未命名会话"), nullIfEmpty(cwd), cs.Model, cs.Effort,
		updatedAt, max64(0, cs.MessageCount), truncateRunes(cs.Preview, 1000), boolInt(cs.Pinned),
		max64(0, cs.Unread), rev, now, cs.SourceExternalID)
	return key, err
}

// UpsertMirrorMessages 写入镜像消息；fullSnapshot 时删除本次集合之外的旧 seq。
func (s *LegacySource) UpsertMirrorMessages(ctx context.Context, key string, msgs []CloudMessage, fullSnapshot bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if fullSnapshot {
		keep := make(map[int64]bool, len(msgs))
		for _, m := range msgs {
			keep[m.Seq] = true
		}
		rows, err := tx.QueryContext(ctx, `SELECT seq FROM mw_cloud_message WHERE session_key=?`, key)
		if err != nil {
			return err
		}
		var stale []int64
		for rows.Next() {
			var seq int64
			if err := rows.Scan(&seq); err != nil {
				rows.Close()
				return err
			}
			if !keep[seq] {
				stale = append(stale, seq)
			}
		}
		rows.Close()
		for _, seq := range stale {
			if _, err := tx.ExecContext(ctx, `DELETE FROM mw_cloud_message WHERE session_key=? AND seq=?`, key, seq); err != nil {
				return err
			}
		}
	}

	for _, m := range msgs {
		meta := compactJSONOrNull(m.Meta)
		blocks := blocksJSONOrNull(m.Blocks)
		if _, err := tx.ExecContext(ctx, `
INSERT INTO mw_cloud_message(session_key,seq,role,kind,body,at,external_id,meta,blocks)
VALUES(?,?,?,?,?,?,?,?,?)
ON CONFLICT(session_key,seq) DO UPDATE SET
  role=excluded.role,kind=excluded.kind,body=excluded.body,at=excluded.at,
  external_id=excluded.external_id,meta=excluded.meta,blocks=excluded.blocks`,
			key, m.Seq, defaultStr(m.Role, "user"), defaultStr(m.Kind, "chat"), m.Body, m.At,
			m.ExternalID, meta, blocks); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func compactJSONOrNull(raw json.RawMessage) any {
	if len(bytesTrimSpace(raw)) == 0 || string(raw) == "null" {
		return nil
	}
	var v any
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return nil
	}
	out, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return string(out)
}

func blocksJSONOrNull(raw json.RawMessage) any {
	if len(bytesTrimSpace(raw)) == 0 || string(raw) == "null" {
		return nil
	}
	var arr []any
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	if err := dec.Decode(&arr); err != nil || len(arr) == 0 {
		return nil
	}
	out, err := json.Marshal(arr)
	if err != nil {
		return nil
	}
	if len(out) > 120_000 {
		out = out[:120_000]
	}
	return string(out)
}

func bytesTrimSpace(b []byte) []byte {
	return []byte(strings.TrimSpace(string(b)))
}

func ensureDir(dir string) error {
	if strings.TrimSpace(dir) == "" || dir == "." {
		return nil
	}
	return os.MkdirAll(dir, 0o755)
}

func defaultStr(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

func nullIfEmpty(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

// toInt64 宽松转换 SQLite 驱动返回的 int64/float64/string/bool（真实库存在混合存储）。
func toInt64(v any) int64 {
	switch x := v.(type) {
	case nil:
		return 0
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return int64(x)
	case float32:
		return int64(x)
	case bool:
		if x {
			return 1
		}
		return 0
	case []byte:
		return parseLenientInt(string(x))
	case string:
		return parseLenientInt(x)
	default:
		return 0
	}
}

func toFloat64(v any) float64 {
	switch x := v.(type) {
	case nil:
		return 0
	case float64:
		return x
	case float32:
		return float64(x)
	case int64:
		return float64(x)
	case int:
		return float64(x)
	case []byte:
		f, _ := strconv.ParseFloat(strings.TrimSpace(string(x)), 64)
		return f
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f
	case bool:
		if x {
			return 1
		}
		return 0
	default:
		return 0
	}
}

func toText(v any) string {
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

func toTextPtr(v any) *string {
	if v == nil {
		return nil
	}
	s := toText(v)
	return &s
}

// previewForSync 对齐 mw/agent-sessions.mjs 的列表预览：折叠空白后按 UTF-16
// 码元截到 80 个单位，超出追加 U+2026。该值同时用于 quickSig 与推送预览。
func previewForSync(raw string) string {
	text := collapseWhitespace(raw)
	units := utf16.Encode([]rune(text))
	if len(units) > 80 {
		return string(utf16.Decode(units[:80])) + "…"
	}
	return text
}

func parseLenientInt(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return n
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return int64(f)
	}
	return 0
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func collapseWhitespace(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
