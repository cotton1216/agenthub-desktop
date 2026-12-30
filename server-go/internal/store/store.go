// Package store 是 Compere 云端同步服务端的 SQLite 存储层（Go 移植版）。
//
// 行为与 Node 版 src/cloud/cloud-server-store.mjs 保持契约一致：
// 相同的 10 张表/索引、相同的账号隔离与配额、相同的 JSON 字段命名（camelCase）。
// 驱动使用纯 Go 的 modernc.org/sqlite（CGO_ENABLED=0 可交叉编译），
// 可直接打开 Node 版 node:sqlite 写入的 WAL 数据库文件，无需数据迁移。
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const (
	// TokenPrefix 与 Node 版 CLOUD_TOKEN_PREFIX 一致。
	TokenPrefix = "ahcs_"

	defaultMaxBlobBytes         = 12 * 1024 * 1024
	defaultQuotaBytesPerAccount = 2 * 1024 * 1024 * 1024
	defaultRawQuotaBytes        = 512 * 1024 * 1024

	// raw 层批量上限（与 Node 版一致）
	rawMaxEventsPerBatch = 200
	rawMaxEventChars     = 2_000_000
	rawMaxBatchChars     = 6_000_000
)

// HTTPError 携带建议的 HTTP 状态码与可选错误码，供 HTTP 层映射响应。
type HTTPError struct {
	Status int
	Code   string
	Msg    string
}

func (e *HTTPError) Error() string { return e.Msg }

func fail(status int, msg string) *HTTPError {
	return &HTTPError{Status: status, Msg: msg}
}

func failCode(status int, code, msg string) *HTTPError {
	return &HTTPError{Status: status, Code: code, Msg: msg}
}

// Config 打开存储所需配置；零值字段使用与 Node 版相同的默认值。
type Config struct {
	FilePath                string
	BlobDir                 string
	MaxBlobBytes            int64
	QuotaBytesPerAccount    int64
	RawQuotaBytesPerAccount int64
	// Now 返回当前毫秒时间戳；默认 time.Now。测试可注入固定时钟。
	Now func() int64
}

// Store 是云端存储门面，方法集与 Node createCloudServerStore 返回对象对齐。
type Store struct {
	db      *sql.DB
	blobDir string

	maxBlobBytes         int64
	quotaBytesPerAccount int64
	rawQuotaBytes        int64

	now func() int64
}

// Open 打开（必要时创建）数据库、确保 blob 目录、执行建表/迁移。
func Open(cfg Config) (*Store, error) {
	if strings.TrimSpace(cfg.FilePath) == "" {
		return nil, errors.New("cloud server store requires filePath")
	}
	if cfg.BlobDir == "" {
		cfg.BlobDir = filepath.Join(filepath.Dir(cfg.FilePath), "blobs")
	}
	if err := os.MkdirAll(filepath.Dir(cfg.FilePath), 0o755); err != nil {
		return nil, fmt.Errorf("创建数据库目录失败: %w", err)
	}
	if err := os.MkdirAll(cfg.BlobDir, 0o755); err != nil {
		return nil, fmt.Errorf("创建 blob 目录失败: %w", err)
	}

	db, err := sql.Open("sqlite", cfg.FilePath)
	if err != nil {
		return nil, err
	}
	// 与 Node 单连接 DatabaseSync 语义对齐：单写者，避免 SQLite 锁竞争；
	// 所有查询都是亚毫秒级，WAL 下读也走同一连接，行为可预测。
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	ctx := context.Background()
	if _, err := db.ExecContext(ctx, "PRAGMA journal_mode=WAL"); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("设置 WAL 失败: %w", err)
	}
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("设置 busy_timeout 失败: %w", err)
	}

	s := &Store{
		db:                   db,
		blobDir:              cfg.BlobDir,
		maxBlobBytes:         orDefault(cfg.MaxBlobBytes, defaultMaxBlobBytes),
		quotaBytesPerAccount: orDefault(cfg.QuotaBytesPerAccount, defaultQuotaBytesPerAccount),
		rawQuotaBytes:        orDefault(cfg.RawQuotaBytesPerAccount, defaultRawQuotaBytes),
		now:                  cfg.Now,
	}
	if s.now == nil {
		s.now = func() int64 { return time.Now().UnixMilli() }
	}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	_ = os.Chmod(cfg.FilePath, 0o600)
	return s, nil
}

func orDefault(v, d int64) int64 {
	if v > 0 {
		return v
	}
	return d
}

// Close 关闭数据库。
func (s *Store) Close() error { return s.db.Close() }

// DB 暴露底层连接（仅供健康检查/备份等基础设施使用，业务方法不要绕过 Store）。
func (s *Store) DB() *sql.DB { return s.db }

// ---- 建表 DDL（逐字对齐 Node 版，索引名/列名保持一致） ----

var schemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS cloud_tokens(
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_tokens_account ON cloud_tokens(account_id, revoked)`,

	`CREATE TABLE IF NOT EXISTS cloud_sessions(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      origin_id TEXT NOT NULL,
      agent_type TEXT NOT NULL,
      title TEXT NOT NULL,
      cwd TEXT,
      model TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '',
      source_external_id TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0,
      preview TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      unread INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      content_sig TEXT NOT NULL DEFAULT '',
      synced_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id)
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_sessions_list ON cloud_sessions(account_id, updated_at DESC)`,

	`CREATE TABLE IF NOT EXISTS cloud_messages(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'chat',
      body TEXT NOT NULL,
      at INTEGER NOT NULL,
      external_id TEXT NOT NULL DEFAULT '',
      meta_json TEXT,
      hash TEXT NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id, seq)
    )`,

	`CREATE TABLE IF NOT EXISTS cloud_changes(
      change_id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      rev INTEGER NOT NULL,
      at INTEGER NOT NULL
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_changes_pull ON cloud_changes(account_id, change_id)`,

	`CREATE TABLE IF NOT EXISTS cloud_artifacts(
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'other',
      seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, device_id, origin_id, sha256)
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_artifacts_list ON cloud_artifacts(account_id, updated_at DESC)`,

	`CREATE TABLE IF NOT EXISTS cloud_blobs(
      account_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      created_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, sha256)
    )`,

	`CREATE TABLE IF NOT EXISTS cloud_accounts(
      account_id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_accounts_username ON cloud_accounts(username, status)`,

	`CREATE TABLE IF NOT EXISTS cloud_send_tasks(
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      origin_id TEXT NOT NULL,
      body TEXT NOT NULL,
      client_msg_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      not_before INTEGER NOT NULL DEFAULT 0,
      result TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      claimed_at INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      UNIQUE(account_id, client_msg_id)
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_send_claim ON cloud_send_tasks(account_id, device_id, status, not_before, created_at)`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_send_web_list ON cloud_send_tasks(account_id, device_id, origin_id, created_at DESC)`,

	`CREATE TABLE IF NOT EXISTS cloud_raw_sources(
      account_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      agent_type TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      source_name TEXT NOT NULL DEFAULT '',
      source_sha256 TEXT NOT NULL DEFAULT '',
      event_count INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      payload_version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, source_id)
    )`,

	`CREATE TABLE IF NOT EXISTS cloud_raw_events(
      account_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      line_no INTEGER NOT NULL,
      event_kind TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      at INTEGER,
      payload TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(account_id, source_id, line_no)
    )`,
	`CREATE INDEX IF NOT EXISTS idx_cloud_raw_events_line ON cloud_raw_events(account_id, source_id, line_no)`,
}

func (s *Store) migrate() error {
	ctx := context.Background()
	for _, stmt := range schemaStatements {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("建表失败: %w\nSQL: %s", err, stmt)
		}
	}

	// M3a：cloud_messages 增加 canonical blocks 列（旧库平滑加列）。
	if !s.hasColumn("cloud_messages", "blocks_json") {
		if _, err := s.db.ExecContext(ctx, "ALTER TABLE cloud_messages ADD COLUMN blocks_json TEXT"); err != nil {
			return err
		}
	}
	// M3c：raw 源文件名（仅 basename）。
	if s.hasTable("cloud_raw_sources") && !s.hasColumn("cloud_raw_sources", "source_name") {
		if _, err := s.db.ExecContext(ctx, "ALTER TABLE cloud_raw_sources ADD COLUMN source_name TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) hasTable(table string) bool {
	rows, err := s.db.QueryContext(context.Background(),
		"SELECT name FROM sqlite_master WHERE type='table' AND name=?", table)
	if err != nil {
		return false
	}
	defer rows.Close()
	return rows.Next()
}

func (s *Store) hasColumn(table, column string) bool {
	rows, err := s.db.QueryContext(context.Background(), fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return false
		}
		if name == column {
			return true
		}
	}
	return false
}

// ---- 轻量查询助手：返回 map 行，贴近 Node 的 all/one/run 用法 ----

type queryer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func (s *Store) queryMaps(q queryer, query string, args ...any) ([]map[string]any, error) {
	rows, err := q.QueryContext(context.Background(), query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0)
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := make(map[string]any, len(cols))
		for i, c := range cols {
			switch v := vals[i].(type) {
			case []byte:
				m[c] = string(v)
			default:
				m[c] = v
			}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) queryMap(q queryer, query string, args ...any) (map[string]any, error) {
	rows, err := s.queryMaps(q, query, args...)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return rows[0], nil
}

func (s *Store) exec(q queryer, query string, args ...any) (sql.Result, error) {
	return q.ExecContext(context.Background(), query, args...)
}

// withTx 以 BEGIN IMMEDIATE 开启写事务（对齐 Node 的 BEGIN IMMEDIATE）。
func (s *Store) withTx(fn func(q queryer) error) error {
	conn, err := s.db.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	ctx := context.Background()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	if err := fn(conn); err != nil {
		_, _ = conn.ExecContext(ctx, "ROLLBACK")
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		_, _ = conn.ExecContext(ctx, "ROLLBACK")
		return err
	}
	return nil
}

// ---- 行值转换（modernc 返回 int64/string/[]byte/float64/nil） ----

func asString(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	case []byte:
		return string(t)
	case int64:
		return strconv.FormatInt(t, 10)
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	default:
		return fmt.Sprint(t)
	}
}

func asInt64(v any) int64 {
	switch t := v.(type) {
	case nil:
		return 0
	case int64:
		return t
	case int:
		return int64(t)
	case float64:
		return int64(t)
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(t), 10, 64)
		return n
	case []byte:
		n, _ := strconv.ParseInt(strings.TrimSpace(string(t)), 10, 64)
		return n
	default:
		return 0
	}
}

func asBool(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case bool:
		return t
	case int64:
		return t != 0
	case float64:
		return t != 0
	case string:
		return t == "1" || strings.EqualFold(t, "true")
	default:
		return false
	}
}

func (s *Store) nowMs() int64 { return s.now() }
