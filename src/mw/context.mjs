import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { agentsState, listIndexFiles, projectRoot } from '../project-root.mjs';
import { Fault, required } from '../store.mjs';

export function createContext(db, { filename = '' } = {}) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const write = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const missing = () => new Fault(404, '对象不存在或不在当前项目集');
  const space = id => one('SELECT s.*,r.path AS root FROM mw_space s LEFT JOIN mw_root r ON s.id=r.space WHERE s.id=?', id ?? null)
    ?? (() => { throw missing(); })();

  const bindRoot = (id, path) => {
    const item = space(id);
    if (item.root) throw new Fault(409, '项目集已绑定根目录');
    const root = projectRoot(path);
    if (one('SELECT space FROM mw_root WHERE path=?', root)) throw new Fault(409, '该根目录已绑定其他项目集');
    write('INSERT INTO mw_root VALUES (?,?)', id, root);
  };

  const addWbs = (id, parent, title) => {
    if (parent && !one('SELECT id FROM mw_wbs WHERE id=? AND space=?', parent, id)) throw missing();
    const key = randomUUID();
    write('INSERT INTO mw_wbs VALUES (?,?,?,?)', key, id, parent || null, required(title, 'WBS 名称'));
    return key;
  };

  const addWp = (id, wbs, entry) => {
    if (!one('SELECT id FROM mw_wbs WHERE id=? AND space=?', wbs ?? null, id)) throw missing();
    write('INSERT INTO mw_wp(id,space,wbs,title,scope,criteria) VALUES (?,?,?,?,?,?)', randomUUID(), id, wbs,
      required(entry?.title, 'WP 标题'), required(entry?.scope, '工作范围', 3000), required(entry?.criteria, '验收标准', 3000));
  };

  // 新派发写入 manager 列；旧任务仍回退到首次 assign 事件的 actor。
  const selectWp = `SELECT w.id,w.space,w.wbs,w.title,w.scope,w.criteria,w.state,w.owner,w.target,w.revision,
    COALESCE(w.manager,(SELECT actor FROM mw_event WHERE wp=w.id AND action='assign' ORDER BY seq LIMIT 1)) AS manager
    FROM mw_wp w`;
  const agentKey = agent => agent.trim().normalize('NFKC').toLowerCase();
  const sameAgent = (a, b) => agentKey(a.agent) === agentKey(b.agent);

  function sessionDetails(id, kind, name, agent, except = null) {
    const role = { dispatcher: '总调度', master: '管理会话', worker: '工作会话' }[kind] ?? '会话';
    name = required(name, role + '名称');
    agent = required(agent, 'Agent', 60);
    if (one('SELECT id FROM mw_session WHERE space=? AND name=? AND id IS NOT ?', id, name, except)) {
      throw new Fault(409, '当前项目集已存在同名会话');
    }
    if (kind === 'dispatcher' && one("SELECT id FROM mw_session WHERE space=? AND kind='dispatcher' AND id IS NOT ?", id, except)) {
      throw new Fault(409, '当前项目集已有总调度会话');
    }
    const existing = all('SELECT DISTINCT agent FROM mw_session WHERE space=? ORDER BY rowid', id)
      .find(item => sameAgent(item, { agent }));
    return [name, existing?.agent ?? agent];
  }

  function register(id, kind, name, agent) {
    const session = randomUUID();
    write('INSERT INTO mw_session VALUES (?,?,?,?,?)', session, id, kind, ...sessionDetails(id, kind, name, agent));
    return session;
  }

  function snapshot(id) {
    const item = space(id);
    const directories = all('SELECT path FROM mw_directory WHERE space=? ORDER BY rowid', id)
      .map(row => row.path).filter(path => path !== item.root);
    const agentFiles = {};
    if (item.root) agentFiles[item.root] = agentsState(item.root);
    for (const path of directories) agentFiles[path] = agentsState(path);
    const index = item.root ? listIndexFiles(item.root) : { directory: false, files: [] };
    return {
      ...item,
      directories,
      agentFiles,
      indexFiles: index.files,
      indexDirectory: index.directory,
      sessions: all("SELECT * FROM mw_session WHERE space=? ORDER BY kind,rowid", id),
      cliBindings: all('SELECT b.session,b.adapter,b.cli_session AS cliSession,b.workdir,b.updated FROM mw_cli_binding b JOIN mw_session s ON s.id=b.session WHERE s.space=? ORDER BY b.rowid', id),
      requirements: all('SELECT id,title,body,planner,state,revision,created FROM mw_requirement WHERE space=? ORDER BY created DESC,rowid DESC', id),
      paired: all('SELECT p.session FROM mw_pair p JOIN mw_session s ON s.id=p.session WHERE s.space=?', id).map(row => row.session),
      wbs: all('SELECT * FROM mw_wbs WHERE space=? ORDER BY rowid', id),
      wp: all(selectWp + ' WHERE w.space=? ORDER BY w.rowid', id),
      events: all('SELECT e.* FROM mw_event e JOIN mw_wp w ON w.id=e.wp WHERE w.space=? ORDER BY e.seq DESC', id),
    };
  }

  const deny = () => new Fault(409, '当前角色或状态不允许此操作，请刷新核对');
  const requirementWp = `WITH RECURSIVE allowed(wbs) AS (
    SELECT rw.wbs FROM mw_requirement_wbs rw JOIN mw_requirement r ON r.id=rw.requirement
    WHERE r.space=? AND r.planner=? AND r.state='planned'
    UNION
    SELECT child.id FROM mw_wbs child JOIN allowed parent ON child.parent=parent.wbs
  ) SELECT wbs FROM allowed`;
  const digest = secret => createHash('sha256').update(secret).digest('hex');
  const secret = () => randomBytes(32).toString('base64url');
  const requirement = (id, ref) => one('SELECT * FROM mw_requirement WHERE space=? AND id=?', id, ref ?? null)
    ?? (() => { throw missing(); })();
  const threadAt = (id, key) => one('SELECT * FROM mw_thread WHERE space=? AND id=?', id, key ?? null)
    ?? (() => { throw missing(); })();
  const threadMember = (thread, session) => one('SELECT session FROM mw_thread_member WHERE thread=? AND session=?', thread, session);
  const threadActor = (thread, user) => {
    if (user && (thread.space !== user.space || !threadMember(thread.id, user.id))) throw missing();
  };

  function pickedSessions(values) {
    if (!Array.isArray(values) || values.length > 50 || values.some(id => typeof id !== 'string' || id.length > 60)) {
      throw new Fault(400, '请选择最多 50 个有效会话');
    }
    return [...new Set(values)].sort();
  }

  function threadList(id, user) {
    return all(`SELECT t.*, (SELECT MAX(seq) FROM mw_thread_post p WHERE p.thread=t.id) AS last_post
      FROM mw_thread t WHERE t.space=? AND (? IS NULL OR EXISTS (
        SELECT 1 FROM mw_thread_member m WHERE m.thread=t.id AND m.session=?
      )) ORDER BY last_post DESC,t.created DESC`, id, user?.id ?? null, user?.id ?? null);
  }

  return {
    db,
    dbFile: filename,
    one,
    all,
    write,
    tx,
    missing,
    space,
    bindRoot,
    addWbs,
    addWp,
    selectWp,
    sameAgent,
    sessionDetails,
    register,
    snapshot,
    deny,
    requirementWp,
    digest,
    secret,
    requirement,
    threadAt,
    threadMember,
    threadActor,
    pickedSessions,
    threadList,
  };
}