package sessioncollect

import "database/sql"

// ensureSchemaSQL 与 Node src/mw/database.mjs 的核心表结构保持一致（IF NOT EXISTS，
// 对已由 Electron 建立的生产库是空操作）。
const ensureSchemaSQL = `
CREATE TABLE IF NOT EXISTS mw_agent_session(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, external_id TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT,
  model_provider TEXT, originator TEXT, cli_version TEXT, source_path TEXT NOT NULL,
  source_mtime INTEGER NOT NULL, source_size INTEGER NOT NULL, started_at INTEGER, updated_at INTEGER,
  message_count INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL,
  agent_type TEXT NOT NULL DEFAULT 'codex',
  pinned INTEGER NOT NULL DEFAULT 0, pin_manual INTEGER NOT NULL DEFAULT 0, source_pinned INTEGER NOT NULL DEFAULT 0,
  last_read_seq INTEGER NOT NULL DEFAULT 0, source_signature TEXT NOT NULL DEFAULT '',
  title_manual INTEGER NOT NULL DEFAULT 0, title_source TEXT NOT NULL DEFAULT '',
  UNIQUE(provider,external_id)
);
CREATE TABLE IF NOT EXISTS mw_agent_message(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL REFERENCES mw_agent_session(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('user','assistant')), body TEXT NOT NULL,
  at INTEGER, external_id TEXT, kind TEXT NOT NULL DEFAULT 'chat', meta TEXT, UNIQUE(session,seq)
);
CREATE TABLE IF NOT EXISTS mw_agent_tool_block(
  session TEXT NOT NULL REFERENCES mw_agent_session(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, block_type TEXT NOT NULL, call_id TEXT, name TEXT, content TEXT NOT NULL,
  is_error INTEGER NOT NULL DEFAULT 0, at INTEGER, PRIMARY KEY(session,seq)
);
CREATE TABLE IF NOT EXISTS mw_setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mw_agent_message_session_seq ON mw_agent_message(session,seq);
CREATE INDEX IF NOT EXISTS mw_agent_session_updated ON mw_agent_session(provider,updated_at);
CREATE INDEX IF NOT EXISTS mw_agent_tool_block_session ON mw_agent_tool_block(session,at,seq);
`

// EnsureSchema 在独立临时库/全新数据目录上建表；生产库已存在时无副作用。
func EnsureSchema(db *sql.DB) error {
	_, err := db.Exec(ensureSchemaSQL)
	return err
}
