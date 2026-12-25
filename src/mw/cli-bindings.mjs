import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Fault, required } from '../store.mjs';
import { matchDefaultBindings } from '../cli-sessions.mjs';
import { AUTO_CLI_SESSION } from '../cli-adapters.mjs';

export { AUTO_CLI_SESSION };

const ADAPTERS = ['codex', 'doubao'];
const SESSION_ID_OK = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);

export function validWorkdir(path) {
  if (typeof path !== 'string' || !path || path !== resolve(path)) {
    throw new Fault(400, '请选择有效的 CLI 工作目录');
  }
  try {
    const real = realpathSync(path);
    if (real !== resolve('/') && statSync(real).isDirectory()) return real;
  } catch {}
  throw new Fault(400, 'CLI 工作目录不存在、不可访问，或是文件系统根目录');
}

export function createCliBindings(ctx) {
  const { all, one, write, tx, space, missing, snapshot } = ctx;
  const assignmentsFor = (id, adapter, workdir, overwrite, candidates, preferNewCodex) => {
    const sessions = all('SELECT id,name,agent FROM mw_session WHERE space=? ORDER BY rowid', id);
    const existing = all('SELECT b.session,b.cli_session AS cliSession FROM mw_cli_binding b JOIN mw_session s ON s.id=b.session WHERE s.space=?', id);
    return matchDefaultBindings({ sessions, existing, candidates, adapter, workdir, overwrite, preferNewCodex });
  };
  const selectBinding = `SELECT b.session,b.adapter,b.cli_session AS cliSession,b.workdir,b.updated,
      s.space,s.name,s.agent,s.kind
    FROM mw_cli_binding b JOIN mw_session s ON s.id=b.session`;

  return {
    bindCli(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const actor = one('SELECT id FROM mw_session WHERE space=? AND id=?', id, data.session ?? null);
        if (!actor) throw missing();
        if (!ADAPTERS.includes(data.adapter)) throw new Fault(400, '请选择有效的 CLI 类型');
        const cliSession = required(data.cliSession, 'CLI 会话 ID 或名称', 200);
        const workdir = validWorkdir(data.workdir);
        write(`INSERT INTO mw_cli_binding(session,adapter,cli_session,workdir,updated) VALUES (?,?,?,?,?)
          ON CONFLICT(session) DO UPDATE SET adapter=excluded.adapter,cli_session=excluded.cli_session,
            workdir=excluded.workdir,updated=excluded.updated`,
        actor.id, data.adapter, cliSession, workdir, Date.now());
        return snapshot(id);
      });
    },
    bindAllCli(data) {
      return tx(() => {
        const item = space(data?.id);
        const adapter = data?.adapter ?? 'auto';
        if (!['auto', ...ADAPTERS].includes(adapter)) throw new Fault(400, '请选择有效的 CLI 类型');
        const workdir = validWorkdir(data?.workdir || item.root || '');
        const preferNewCodex = data?.preferNewCodex === true || data?.preferNewCodex === '1';
        const assignments = assignmentsFor(item.id, adapter, workdir, data?.mode === 'overwrite' || data?.overwrite === true, data?.candidates ?? [], preferNewCodex);
        for (const entry of assignments) {
          write(`INSERT INTO mw_cli_binding(session,adapter,cli_session,workdir,updated) VALUES (?,?,?,?,?)
            ON CONFLICT(session) DO UPDATE SET adapter=excluded.adapter,cli_session=excluded.cli_session,
              workdir=excluded.workdir,updated=excluded.updated`,
          entry.session, entry.adapter, entry.cliSession, entry.workdir, Date.now());
        }
        return snapshot(item.id);
      });
    },
    persistAutoCliSession({ session, cliSession }) {
      if (!SESSION_ID_OK(cliSession)) throw new Fault(400, '无效的自动会话 ID');
      write("UPDATE mw_cli_binding SET cli_session=?, updated=? WHERE session=? AND cli_session='auto'",
        cliSession, Date.now(), session ?? null);
      return one(selectBinding + ' WHERE b.session=?', session ?? null) ?? null;
    },
    unbindCli(data) {
      return tx(() => {
        const { id } = space(data?.id);
        write('DELETE FROM mw_cli_binding WHERE session IN (SELECT id FROM mw_session WHERE space=? AND id=?)', id, data.session ?? null);
        write('DELETE FROM mw_bridge_receipt WHERE session IN (SELECT id FROM mw_session WHERE space=? AND id=?)', id, data.session ?? null);
        return snapshot(id);
      });
    },
    cliBinding(data) {
      return one(selectBinding + ' WHERE b.session=?', data?.session ?? null) ?? null;
    },
    cliBindings(spaceId) {
      if (spaceId !== undefined) {
        space(spaceId);
        return all(selectBinding + ' WHERE s.space=? ORDER BY b.rowid', spaceId);
      }
      return all(selectBinding + ' ORDER BY b.rowid');
    },
  };
}
