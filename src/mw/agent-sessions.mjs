import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { Fault } from '../store.mjs';
import {
  defaultCodexHome,
  defaultCodexSessionsDir,
  listCodexSessionFiles,
  loadCodexThreadTitles,
  MAX_CODEX_FILES,
  MAX_CODEX_FILE_BYTES,
  parseCodexSessionFile,
} from '../codex-sessions.mjs';

const PROVIDER = 'codex';
const ENABLED_KEY = 'agent_sync:codex:enabled';
const LAST_SYNC_KEY = 'agent_sync:codex:last_sync';
const SESSION_COLUMNS = 'id,provider,external_id,title,cwd,model_provider,originator,cli_version,started_at,updated_at,message_count,synced_at';

export function createAgentSessions(ctx, { codexSessionsDir, codexHome } = {}) {
  const { all, one, write, tx } = ctx;
  const directory = () => codexSessionsDir || defaultCodexSessionsDir();
  const homeDir = () => codexHome || defaultCodexHome();
  const setting = key => one('SELECT value FROM mw_setting WHERE key=?', key)?.value;
  const setSetting = (key, value) => write(
    'INSERT INTO mw_setting(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key, String(value),
  );
  const enabled = () => setting(ENABLED_KEY) === '1';
  const directoryExists = () => {
    try { return statSync(directory()).isDirectory(); } catch { return false; }
  };

  function state() {
    const sessions = all(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE provider=? ORDER BY updated_at DESC, id DESC`, PROVIDER);
    return {
      enabled: enabled(),
      directory: directory(),
      directoryExists: directoryExists(),
      lastSyncAt: Number(setting(LAST_SYNC_KEY)) || null,
      maxFiles: MAX_CODEX_FILES,
      maxFileBytes: MAX_CODEX_FILE_BYTES,
      sessions,
    };
  }

  return {
    agentSessions: () => state(),

    agentSession(data) {
      const id = typeof data === 'string' ? data : data?.id;
      if (typeof id !== 'string' || !id || id.length > 200) throw new Fault(400, '无效的会话 ID');
      const session = one(`SELECT ${SESSION_COLUMNS} FROM mw_agent_session WHERE provider=? AND id=?`, PROVIDER, id);
      if (!session) throw new Fault(404, 'Agent 会话不存在或已清空');
      const messages = all(
        'SELECT seq,role,body,at FROM mw_agent_message WHERE session=? ORDER BY seq',
        id,
      );
      return { session, messages };
    },

    setAgentSync(data) {
      setSetting(ENABLED_KEY, data?.enabled ? '1' : '0');
      return state();
    },

    syncAgentSessions() {
      if (!enabled()) throw new Fault(409, '请先启用 Codex 本地会话同步');
      if (!directoryExists()) throw new Fault(404, '未找到 Codex 会话目录：' + directory());
      const listing = listCodexSessionFiles(directory(), { limit: MAX_CODEX_FILES });
      const codexTitles = loadCodexThreadTitles(homeDir());
      const now = Date.now();
      const result = {
        totalFiles: listing.total,
        handledFiles: listing.files.length,
        truncated: listing.truncated,
        synced: 0,
        renamed: 0,
        skipped: 0,
        tooLarge: 0,
        errors: [],
      };
      for (const file of listing.files) {
        const existing = one(
          'SELECT id,title,source_mtime,source_size FROM mw_agent_session WHERE provider=? AND source_path=?',
          PROVIDER, file.path,
        );
        const codexTitle = codexTitles.get(resolve(file.path));
        if (existing && existing.source_mtime === file.mtime && existing.source_size === file.size) {
          if (codexTitle && codexTitle !== existing.title) {
            write('UPDATE mw_agent_session SET title=?,synced_at=? WHERE id=?', codexTitle, now, existing.id);
            result.renamed++;
          } else {
            result.skipped++;
          }
          continue;
        }
        if (file.size > MAX_CODEX_FILE_BYTES) {
          result.tooLarge++;
          continue;
        }
        let parsed;
        try {
          parsed = parseCodexSessionFile(file.path, file);
        } catch (error) {
          if (result.errors.length < 5) result.errors.push({ file: basename(file.path), message: error.message });
          continue;
        }
        if (!parsed.messages.length && !parsed.externalId) {
          result.skipped++;
          continue;
        }
        const id = `${PROVIDER}:${parsed.externalId}`;
        const title = codexTitle || parsed.title;
        tx(() => {
          write(
            `INSERT INTO mw_agent_session(
              id,provider,external_id,title,cwd,model_provider,originator,cli_version,source_path,
              source_mtime,source_size,started_at,updated_at,message_count,synced_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              provider=excluded.provider,external_id=excluded.external_id,title=excluded.title,cwd=excluded.cwd,
              model_provider=excluded.model_provider,originator=excluded.originator,cli_version=excluded.cli_version,
              source_path=excluded.source_path,source_mtime=excluded.source_mtime,source_size=excluded.source_size,
              started_at=excluded.started_at,updated_at=excluded.updated_at,message_count=excluded.message_count,
              synced_at=excluded.synced_at`,
            id, PROVIDER, parsed.externalId, title, parsed.cwd, parsed.modelProvider, parsed.originator,
            parsed.cliVersion, file.path, file.mtime, file.size, parsed.startedAt, parsed.updatedAt,
            parsed.messages.length, now,
          );
          write('DELETE FROM mw_agent_message WHERE session=?', id);
          parsed.messages.forEach((message, index) => {
            write(
              'INSERT INTO mw_agent_message(session,seq,role,body,at,external_id) VALUES (?,?,?,?,?,?)',
              id, index + 1, message.role, message.text, message.at, message.externalId,
            );
          });
        });
        result.synced++;
      }
      setSetting(LAST_SYNC_KEY, now);
      return { ...state(), sync: result };
    },

    clearAgentSessions() {
      tx(() => {
        write('DELETE FROM mw_agent_message');
        write('DELETE FROM mw_agent_session');
        setSetting(ENABLED_KEY, '0');
        write('DELETE FROM mw_setting WHERE key=?', LAST_SYNC_KEY);
      });
      return state();
    },
  };
}