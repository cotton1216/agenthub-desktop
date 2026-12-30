// Package branchstore 持久化 Hub 侧 Codex 分支执行记录。
//
// Codex ephemeral fork 不会写 state_5.sqlite/rollout，也不会出现在桌面侧边栏；
// 因此 Hub 必须自己保留“原线程 -> 实际执行分支 -> 结果/错误”的审计链，不能再把
// 这些 fork ID 仅放进一个会被同步器清理的黑名单。
package branchstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

const (
	ModePersistent = "persistent"
	ModeEphemeral  = "ephemeral"

	StatusPlanned   = "planned"
	StatusRunning   = "running"
	StatusCompleted = "completed"
	StatusFailed    = "failed"
	StatusCanceled  = "canceled"
	StatusArchived  = "archived"

	WritebackPending   = "pending"
	WritebackSucceeded = "succeeded"
	WritebackFailed    = "failed"
	WritebackSkipped   = "skipped"
)

// BranchRun 是一次“原会话因写锁或显式选择而在分支线程执行”的记录。
type BranchRun struct {
	ID              string `json:"id"`
	ParentSessionID string `json:"parentSessionId"`
	ParentThreadID  string `json:"parentThreadId"`
	ForkThreadID    string `json:"forkThreadId"`
	Workdir         string `json:"workdir,omitempty"`
	Mode            string `json:"mode"`
	Reason          string `json:"reason"`
	Policy          string `json:"policy"`
	Status          string `json:"status"`
	RequestID       string `json:"requestId"`
	ClientMsgID     string `json:"clientMsgId"`
	PromptExcerpt   string `json:"promptExcerpt"`
	ResultExcerpt   string `json:"resultExcerpt"`
	ErrorCode       string `json:"errorCode"`
	ErrorMessage    string `json:"errorMessage"`
	HolderPID       int    `json:"holderPid"`
	WaitedMS        int64  `json:"waitedMs"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	CompletedAt     int64  `json:"completedAt,omitempty"`
	WritebackStatus string `json:"writebackStatus,omitempty"`
	WritebackError  string `json:"writebackError,omitempty"`
	WritebackAt     int64  `json:"writebackAt,omitempty"`
	WritebackItems  int    `json:"writebackItems,omitempty"`
	MetaJSON        string `json:"metaJson,omitempty"`
}

// Store 是 branch_runs 的 SQLite 存储。
type Store struct {
	db  *sql.DB
	now func() int64
}

// Open 打开/创建 Hub Go 数据库并执行迁移。
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("branch store requires db path")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("创建 hub-go 数据目录失败: %w", err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, "PRAGMA journal_mode=WAL"); err != nil {
		_ = db.Close()
		return nil, err
	}
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		_ = db.Close()
		return nil, err
	}
	s := &Store{db: db, now: func() int64 { return time.Now().UnixMilli() }}
	if err := s.migrate(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	_ = os.Chmod(path, 0o600)
	return s, nil
}

func (s *Store) migrate(ctx context.Context) error {
	const schema = `
CREATE TABLE IF NOT EXISTS codex_branch_run (
  id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL DEFAULT '',
  parent_thread_id TEXT NOT NULL,
  fork_thread_id TEXT NOT NULL DEFAULT '',
  workdir TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  policy TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  request_id TEXT NOT NULL DEFAULT '',
  client_msg_id TEXT NOT NULL DEFAULT '',
  prompt_excerpt TEXT NOT NULL DEFAULT '',
  result_excerpt TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  holder_pid INTEGER NOT NULL DEFAULT 0,
  waited_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER NOT NULL DEFAULT 0,
  writeback_status TEXT NOT NULL DEFAULT '',
  writeback_error TEXT NOT NULL DEFAULT '',
  writeback_at INTEGER NOT NULL DEFAULT 0,
  writeback_items INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_codex_branch_parent
  ON codex_branch_run(parent_thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_codex_branch_fork
  ON codex_branch_run(fork_thread_id);
CREATE INDEX IF NOT EXISTS idx_codex_branch_status
  ON codex_branch_run(status, created_at DESC);`
	if _, err := s.db.ExecContext(ctx, schema); err != nil {
		return err
	}
	return s.ensureColumns(ctx)
}

func (s *Store) ensureColumns(ctx context.Context) error {
	rows, err := s.db.QueryContext(ctx, `PRAGMA table_info(codex_branch_run)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notNull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notNull, &dflt, &pk); err != nil {
			return err
		}
		existing[name] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	columns := []struct {
		name string
		ddl  string
	}{
		{"workdir", "ALTER TABLE codex_branch_run ADD COLUMN workdir TEXT NOT NULL DEFAULT ''"},
		{"writeback_status", "ALTER TABLE codex_branch_run ADD COLUMN writeback_status TEXT NOT NULL DEFAULT ''"},
		{"writeback_error", "ALTER TABLE codex_branch_run ADD COLUMN writeback_error TEXT NOT NULL DEFAULT ''"},
		{"writeback_at", "ALTER TABLE codex_branch_run ADD COLUMN writeback_at INTEGER NOT NULL DEFAULT 0"},
		{"writeback_items", "ALTER TABLE codex_branch_run ADD COLUMN writeback_items INTEGER NOT NULL DEFAULT 0"},
	}
	for _, col := range columns {
		if existing[col.name] {
			continue
		}
		if _, err := s.db.ExecContext(ctx, col.ddl); err != nil {
			return err
		}
	}
	return nil
}

// Close 关闭数据库。
func (s *Store) Close() error { return s.db.Close() }

// Create 写入一条 planned/running 记录；ID 和时间戳可由存储补齐。
func (s *Store) Create(ctx context.Context, in BranchRun) (*BranchRun, error) {
	now := s.now()
	if in.ID == "" {
		in.ID = "br_" + uuid.NewString()
	}
	if in.Status == "" {
		in.Status = StatusPlanned
	}
	if in.CreatedAt == 0 {
		in.CreatedAt = now
	}
	if in.UpdatedAt == 0 {
		in.UpdatedAt = now
	}
	if in.MetaJSON == "" {
		in.MetaJSON = "{}"
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO codex_branch_run(
  id,parent_session_id,parent_thread_id,fork_thread_id,workdir,mode,reason,policy,status,
  request_id,client_msg_id,prompt_excerpt,result_excerpt,error_code,error_message,
  holder_pid,waited_ms,created_at,updated_at,completed_at,meta_json
) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		in.ID, in.ParentSessionID, in.ParentThreadID, in.ForkThreadID, in.Workdir, in.Mode, in.Reason, in.Policy, in.Status,
		in.RequestID, in.ClientMsgID, excerpt(in.PromptExcerpt, 4000), in.ResultExcerpt, in.ErrorCode, in.ErrorMessage,
		in.HolderPID, in.WaitedMS, in.CreatedAt, in.UpdatedAt, in.CompletedAt, in.MetaJSON)
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, in.ID)
}

