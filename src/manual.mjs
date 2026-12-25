import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Fault, required } from './store.mjs';

const next = new Map([
  ['auto-start', ['ready','doubao_running','operator']],
  ['auto-result', ['doubao_running','review_ready','doubao-cli']],
  ['auto-failed', ['doubao_running','doubao_check','system']],
  ['auto-reset', ['doubao_check','ready','operator']],
  ['forward-doubao', ['ready','await_doubao','operator']],
  ['doubao-result', ['await_doubao','review_ready','doubao']],
  ['forward-workbuddy', ['review_ready','await_workbuddy','operator']],
  ['pass', ['await_workbuddy','done','workbuddy']],
  ['return', ['await_workbuddy','ready','workbuddy']]
]);

export function openManual(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS manual_task(
      id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL,
      criteria TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS manual_workspace(
      task TEXT PRIMARY KEY REFERENCES manual_task(id),
      path TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS manual_event(
      id INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES manual_task(id),
      action TEXT NOT NULL, source TEXT NOT NULL, summary TEXT, evidence TEXT,
      created INTEGER NOT NULL
    );
  `);
  const get = id => {
    const item = db.prepare('SELECT * FROM manual_task WHERE id=?').get(id);
    if (!item) throw new Fault(404,'任务不存在');
    return { ...item, workspace:db.prepare('SELECT path FROM manual_workspace WHERE task=?').get(id)?.path || null,
      history:db.prepare('SELECT * FROM manual_event WHERE task=? ORDER BY id').all(id) };
  };
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const setWorkspace = (id, path) => {
    if (path === null) db.prepare('DELETE FROM manual_workspace WHERE task=?').run(id);
    else db.prepare('INSERT INTO manual_workspace VALUES (?,?) ON CONFLICT(task) DO UPDATE SET path=excluded.path').run(id,path);
  };
  return {
    list: () => db.prepare('SELECT * FROM manual_task ORDER BY rowid DESC LIMIT 100').all(),
    get,
    close: () => db.close(),
    create(data) {
      const id = randomUUID();
      return transaction(()=>{
        db.prepare("INSERT INTO manual_task VALUES (?,?,?,?,'ready',0)").run(
          id, required(data?.title,'标题',120), required(data?.scope,'任务范围',1800), required(data?.criteria,'验收标准',1800));
        setWorkspace(id,data.workspace ?? null);
        return get(id);
      });
    },
    changeWorkspace({id, revision, workspace}) {
      return transaction(()=>{
        const updated = db.prepare("UPDATE manual_task SET revision=revision+1 WHERE id=? AND state='ready' AND revision=?").run(id,revision);
        if (!updated.changes) throw new Fault(409,'仅可在待转发阶段修改项目空间，请刷新后重试');
        setWorkspace(id,workspace ?? null);
        return get(id);
      });
    },
    transition({id, revision, action, summary, evidence}) {
      const rule = next.get(action);
      if (!rule) throw new Fault(400,'无效操作');
      const [previous, state, source] = rule;
      const comment = source === 'operator' ? null : required(summary,'结论',1800);
      const proof = source === 'operator' ? null : required(evidence, '证据', action === 'auto-result' ? 16_000 : 1800);
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = db.prepare('UPDATE manual_task SET state=?, revision=revision+1 WHERE id=? AND state=? AND revision=?')
          .run(state, id, previous, revision);
        if (!result.changes) throw new Fault(409,'任务已变化，请刷新后重试');
        db.prepare('INSERT INTO manual_event(task,action,source,summary,evidence,created) VALUES (?,?,?,?,?,?)')
          .run(id,action,source,comment,proof,Date.now());
        const item = get(id);
        db.exec('COMMIT');
        return item;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    recover() {
      for (const task of db.prepare("SELECT id,revision FROM manual_task WHERE state='doubao_running'").all())
        this.transition({...task,action:'auto-failed',summary:'上次桌面进程未完成回填',evidence:'先核对豆包侧会话；中台不会自动重派。'});
    },
    card(id, manual = true) {
      const t = get(id);
      const review = ['review_ready','await_workbuddy'].includes(t.state);
      if (!review && !['ready','await_doubao'].includes(t.state)) throw new Fault(409,'当前阶段无需转发');
      const output = t.history.findLast(e => ['doubao-result','auto-result'].includes(e.action));
      const feedback = t.history.findLast(e => e.action === 'return');
      return [
        '# AgentHub 任务卡｜' + (review ? 'WorkBuddy 独立验收' : '豆包工作执行'),
        '任务编号：'+t.id, '标题：'+t.title, '', '任务范围：'+t.scope, '验收标准：'+t.criteria,
        ...(review ? ['', '待核对的执行结果（非验收结论）：' + output.summary, '证据：' + output.evidence,
          '', '请逐项核对验收标准；证据不足则退回，不推断通过。回传：通过/退回、结论、可核对的证据。'] :
          [...(feedback ? ['', '上轮退回原因：'+feedback.summary, '对应证据：'+feedback.evidence] : []),
          '', '请在任务范围内执行，回传：结论、可核对的证据、未完成事项（如有）。']),
        '', manual ? '这是人工转发的任务卡；未经另行批准，不执行外部写入或变更共享分支。' : '这是自动派发的纯文本演练任务。'
      ].join('\n');
    }
  };
}
