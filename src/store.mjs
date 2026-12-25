import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export class Fault extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function required(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Fault(400, label + '无效');
  return value.trim();
}

export function openStore(filename, { now = Date.now, leaseMs = 60_000 } = {}) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS task(
      id TEXT PRIMARY KEY, title TEXT NOT NULL, assignee TEXT NOT NULL,
      participants TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
      attempt TEXT, expires INTEGER, evidence TEXT
    );
    CREATE TABLE IF NOT EXISTS message(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
      task TEXT NOT NULL REFERENCES task(id), sender TEXT NOT NULL,
      recipient TEXT NOT NULL, body TEXT NOT NULL, ack INTEGER,
      UNIQUE(task,sender,id)
    );
  `);
  const query = (sql, ...args) => db.prepare(sql).get(...args);
  const write = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = action => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  // Do not replay expired attempts: the service cannot prove the old worker stopped.
  const expire = () => write("UPDATE task SET state='needs_check' WHERE state='running' AND expires<=?", now());
  const taskFor = (id, actor) => {
    expire();
    const task = query('SELECT * FROM task WHERE id=?', id);
    if (!task || (actor && !JSON.parse(task.participants).includes(actor))) throw new Fault(404, '任务不存在');
    return task;
  };
  const view = task => ({ ...task, participants: JSON.parse(task.participants) });
  const live = (task, actor, attempt) => {
    if (task.assignee !== actor || task.state !== 'running' || task.attempt !== attempt)
      throw new Fault(409, '执行租约失效或执行者不匹配');
  };
  return {
    close: () => db.close(),
    create({ title, assignee, participants }) {
      const id = randomUUID();
      write('INSERT INTO task(id,title,assignee,participants) VALUES (?,?,?,?)', id, title, assignee,
        JSON.stringify([...new Set([assignee, ...participants])]));
      return view(taskFor(id));
    },
    get(id, actor) { return view(taskFor(id, actor)); },
    claim(actor) {
      expire();
      return tx(() => {
        const task = query("SELECT * FROM task WHERE assignee=? AND state='queued' ORDER BY rowid LIMIT 1", actor);
        if (!task) return null;
        write("UPDATE task SET state='running', attempt=?, expires=? WHERE id=?", randomUUID(), now() + leaseMs, task.id);
        return view(query('SELECT * FROM task WHERE id=?', task.id));
      });
    },
    heartbeat(id, actor, attempt) {
      const task = taskFor(id, actor);
      live(task, actor, attempt);
      write('UPDATE task SET expires=? WHERE id=?', now() + leaseMs, id);
      return view(taskFor(id, actor));
    },
    submit(id, actor, attempt, evidence) {
      const task = taskFor(id, actor);
      live(task, actor, attempt);
      write("UPDATE task SET state='review', evidence=?, expires=NULL WHERE id=?", required(evidence, '交付说明', 4000), id);
      return view(taskFor(id, actor));
    },
    send(id, sender, {id: messageId, to, body}) {
      const task = taskFor(id, sender);
      if (!JSON.parse(task.participants).includes(to)) throw new Fault(400, '收件者不在任务内');
      required(messageId, '消息编号');
      const text = required(body, '消息', 4000);
      return tx(() => {
        const prior = query('SELECT * FROM message WHERE id=?', messageId);
        if (prior) {
          if (prior.task !== id || prior.sender !== sender || prior.recipient !== to || prior.body !== text)
            throw new Fault(409, '消息编号冲突');
          return prior;
        }
        write('INSERT INTO message(id,task,sender,recipient,body) VALUES (?,?,?,?,?)', messageId, id, sender, to, text);
        return query('SELECT * FROM message WHERE id=?', messageId);
      });
    },
    inbox(actor) {
      return db.prepare('SELECT * FROM message WHERE recipient=? AND ack IS NULL ORDER BY seq LIMIT 100').all(actor);
    },
    ack(actor, id) {
      const message = query('SELECT * FROM message WHERE id=? AND recipient=?', id, actor);
      if (!message) throw new Fault(404, '消息不存在');
      write('UPDATE message SET ack=COALESCE(ack,?) WHERE id=?', now(), id);
      return query('SELECT * FROM message WHERE id=?', id);
    }
  };
}
