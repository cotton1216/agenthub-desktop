import { Fault, required } from '../store.mjs';

export function createMessages(ctx) {
  const { all, one, write, tx, space, deny, missing, selectWp, sameAgent } = ctx;

  function message(data) {
    return tx(() => {
      const { id } = space(data?.id);
      const a = data.sender ?? null;
      const b = data.recipient ?? null;
      const getSession = key => key === null ? null : one('SELECT * FROM mw_session WHERE id=? AND space=?', key, id);
      const sender = getSession(a);
      const recipient = getSession(b);
      if ((a !== null && !sender) || (b !== null && !recipient)) throw missing();
      if (a === b) throw deny();
      const wp = data.wp ?? null;
      const phase = data.phase ?? null;
      if (wp !== null) {
        const task = one(selectWp + ' WHERE w.id=? AND w.space=?', wp, id);
        if (!task) throw missing();
        if (!['进展', '阻塞', '里程碑'].includes(phase)) throw new Fault(400, '请选择有效的上报类型');
        if (sender?.kind !== 'worker' || !['master','dispatcher'].includes(recipient?.kind) ||
          task.owner !== a || task.state !== 'active' || task.revision !== data.revision ||
          (task.manager !== b && !sameAgent(sender, recipient))) throw deny();
      } else if (phase !== null) {
        throw deny();
      }
      write('INSERT INTO mw_message(space,sender,recipient,wp,phase,body,at) VALUES (?,?,?,?,?,?,?)',
        id, a, b, wp, phase, required(data.body, '消息内容', 3000), Date.now());
      return true;
    });
  }

  return {
    mailbox({ space: id, id: actor }, after) {
      if (!Number.isSafeInteger(after) || after < 0) throw new Fault(400, '无效的消息游标');
      return all(`SELECT m.*,p.thread AS thread_id,p.id AS post_id FROM mw_message m
        LEFT JOIN mw_thread_delivery d ON d.inbox=m.seq LEFT JOIN mw_thread_post p ON p.seq=d.post
        WHERE m.space=? AND m.recipient=? AND m.seq>? AND
          (d.inbox IS NULL OR EXISTS(SELECT 1 FROM mw_thread_member tm WHERE tm.thread=p.thread AND tm.session=m.recipient))
        ORDER BY m.seq LIMIT 50`, id, actor, after);
    },
    sessionMessage(identity, data) {
      const { user, peers } = identity;
      const recipient = data.to ?? null;
      if (recipient !== null && !peers.some(peer => peer.id === recipient)) throw missing();
      return message({
        id: user.space, sender: user.id, recipient, body: data.body,
        wp: data.wp, phase: data.phase, revision: data.revision,
      });
    },
    messages(data) {
      const { id } = space(data?.id);
      const a = data.a ?? null;
      const b = data.b ?? null;
      for (const key of [a, b]) {
        if (key !== null && !one('SELECT id FROM mw_session WHERE id=? AND space=?', key, id)) throw missing();
      }
      if (a === b) throw deny();
      const before = data.before ?? Number.MAX_SAFE_INTEGER;
      if (!Number.isSafeInteger(before) || before < 1) throw new Fault(400, '无效的消息游标');
      return all(`SELECT * FROM mw_message WHERE space=? AND seq<? AND
        ((sender IS ? AND recipient IS ?) OR (sender IS ? AND recipient IS ?)) AND
        NOT EXISTS (SELECT 1 FROM mw_thread_delivery d WHERE d.inbox=mw_message.seq) ORDER BY seq DESC LIMIT 50`, id, before, a, b, b, a);
    },
    inbox(data) {
      const { id } = space(data?.id);
      const recipient = data.recipient ?? null;
      if (recipient && !one("SELECT id FROM mw_session WHERE space=? AND id=? AND kind IN ('master','dispatcher')", id, recipient)) throw missing();
      return all('SELECT * FROM mw_message WHERE space=? AND phase IS NOT NULL AND (? IS NULL OR recipient=?) ORDER BY seq DESC LIMIT 30', id, recipient, recipient);
    },
    progress(data) {
      const { id } = space(data?.id);
      if (!one('SELECT id FROM mw_wp WHERE id=? AND space=?', data.wp ?? null, id)) throw missing();
      return all('SELECT * FROM mw_message WHERE space=? AND wp=? ORDER BY seq DESC LIMIT 50', id, data.wp);
    },
    message,
  };
}