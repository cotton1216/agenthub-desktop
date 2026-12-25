import { join } from 'node:path';
import { Fault, required } from '../store.mjs';

export function createSessions(ctx) {
  const {
    all, one, write, tx, space, sessionDetails, register, snapshot, deny,
    requirementWp, selectWp, digest, secret, missing,
  } = ctx;

  return {
    manager(data) {
      return tx(() => {
        const { id } = space(data?.id);
        register(id, 'master', data.name, data.agent);
        return snapshot(id);
      });
    },
    worker(data) {
      return tx(() => {
        const { id } = space(data?.id);
        register(id, 'worker', data.name, data.agent);
        return snapshot(id);
      });
    },
    editSession(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const row = one('SELECT * FROM mw_session WHERE space=? AND id=?', id, data.session ?? null);
        if (!row) throw missing();
        const [name, agent] = sessionDetails(id, row.kind, data.name, data.agent, row.id);
        write('UPDATE mw_session SET name=?,agent=? WHERE id=?', name, agent, row.id);
        return snapshot(id);
      });
    },
    invite(data) {
      return tx(() => {
        const { id } = space(data?.id);
        if (!['master', 'worker'].includes(data.kind)) throw deny();
        const code = secret();
        const expires = Date.now() + 15 * 60_000;
        write('DELETE FROM mw_invite WHERE expires<=?', Date.now());
        write('INSERT INTO mw_invite VALUES (?,?,?,?,?)', digest(code), id, data.kind, required(data.agent, 'Agent', 60), expires);
        return { code, expires };
      });
    },
    registerAgent(code, data) {
      return tx(() => {
        const key = digest(code);
        const invite = one('SELECT * FROM mw_invite WHERE digest=? AND expires>?', key, Date.now());
        if (!invite) throw new Fault(401, '邀请无效、过期或已使用');
        const id = register(invite.space, invite.kind, data.name, invite.agent);
        const token = secret();
        write('INSERT INTO mw_pair VALUES (?,?)', digest(token), id);
        write('DELETE FROM mw_invite WHERE digest=?', key);
        return { id, token };
      });
    },
    pairedSession(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) return undefined;
      return one('SELECT session FROM mw_pair WHERE digest=?', digest(token))?.session;
    },
    revokePair(data) {
      const { id } = space(data?.id);
      write('DELETE FROM mw_pair WHERE session IN (SELECT id FROM mw_session WHERE id=? AND space=?)', data.session ?? null, id);
      return snapshot(id);
    },
    identity(actor) {
      const user = one('SELECT * FROM mw_session WHERE id=?', actor);
      if (!user) throw new Fault(401, '会话凭据未绑定有效会话');
      const item = space(user.space);
      return {
        user,
        requirements: all("SELECT id,title,body,revision FROM mw_requirement WHERE space=? AND planner=? AND state='delegated'", user.space, user.id),
        availableWp: user.kind === 'master'
          ? all(`SELECT id,title,scope,criteria,revision FROM mw_wp WHERE space=? AND state='planned' AND wbs IN (${requirementWp})`, user.space, user.space, user.id)
          : [],
        project: { id: item.id, name: item.name, root: item.root, agentsPath: item.root ? join(item.root, 'AGENTS.md') : null },
        handoffTargets: all('SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? ORDER BY rowid', user.space, user.id),
        peers: all("SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? AND (kind='master' OR ?='master') ORDER BY rowid",
          user.space, user.id, user.kind),
        wp: all(`SELECT * FROM (${selectWp} WHERE w.space=?) WHERE owner=? OR target=? OR manager=?`,
          user.space, user.id, user.id, user.id),
      };
    },
  };
}