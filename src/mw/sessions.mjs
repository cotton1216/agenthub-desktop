import { join } from 'node:path';
import { Fault, required } from '../store.mjs';

export function createSessions(ctx) {
  const {
    all, one, write, tx, space, sessionDetails, register, snapshot, deny,
    requirementWp, selectWp, digest, secret, missing,
  } = ctx;
  const INVITE_KINDS = ['dispatcher', 'master', 'worker'];
  const MANAGER_KINDS = ['dispatcher', 'master'];

  function saveInvite(spaceId, kind, agent, sessions = null) {
    const code = secret();
    const expires = Date.now() + 15 * 60_000;
    write('DELETE FROM mw_invite WHERE expires<=?', Date.now());
    write('INSERT INTO mw_invite(digest,space,kind,agent,expires,sessions) VALUES (?,?,?,?,?,?)',
      digest(code), spaceId, kind, required(agent, 'Agent', 60), expires, sessions ? JSON.stringify(sessions) : null);
    return { code, expires };
  }

  return {
    dispatcher(data) {
      return tx(() => {
        const { id } = space(data?.id);
        register(id, 'dispatcher', data.name, data.agent);
        return snapshot(id);
      });
    },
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
        if (!INVITE_KINDS.includes(data.kind)) throw deny();
        if (data.kind === 'dispatcher' && one("SELECT id FROM mw_session WHERE space=? AND kind='dispatcher'", id)) {
          throw new Fault(409, '当前项目集已有总调度会话');
        }
        return saveInvite(id, data.kind, data.agent);
      });
    },
    inviteDispatcher(data) {
      return tx(() => {
        const { id } = space(data?.id);
        if (one("SELECT id FROM mw_session WHERE space=? AND kind='dispatcher'", id)) {
          throw new Fault(409, '当前项目集已有总调度会话');
        }
        const name = required(data?.name, '总调度会话名称', 80);
        const agent = required(data?.agent, 'Agent', 60);
        if (one('SELECT id FROM mw_session WHERE space=? AND name=?', id, name)) {
          throw new Fault(409, '当前项目集已存在同名会话');
        }
        return saveInvite(id, 'dispatcher', agent, [{ kind: 'dispatcher', name }]);
      });
    },
    inviteAgent(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const agent = required(data?.agent, 'Agent', 60);
        const input = data?.sessions;
        if (!Array.isArray(input) || input.length < 2 || input.length > 12) {
          throw new Fault(400, 'Agent 接入包需要 1 个管理会话和至少 1 个工作会话');
        }
        const sessions = input.map(item => ({
          kind: item?.kind,
          name: required(item?.name, '会话名称', 80),
        }));
        if (sessions.some(item => !['master', 'worker'].includes(item.kind))) {
          throw new Fault(400, 'Agent 接入包只包含管理会话和工作会话');
        }
        if (sessions.filter(item => item.kind === 'master').length !== 1) {
          throw new Fault(400, '每个 Agent 接入包必须且只能包含 1 个管理会话');
        }
        if (!sessions.some(item => item.kind === 'worker')) {
          throw new Fault(400, '每个 Agent 接入包至少需要 1 个工作会话');
        }
        if (new Set(sessions.map(item => item.name)).size !== sessions.length) {
          throw new Fault(400, '同一接入包内会话名称不能重复');
        }
        for (const item of sessions) {
          if (one('SELECT id FROM mw_session WHERE space=? AND name=?', id, item.name)) {
            throw new Fault(409, '当前项目集已存在同名会话：' + item.name);
          }
        }
        return saveInvite(id, 'agent', agent, sessions);
      });
    },
    registerAgent(code, data = {}) {
      return tx(() => {
        const key = digest(code);
        const invite = one('SELECT * FROM mw_invite WHERE digest=? AND expires>?', key, Date.now());
        if (!invite) throw new Fault(401, '邀请无效、过期或已使用');
        let result;
        if (invite.sessions) {
          let presets;
          try { presets = JSON.parse(invite.sessions); } catch { presets = null; }
          if (!Array.isArray(presets) || !presets.length) throw new Fault(409, '邀请配置无效，请重新生成');
          const sessions = presets.map(preset => {
            const id = register(invite.space, preset.kind, preset.name, invite.agent);
            const token = secret();
            write('INSERT INTO mw_pair VALUES (?,?)', digest(token), id);
            return { id, kind: preset.kind, name: preset.name, token };
          });
          result = { agent: invite.agent, sessions };
        } else {
          const id = register(invite.space, invite.kind, required(data?.name, '会话名称', 120), invite.agent);
          const token = secret();
          write('INSERT INTO mw_pair VALUES (?,?)', digest(token), id);
          result = { id, token };
        }
        write('DELETE FROM mw_invite WHERE digest=?', key);
        return result;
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
      const canManage = MANAGER_KINDS.includes(user.kind);
      return {
        user,
        requirements: all("SELECT id,title,body,revision FROM mw_requirement WHERE space=? AND planner=? AND state='delegated'", user.space, user.id),
        availableWp: canManage
          ? all(`SELECT id,title,scope,criteria,revision FROM mw_wp WHERE space=? AND state='planned' AND wbs IN (${requirementWp})`, user.space, user.space, user.id)
          : [],
        project: { id: item.id, name: item.name, root: item.root, agentsPath: item.root ? join(item.root, 'AGENTS.md') : null },
        handoffTargets: all('SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? ORDER BY rowid', user.space, user.id),
        peers: all("SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? AND (?=1 OR kind IN ('master','dispatcher')) ORDER BY rowid",
          user.space, user.id, canManage ? 1 : 0),
        wp: all(`SELECT * FROM (${selectWp} WHERE w.space=?) WHERE owner=? OR target=? OR manager=?`,
          user.space, user.id, user.id, user.id),
      };
    },
  };
}
