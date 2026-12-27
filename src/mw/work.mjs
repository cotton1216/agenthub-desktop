import { required } from '../store.mjs';
import { wpActionCheck } from '../task-state.mjs';

export function createWork(ctx) {
  const { one, write, tx, space, snapshot, deny, selectWp, requirementWp, sameAgent } = ctx;

  function move(data) {
    return tx(() => {
      const { id } = space(data?.id);
      const task = one(selectWp + ' WHERE w.id=? AND w.space=?', data.wp ?? null, id);
      const actor = one('SELECT * FROM mw_session WHERE id=? AND space=?', data.actor ?? null, id);
      if (!task || !actor) throw ctx.missing();
      if (task.revision !== data.revision) throw deny();
      const canManage = actor.kind === 'master' || actor.kind === 'dispatcher';
      let { state, owner, target, manager } = task;
      let eventTarget = null;
      let note = '';
      const recipient = () => {
        const session = one('SELECT id FROM mw_session WHERE id=? AND space=?', data.target ?? null, id);
        if (!session) throw ctx.missing();
        return session.id;
      };
      switch (data.action) {
        case 'assign':
          if (!wpActionCheck(task, 'assign', { actorId: actor.id, canManage }).ok) throw deny();
          owner = recipient();
          manager = actor.id;
          if (data.manager !== undefined && data.manager !== null && data.manager !== actor.id) {
            const delegate = one("SELECT id FROM mw_session WHERE id=? AND space=? AND kind IN ('dispatcher','master')", data.manager, id);
            if (!delegate) throw deny();
            manager = delegate.id;
          }
          state = 'active';
          eventTarget = owner;
          break;
        case 'offer':
          if (!wpActionCheck(task, 'offer', { actorId: actor.id }).ok) throw deny();
          target = recipient();
          if (target === owner) throw deny();
          note = required(data.note, '进展、接续点与下一步', 3000);
          state = 'handoff';
          eventTarget = target;
          break;
        case 'accept':
        case 'return':
          if (!wpActionCheck(task, data.action, { actorId: actor.id }).ok) throw deny();
          eventTarget = owner;
          if (data.action === 'accept') owner = target;
          else note = required(data.note, '退回原因', 2000);
          target = null;
          state = 'active';
          break;
        case 'submit':
          if (!wpActionCheck(task, 'submit', { actorId: actor.id }).ok) throw deny();
          note = required(data.note, '交付说明及证据', 3000);
          state = 'review';
          break;
        case 'approve':
        case 'rework':
          if (!wpActionCheck(task, data.action, { actorId: actor.id, canManage }).ok) throw deny();
          note = required(data.note, '验收结论', 2000);
          state = data.action === 'approve' ? 'done' : 'active';
          break;
        default:
          throw deny();
      }
      write('UPDATE mw_wp SET state=?,owner=?,target=?,manager=?,revision=revision+1 WHERE id=?', state, owner, target, manager, task.id);
      write('INSERT INTO mw_event(wp,action,actor,target,note,at) VALUES (?,?,?,?,?,?)', task.id, data.action, actor.id, eventTarget, note, Date.now());
      return snapshot(id);
    });
  }

  return {
    assignFromPlan(user, data) {
      if (!['dispatcher','master'].includes(user.kind) || !one(`SELECT id FROM mw_wp WHERE id=? AND space=? AND state='planned' AND wbs IN (${requirementWp})`,
        data.wp ?? null, user.space, user.space, user.id)) throw deny();
      move({ id: user.space, wp: data.wp, revision: data.revision, actor: user.id, action: 'assign', target: data.target, manager: data.manager });
      return true;
    },
    executeWp(user, data) {
      if (!['offer', 'accept', 'return', 'submit'].includes(data.action)) throw deny();
      move({ id: user.space, wp: data.wp, revision: data.revision, actor: user.id, action: data.action, target: data.target, note: data.note });
      return true;
    },
    move,
  };
}