// MarkForkCreated 记录 Codex 返回的实际 fork thread ID，并进入 running。
func (s *Store) MarkForkCreated(ctx context.Context, id, forkThreadID string) error {
	res, err := s.db.ExecContext(ctx, `
UPDATE codex_branch_run
SET fork_thread_id=?, status=?, updated_at=?
WHERE id=?`, strings.TrimSpace(forkThreadID), StatusRunning, s.now(), id)
	if err != nil {
		return err
	}
	return requireOne(res, id)
}

// Complete 标记分支执行成功并保存结果摘要。
func (s *Store) Complete(ctx context.Context, id, resultExcerpt string) error {
	now := s.now()
	res, err := s.db.ExecContext(ctx, `
UPDATE codex_branch_run
SET status=?, result_excerpt=?, error_code='', error_message='', updated_at=?, completed_at=?
WHERE id=?`, StatusCompleted, excerpt(resultExcerpt, 8000), now, now, id)
	if err != nil {
		return err
	}
	return requireOne(res, id)
}

// Fail 标记分支执行失败；错误信息只保存安全摘要，不保存 token 或完整环境变量。
func (s *Store) Fail(ctx context.Context, id, code, message string) error {
	now := s.now()
	res, err := s.db.ExecContext(ctx, `
UPDATE codex_branch_run
SET status=?, error_code=?, error_message=?, updated_at=?, completed_at=?
WHERE id=?`, StatusFailed, strings.TrimSpace(code), excerpt(message, 2000), now, now, id)
	if err != nil {
		return err
	}
	return requireOne(res, id)
}

