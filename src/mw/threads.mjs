import { randomUUID } from 'node:crypto';
import { Fault, required } from '../store.mjs';

export function createThreads(ctx) {
  const {
    all, one, write, tx, space, deny, missing,
    requirement, threadAt, threadActor, pickedSessions, threadList, selectWp,
  } = ctx;

  const managementIds = spaceId => all(
    "SELECT id FROM mw_session WHERE space=? AND kind IN ('dispatcher','master') ORDER BY rowid", spaceId,
  ).map(row => row.id);

  // 线程默认成员：项目集讨论纳入总调度与各管理会话；需求/WP 线程再纳入对应负责人与执行会话。
  function defaultMemberIds(thread) {
    const ids = new Set(managementIds(thread.space));
    if (thread.kind === 'requirement') {
      const row = one('SELECT planner FROM mw_requirement WHERE space=? AND id=?', thread.space, thread.context);
      if (row?.planner) ids.add(row.planner);
    } else if (thread.kind === 'wp') {
      const row = one(selectWp + ' WHERE w.id=? AND w.space=?', thread.context, thread.space);
      for (const key of ['manager', 'owner', 'target']) if (row?.[key]) ids.add(row[key]);
    }
    return [...ids].filter(id => one('SELECT id FROM mw_session WHERE space=? AND id=?', thread.space, id));
  }

  // 旧线程（未手动管理成员，revision=0）打开时自动补齐默认成员；手动保存过成员后不再自动改动。
  function ensureDefaultMembers(thread) {
    if (thread.revision !== 0) return;
    const existing = new Set(all('SELECT session FROM mw_thread_member WHERE thread=?', thread.id).map(row => row.session));
    for (const session of defaultMemberIds(thread)) {
      if (!existing.has(session)) write('INSERT OR IGNORE INTO mw_thread_member VALUES (?,?)', thread.id, session);
    }
  }

  // 未 @ 时的默认收件人：只取当前线程成员中与上下文相关的负责会话。
  function defaultRecipientIds(thread) {
    const members = new Set(all('SELECT session FROM mw_thread_member WHERE thread=?', thread.id).map(row => row.session));
    const management = all(
      "SELECT id,kind FROM mw_session WHERE space=? AND kind IN ('dispatcher','master') ORDER BY rowid", thread.space,
    );
    const dispatcher = management.find(row => row.kind === 'dispatcher')?.id;
    const masters = management.filter(row => row.kind === 'master').map(row => row.id);
    let candidates;
    if (thread.kind === 'requirement') {
      const planner = one('SELECT planner FROM mw_requirement WHERE space=? AND id=?', thread.space, thread.context)?.planner;
      candidates = [dispatcher, planner].filter(Boolean);
      if (!candidates.length) candidates = masters;
    } else if (thread.kind === 'wp') {
      const wp = one(selectWp + ' WHERE w.id=? AND w.space=?', thread.context, thread.space);
      candidates = [dispatcher, wp?.manager, wp?.owner, wp?.target].filter(Boolean);
      if (!candidates.length) candidates = masters;
    } else {
      candidates = dispatcher ? [dispatcher] : masters;
    }
    return [...new Set(candidates)].filter(id => members.has(id));
  }

  return {
    threads(id, user) {
      space(id);
      tx(() => {
        for (const thread of all('SELECT * FROM mw_thread WHERE space=? AND revision=0', id)) ensureDefaultMembers(thread);
      });
      return threadList(id, user);
    },
    openThread(data) {
      return tx(() => {
        const { id, name } = space(data?.id);
        const kind = data.kind;
        const context = kind === 'project' ? '' : data.context;
        let title;
        if (kind === 'project') title = name + ' · 项目集讨论';
        else if (kind === 'requirement') title = requirement(id, context).title;
        else if (kind === 'wp') title = (one('SELECT title FROM mw_wp WHERE space=? AND id=?', id, context ?? null) ?? (() => { throw missing(); })()).title;
        else throw new Fault(400, '会话上下文无效');
        write('INSERT OR IGNORE INTO mw_thread(id,space,kind,context,title,created) VALUES (?,?,?,?,?,?)',
          randomUUID(), id, kind, context, title, Date.now());
        const thread = one('SELECT * FROM mw_thread WHERE space=? AND kind=? AND context=?', id, kind, context);
        ensureDefaultMembers(thread);
        return thread;
      });
    },
    threadMembers(data) {
      return tx(() => {
        const { id } = space(data?.id);
        const thread = threadAt(id, data.thread);
        if (thread.revision !== data.revision) throw deny();
        const ids = pickedSessions(data.members);
        for (const actor of ids) {
          if (!one('SELECT id FROM mw_session WHERE space=? AND id=?', id, actor)) throw missing();
        }
        write('DELETE FROM mw_thread_member WHERE thread=?', thread.id);
        for (const actor of ids) write('INSERT INTO mw_thread_member VALUES (?,?)', thread.id, actor);
        write('UPDATE mw_thread SET revision=revision+1 WHERE id=?', thread.id);
        return true;
      });
    },
    threadRead(data, user) {
      return tx(() => {
        const { id } = space(data?.id);
        const thread = threadAt(id, data.thread);
        ensureDefaultMembers(thread);
        threadActor(thread, user);
        const before = data.before ?? Number.MAX_SAFE_INTEGER;
        if (!Number.isSafeInteger(before) || before < 1) throw new Fault(400, '无效的会话游标');
        const posts = all('SELECT seq,id,sender,sender_label,body,at FROM mw_thread_post WHERE thread=? AND seq<? ORDER BY seq DESC LIMIT 50', thread.id, before);
        const members = all(`SELECT s.id,s.name,s.agent,s.kind,(p.session IS NOT NULL) AS paired
          FROM mw_thread_member m JOIN mw_session s ON s.id=m.session LEFT JOIN mw_pair p ON p.session=s.id
          WHERE m.thread=? ORDER BY s.agent,s.name`, thread.id);
        const memberById = new Map(members.map(member => [member.id, member]));
        const defaultRecipients = defaultRecipientIds(thread).map(target => memberById.get(target)).filter(Boolean);
        return {
          thread,
          members,
          defaultRecipients,
          posts: posts.map(post => ({
          ...post,
          mentions: all(`SELECT target,display_name,delivered FROM mw_thread_delivery
            WHERE post=? AND (? IS NULL OR target=? OR ?=?) ORDER BY inbox`,
          post.seq, user?.id ?? null, user?.id ?? null, post.sender, user?.id ?? null),
          })),
        };
      });
    },
    threadSend(data, user) {
      return tx(() => {
        const { id } = space(data?.id);
        const thread = threadAt(id, data.thread);
        ensureDefaultMembers(thread);
        threadActor(thread, user);
        const sender = user?.id ?? null;
        const body = required(data.body, '消息正文', 3000);
        const request = required(data.request, '消息 ID', 80);
        const mentioned = pickedSessions(data.mentions ?? []);
        const useDefaults = !mentioned.length && !sender;
        const targets = useDefaults ? defaultRecipientIds(thread) : mentioned;
        if (useDefaults && !targets.length) throw new Fault(400, '当前线程没有默认通知对象，请先添加参与会话或用 @ 指定收件人');
        const previous = one('SELECT * FROM mw_thread_post WHERE id=?', request);
        if (previous) {
          if (previous.thread !== thread.id || previous.sender !== sender || previous.body !== body || previous.targets !== JSON.stringify(targets)) {
            throw new Fault(409, '消息 ID 已用于其他内容');
          }
          return { id: request, seq: previous.seq };
        }
        const recipients = targets.map(target => {
          const session = one('SELECT id,agent,name FROM mw_session WHERE space=? AND id=?', id, target);
          if (!session || session.id === sender || !ctx.threadMember(thread.id, session.id)) throw new Fault(403, '提及对象不是可投递的线程成员');
          return session;
        });
        const at = Date.now();
        const label = user ? user.agent + ' / ' + user.name : '我（本机操作者）';
        const seq = Number(write('INSERT INTO mw_thread_post(id,thread,sender,sender_label,body,targets,at) VALUES (?,?,?,?,?,?,?)',
          request, thread.id, sender, label, body, JSON.stringify(targets), at).lastInsertRowid);
        for (const session of recipients) {
          const inbox = write('INSERT INTO mw_message(space,sender,recipient,body,at) VALUES (?,?,?,?,?)', id, sender, session.id, body, at).lastInsertRowid;
          write('INSERT INTO mw_thread_delivery(inbox,post,target,display_name) VALUES (?,?,?,?)', inbox, seq, session.id, session.agent + ' / ' + session.name);
        }
        return { id: request, seq };
      });
    },
    acknowledgeThread(user, inbox) {
      if (!Number.isSafeInteger(inbox) || inbox < 1) throw new Fault(400, '无效的投递记录');
      const entry = one(`SELECT d.inbox FROM mw_thread_delivery d JOIN mw_thread_post p ON p.seq=d.post
        JOIN mw_thread t ON t.id=p.thread JOIN mw_thread_member m ON m.thread=t.id AND m.session=d.target
        WHERE d.inbox=? AND d.target=? AND t.space=?`, inbox, user.id, user.space);
      if (!entry) throw missing();
      write('UPDATE mw_thread_delivery SET delivered=COALESCE(delivered,?) WHERE inbox=?', Date.now(), inbox);
      return true;
    },
  };
}