// Archive 标记 Codex 侧已归档；Hub 审计记录仍保留。
func (s *Store) Archive(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `
UPDATE codex_branch_run
SET status=?, updated_at=?, completed_at=CASE WHEN completed_at=0 THEN ? ELSE completed_at END
WHERE id=?`, StatusArchived, s.now(), s.now(), id)
	if err != nil {
		return err
	}
	return requireOne(res, id)
}

// MarkWriteback 记录把分支回合回写到原 Codex 线程的结果。
func (s *Store) MarkWriteback(ctx context.Context, id, status, errMsg string, items int) error {
	now := s.now()
	res, err := s.db.ExecContext(ctx, `
UPDATE codex_branch_run
SET writeback_status=?, writeback_error=?, writeback_items=?, writeback_at=?, updated_at=?
WHERE id=?`, status, excerpt(errMsg, 2000), items, now, now, id)
	if err != nil {
		return err
	}
	return requireOne(res, id)
}

// Get 按 ID 查询分支记录。
func (s *Store) Get(ctx context.Context, id string) (*BranchRun, error) {
	row := s.db.QueryRowContext(ctx, selectColumns+` WHERE id=?`, id)
	return scanRow(row)
}

// ListByParent 按原线程 ID 查询分支执行历史；parentSessionID 也可作为兼容查询条件。
func (s *Store) ListByParent(ctx context.Context, parentThreadID, parentSessionID string, limit int) ([]*BranchRun, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	query := selectColumns + ` WHERE parent_thread_id=? OR (? != '' AND parent_session_id=?)
ORDER BY created_at DESC, id DESC LIMIT ?`
	rows, err := s.db.QueryContext(ctx, query, parentThreadID, parentSessionID, parentSessionID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanRows(rows)
}

const selectColumns = `
SELECT id,parent_session_id,parent_thread_id,fork_thread_id,workdir,mode,reason,policy,status,
       request_id,client_msg_id,prompt_excerpt,result_excerpt,error_code,error_message,
       holder_pid,waited_ms,created_at,updated_at,completed_at,
       writeback_status,writeback_error,writeback_at,writeback_items,meta_json
FROM codex_branch_run`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanRow(row rowScanner) (*BranchRun, error) {
	var b BranchRun
	err := row.Scan(
		&b.ID, &b.ParentSessionID, &b.ParentThreadID, &b.ForkThreadID, &b.Workdir, &b.Mode, &b.Reason, &b.Policy, &b.Status,
		&b.RequestID, &b.ClientMsgID, &b.PromptExcerpt, &b.ResultExcerpt, &b.ErrorCode, &b.ErrorMessage,
		&b.HolderPID, &b.WaitedMS, &b.CreatedAt, &b.UpdatedAt, &b.CompletedAt,
		&b.WritebackStatus, &b.WritebackError, &b.WritebackAt, &b.WritebackItems, &b.MetaJSON,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

func scanRows(rows *sql.Rows) ([]*BranchRun, error) {
	out := make([]*BranchRun, 0)
	for rows.Next() {
		b, err := scanRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func requireOne(res sql.Result, id string) error {
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("branch run not found: %s", id)
	}
	return nil
}

func excerpt(s string, max int) string {
	s = strings.TrimSpace(s)
	if len(s) <= max {
		return s
	}
	return s[:max] + "…"
}
