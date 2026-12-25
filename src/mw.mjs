import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { projectRoot } from './project-root.mjs';
import { Fault, required } from './store.mjs';

export function openMw(filename) {
  const db=new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS mw_space(id TEXT PRIMARY KEY,name TEXT NOT NULL,goal TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_root(space TEXT PRIMARY KEY REFERENCES mw_space(id),path TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS mw_session(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),kind TEXT NOT NULL CHECK(kind IN ('master','worker')),
      name TEXT NOT NULL,agent TEXT NOT NULL,UNIQUE(space,name)
    );
    DROP INDEX IF EXISTS mw_one_master;
    CREATE TABLE IF NOT EXISTS mw_directory(space TEXT NOT NULL REFERENCES mw_space(id),path TEXT NOT NULL,PRIMARY KEY(space,path));
    CREATE TABLE IF NOT EXISTS mw_wbs(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),parent TEXT REFERENCES mw_wbs(id),title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_wp(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),wbs TEXT NOT NULL REFERENCES mw_wbs(id),
      title TEXT NOT NULL,scope TEXT NOT NULL,criteria TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'planned',
      owner TEXT REFERENCES mw_session(id),target TEXT REFERENCES mw_session(id),revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mw_invite(
      digest TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),kind TEXT NOT NULL,agent TEXT NOT NULL,expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_pair(
      digest TEXT PRIMARY KEY,session TEXT NOT NULL UNIQUE REFERENCES mw_session(id)
    );
    CREATE TABLE IF NOT EXISTS mw_requirement(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),title TEXT NOT NULL,body TEXT NOT NULL,
      planner TEXT REFERENCES mw_session(id),plan TEXT, state TEXT NOT NULL DEFAULT 'published',
      revision INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_requirement_wbs(
      requirement TEXT NOT NULL REFERENCES mw_requirement(id), wbs TEXT NOT NULL REFERENCES mw_wbs(id),PRIMARY KEY(requirement,wbs)
    );
    CREATE TABLE IF NOT EXISTS mw_message(
      seq INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),
      sender TEXT REFERENCES mw_session(id),recipient TEXT REFERENCES mw_session(id),
      wp TEXT REFERENCES mw_wp(id),phase TEXT,body TEXT NOT NULL,at INTEGER NOT NULL,
      CHECK(sender IS NOT NULL OR recipient IS NOT NULL),
      CHECK((wp IS NULL AND phase IS NULL) OR (wp IS NOT NULL AND phase IN ('进展','阻塞','里程碑')))
    );
    CREATE INDEX IF NOT EXISTS mw_message_space_seq ON mw_message(space,seq);
    CREATE INDEX IF NOT EXISTS mw_message_wp_seq ON mw_message(wp,seq);
    CREATE TABLE IF NOT EXISTS mw_thread(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),
      kind TEXT NOT NULL CHECK(kind IN ('project','requirement','wp')), context TEXT NOT NULL,title TEXT NOT NULL,
      created INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,UNIQUE(space,kind,context)
    );
    CREATE TABLE IF NOT EXISTS mw_thread_member(
      thread TEXT NOT NULL REFERENCES mw_thread(id),session TEXT NOT NULL REFERENCES mw_session(id),
      PRIMARY KEY(thread,session)
    );
    CREATE TABLE IF NOT EXISTS mw_thread_post(
      seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,thread TEXT NOT NULL REFERENCES mw_thread(id),
      sender TEXT REFERENCES mw_session(id),sender_label TEXT NOT NULL,body TEXT NOT NULL,targets TEXT NOT NULL,at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mw_thread_posts ON mw_thread_post(thread,seq);
    CREATE TABLE IF NOT EXISTS mw_thread_delivery(
      inbox INTEGER PRIMARY KEY REFERENCES mw_message(seq),post INTEGER NOT NULL REFERENCES mw_thread_post(seq),
      target TEXT NOT NULL REFERENCES mw_session(id),display_name TEXT NOT NULL,delivered INTEGER,UNIQUE(post,target)
    );
    CREATE TABLE IF NOT EXISTS mw_event(
      seq INTEGER PRIMARY KEY,wp TEXT NOT NULL REFERENCES mw_wp(id),action TEXT NOT NULL,actor TEXT NOT NULL REFERENCES mw_session(id),
      target TEXT REFERENCES mw_session(id),note TEXT NOT NULL,at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mw_event_wp_action ON mw_event(wp,action,seq);
  `);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const write=(sql,...args)=>db.prepare(sql).run(...args);
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
  const missing=()=>new Fault(404,'对象不存在或不在当前项目集');
  const space=id=>one('SELECT s.*,r.path AS root FROM mw_space s LEFT JOIN mw_root r ON s.id=r.space WHERE s.id=?',id ?? null) ?? (()=>{throw missing();})();
  const bindRoot=(id,path)=>{
    const item=space(id);
    if(item.root)throw new Fault(409,'项目集已绑定根目录');
    const root=projectRoot(path);
    if(one('SELECT space FROM mw_root WHERE path=?',root))throw new Fault(409,'该根目录已绑定其他项目集');
    write('INSERT INTO mw_root VALUES (?,?)',id,root);
  };
  const addWbs=(id,parent,title)=>{
    if (parent && !one('SELECT id FROM mw_wbs WHERE id=? AND space=?',parent,id)) throw missing();
    const key=randomUUID();
    write('INSERT INTO mw_wbs VALUES (?,?,?,?)',key,id,parent||null,required(title,'WBS 名称'));
    return key;
  };
  const addWp=(id,wbs,entry)=>{
    if (!one('SELECT id FROM mw_wbs WHERE id=? AND space=?',wbs ?? null,id)) throw missing();
    write('INSERT INTO mw_wp(id,space,wbs,title,scope,criteria) VALUES (?,?,?,?,?,?)',randomUUID(),id,wbs,
      required(entry?.title,'WP 标题'),required(entry?.scope,'工作范围',3000),required(entry?.criteria,'验收标准',3000));
  };
  // 派发事件就是 WP 的管理归属；既有任务无需重写数据。
  const selectWp=`SELECT w.*,(SELECT actor FROM mw_event WHERE wp=w.id AND action='assign' ORDER BY seq LIMIT 1) AS manager FROM mw_wp w`;
  const agentKey=agent=>agent.trim().normalize('NFKC').toLowerCase();
  const sameAgent=(a,b)=>agentKey(a.agent)===agentKey(b.agent);
  function sessionDetails(id,kind,name,agent,except=null) {
    name=required(name,kind==='master'?'管理会话名称':'工作会话名称');
    agent=required(agent,'Agent',60);
    if(one('SELECT id FROM mw_session WHERE space=? AND name=? AND id IS NOT ?',id,name,except))throw new Fault(409,'当前项目集已存在同名会话');
    const existing=all('SELECT DISTINCT agent FROM mw_session WHERE space=? ORDER BY rowid',id)
      .find(item=>sameAgent(item,{agent}));
    return [name,existing?.agent??agent];
  }
  function register(id,kind,name,agent) {
    const session=randomUUID();
    write('INSERT INTO mw_session VALUES (?,?,?,?,?)',session,id,kind,...sessionDetails(id,kind,name,agent));
    return session;
  }
  function snapshot(id) {
    return {...space(id),directories:all('SELECT path FROM mw_directory WHERE space=? ORDER BY rowid',id).map(r=>r.path),
      sessions:all("SELECT * FROM mw_session WHERE space=? ORDER BY kind,rowid",id),
      requirements:all('SELECT id,title,body,planner,state,revision,created FROM mw_requirement WHERE space=? ORDER BY created DESC,rowid DESC',id),
      paired:all('SELECT p.session FROM mw_pair p JOIN mw_session s ON s.id=p.session WHERE s.space=?',id).map(r=>r.session),
      wbs:all('SELECT * FROM mw_wbs WHERE space=? ORDER BY rowid',id),
      wp:all(selectWp+' WHERE w.space=? ORDER BY w.rowid',id),
      events:all('SELECT e.* FROM mw_event e JOIN mw_wp w ON w.id=e.wp WHERE w.space=? ORDER BY e.seq DESC',id)};
  }
  const deny=()=>new Fault(409,'当前角色或状态不允许此操作，请刷新核对');
  const requirementWp=`WITH RECURSIVE allowed(wbs) AS (
    SELECT rw.wbs FROM mw_requirement_wbs rw JOIN mw_requirement r ON r.id=rw.requirement
    WHERE r.space=? AND r.planner=? AND r.state='planned'
    UNION
    SELECT child.id FROM mw_wbs child JOIN allowed parent ON child.parent=parent.wbs
  ) SELECT wbs FROM allowed`;
  const digest=secret=>createHash('sha256').update(secret).digest('hex');
  const secret=()=>randomBytes(32).toString('base64url');
  const requirement=(id,ref)=>one('SELECT * FROM mw_requirement WHERE space=? AND id=?',id,ref??null)??(()=>{throw missing();})();
  const threadAt=(id,key)=>one('SELECT * FROM mw_thread WHERE space=? AND id=?',id,key??null)??(()=>{throw missing();})();
  const threadMember=(thread,session)=>one('SELECT session FROM mw_thread_member WHERE thread=? AND session=?',thread,session);
  const threadActor=(thread,user)=>{
    if(user && (thread.space!==user.space || !threadMember(thread.id,user.id)))throw missing();
  };
  function pickedSessions(values){
    if(!Array.isArray(values)||values.length>50||values.some(id=>typeof id!=='string'||id.length>60))
      throw new Fault(400,'请选择最多 50 个有效会话');
    return [...new Set(values)].sort();
  }
  function threadList(id,user){
    return all(`SELECT t.*, (SELECT MAX(seq) FROM mw_thread_post p WHERE p.thread=t.id) AS last_post
      FROM mw_thread t WHERE t.space=? AND (? IS NULL OR EXISTS (
        SELECT 1 FROM mw_thread_member m WHERE m.thread=t.id AND m.session=?
      )) ORDER BY last_post DESC,t.created DESC`,id,user?.id??null,user?.id??null);
  }
  function plan(id,text,commit) {
    const roots=[];
    if (typeof text!=='string' || text.length>80_000) throw new Fault(400,'方案文本无效或过大');
    let plan;
    try {plan=JSON.parse(text);}catch{throw new Fault(400,'请输入有效的 JSON 方案');}
    let total=0;
    function importNodes(nodes,parent,depth) {
      if (!Array.isArray(nodes) || (nodes.length>0 && depth>8)) throw new Fault(400,'WBS 必须是数组，最多嵌套 8 层');
      for (const n of nodes) {
        if (!n || ++total>200) throw new Fault(400,'方案包含无效节点或超过 200 项');
        const wbs=commit?addWbs(id,parent,n.title):required(n.title,'WBS 名称');
        if(depth===1)roots.push(wbs);
        if (!Array.isArray(n.wp??[])) throw new Fault(400,'wp 必须是数组');
        for (const p of n.wp??[]) {
          if (++total>200) throw new Fault(400,'方案超过 200 项');
          if(commit)addWp(id,wbs,p);
          else {required(p?.title,'WP 标题');required(p?.scope,'工作范围',3000);required(p?.criteria,'验收标准',3000);}
        }
        if(n.children!==undefined) importNodes(n.children,wbs,depth+1);
      }
    }
    if(!plan?.wbs?.length)throw new Fault(400,'方案至少需要一个 WBS');
    importNodes(plan.wbs,null,1);
    return roots;
  }
  return {
    close:()=>db.close(),
    list:()=>all('SELECT * FROM mw_space ORDER BY rowid DESC'),
    get:snapshot,
    create(data) {
      return tx(()=>{
        const id=randomUUID();
        write('INSERT INTO mw_space VALUES (?,?,?)',id,required(data?.name,'项目集名称'),'');
        bindRoot(id,data?.root);
        return snapshot(id);
      });
    },
    root(data) {return tx(()=>{bindRoot(data?.id,data?.root);return snapshot(data.id);});},
    directory(id,path) {space(id);write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)',id,path);return snapshot(id);},
    manager(data) {
      return tx(()=>{const {id}=space(data?.id);register(id,'master',data.name,data.agent);return snapshot(id);});
    },
    worker(data) {
      return tx(()=>{const {id}=space(data?.id);register(id,'worker',data.name,data.agent);return snapshot(id);});
    },
    editSession(data) {
      return tx(()=>{
        const {id}=space(data?.id);
        const row=one('SELECT * FROM mw_session WHERE space=? AND id=?',id,data.session??null);
        if(!row)throw missing();
        const [name,agent]=sessionDetails(id,row.kind,data.name,data.agent,row.id);
        write('UPDATE mw_session SET name=?,agent=? WHERE id=?',name,agent,row.id);
        return snapshot(id);
      });
    },
    wbs(data) {const {id}=space(data?.id);addWbs(id,data.parent,data.title);return snapshot(id);},
    wp(data) {const {id}=space(data?.id);addWp(id,data.wbs,data);return snapshot(id);},
    importPlan(data) {
      const {id}=space(data?.id);
      return tx(()=>{plan(id,data.text,true);return snapshot(id);});
    },
    index(data) {
      const {id}=space(data?.id);
      return tx(()=>{
        if(data.old && !one('SELECT path FROM mw_directory WHERE space=? AND path=?',id,data.old))throw missing();
        if(data.old)write('DELETE FROM mw_directory WHERE space=? AND path=?',id,data.old);
        for(const path of data.paths)write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)',id,path);
        return snapshot(id);
      });
    },
    invite(data){
      return tx(()=>{
        const {id}=space(data?.id);
        if(!['master','worker'].includes(data.kind))throw deny();
        const code=secret(),expires=Date.now()+15*60_000;
        write('DELETE FROM mw_invite WHERE expires<=?',Date.now());
        write('INSERT INTO mw_invite VALUES (?,?,?,?,?)',digest(code),id,data.kind,required(data.agent,'Agent',60),expires);
        return {code,expires};
      });
    },
    registerAgent(code,data){
      return tx(()=>{
        const key=digest(code);
        const invite=one('SELECT * FROM mw_invite WHERE digest=? AND expires>?',key,Date.now());
        if(!invite)throw new Fault(401,'邀请无效、过期或已使用');
        const id=register(invite.space,invite.kind,data.name,invite.agent);
        const token=secret();
        write('INSERT INTO mw_pair VALUES (?,?)',digest(token),id);
        write('DELETE FROM mw_invite WHERE digest=?',key);
        return {id,token};
      });
    },
    pairedSession(token){
      if(!/^[A-Za-z0-9_-]{43}$/.test(token??''))return undefined;
      return one('SELECT session FROM mw_pair WHERE digest=?',digest(token))?.session;
    },
    revokePair(data){
      const {id}=space(data?.id);
      write('DELETE FROM mw_pair WHERE session IN (SELECT id FROM mw_session WHERE id=? AND space=?)',data.session??null,id);
      return snapshot(id);
    },
    publish(data){
      const {id}=space(data?.id);
      write('INSERT INTO mw_requirement(id,space,title,body,created) VALUES (?,?,?,?,?)',
        randomUUID(),id,required(data.title,'需求标题'),required(data.body,'需求说明',10000),Date.now());
      return snapshot(id);
    },
    delegatePlan(data){
      return tx(()=>{
        const {id}=space(data?.id),r=requirement(id,data.requirement);
        if(!['published','delegated'].includes(r.state) || data.revision!==r.revision)throw deny();
        if(!one("SELECT id FROM mw_session WHERE id=? AND space=? AND kind='master'",data.planner??null,id))throw missing();
        write("UPDATE mw_requirement SET state='delegated',planner=?,revision=revision+1 WHERE id=?",data.planner,r.id);
        return snapshot(id);
      });
    },
    submitPlan(user,data){
      return tx(()=>{
        const r=requirement(user.space,data.requirement);
        if(user.kind!=='master'||user.id!==r.planner||r.state!=='delegated'||data.revision!==r.revision)throw deny();
        plan(user.space,data.text,false);
        write("UPDATE mw_requirement SET state='review',plan=?,revision=revision+1 WHERE id=?",data.text,r.id);
        return true;
      });
    },
    reviewPlan(data){
      return tx(()=>{
        const {id}=space(data?.id),r=requirement(id,data.requirement);
        if(r.state!=='review'||r.revision!==data.revision)throw deny();
        if(data.accept===true){
          for(const root of plan(id,r.plan,true))write('INSERT INTO mw_requirement_wbs VALUES (?,?)',r.id,root);
        }
        write("UPDATE mw_requirement SET state=?,plan=CASE WHEN ?='delegated' THEN NULL ELSE plan END,revision=revision+1 WHERE id=?",
          data.accept===true?'planned':'delegated',data.accept===true?'planned':'delegated',r.id);
        return snapshot(id);
      });
    },
    requirement(id,ref){return requirement(id,ref);},
    assignFromPlan(user,data) {
      if(user.kind!=='master'||!one(`SELECT id FROM mw_wp WHERE id=? AND space=? AND state='planned' AND wbs IN (${requirementWp})`,
        data.wp??null,user.space,user.space,user.id))throw deny();
      this.move({id:user.space,wp:data.wp,revision:data.revision,actor:user.id,action:'assign',target:data.target});
      return true;
    },
    executeWp(user,data){
      if(!['offer','accept','return','submit'].includes(data.action))throw deny();
      this.move({id:user.space,wp:data.wp,revision:data.revision,actor:user.id,action:data.action,target:data.target,note:data.note});
      return true;
    },
    threads(id,user){
      space(id);
      return threadList(id,user);
    },
    openThread(data){
      return tx(()=>{
        const {id,name}=space(data?.id);
        const kind=data.kind,context=kind==='project'?'':data.context;
        let title;
        if(kind==='project')title=name+' · 项目集讨论';
        else if(kind==='requirement')title=requirement(id,context).title;
        else if(kind==='wp')title=(one('SELECT title FROM mw_wp WHERE space=? AND id=?',id,context??null)??(()=>{throw missing();})()).title;
        else throw new Fault(400,'会话上下文无效');
        write('INSERT OR IGNORE INTO mw_thread(id,space,kind,context,title,created) VALUES (?,?,?,?,?,?)',
          randomUUID(),id,kind,context,title,Date.now());
        return one('SELECT * FROM mw_thread WHERE space=? AND kind=? AND context=?',id,kind,context);
      });
    },
    threadMembers(data){
      return tx(()=>{
        const {id}=space(data?.id),t=threadAt(id,data.thread);
        if(t.revision!==data.revision)throw deny();
        const ids=pickedSessions(data.members);
        for(const actor of ids)if(!one('SELECT id FROM mw_session WHERE space=? AND id=?',id,actor))throw missing();
        write('DELETE FROM mw_thread_member WHERE thread=?',t.id);
        for(const actor of ids)write('INSERT INTO mw_thread_member VALUES (?,?)',t.id,actor);
        write('UPDATE mw_thread SET revision=revision+1 WHERE id=?',t.id);
        return true;
      });
    },
    threadRead(data,user){
      const {id}=space(data?.id),t=threadAt(id,data.thread);
      threadActor(t,user);
      const before=data.before??Number.MAX_SAFE_INTEGER;
      if(!Number.isSafeInteger(before)||before<1)throw new Fault(400,'无效的会话游标');
      const posts=all('SELECT seq,id,sender,sender_label,body,at FROM mw_thread_post WHERE thread=? AND seq<? ORDER BY seq DESC LIMIT 50',t.id,before);
      return {thread:t,members:all(`SELECT s.id,s.name,s.agent,s.kind,(p.session IS NOT NULL) AS paired
        FROM mw_thread_member m JOIN mw_session s ON s.id=m.session LEFT JOIN mw_pair p ON p.session=s.id
        WHERE m.thread=? ORDER BY s.agent,s.name`,t.id),
        posts:posts.map(post=>({...post,mentions:all(`SELECT target,display_name,delivered FROM mw_thread_delivery
          WHERE post=? AND (? IS NULL OR target=? OR ?=?) ORDER BY inbox`,
          post.seq,user?.id??null,user?.id??null,post.sender,user?.id??null)}))};
    },
    threadSend(data,user){
      return tx(()=>{
        const {id}=space(data?.id),t=threadAt(id,data.thread);
        threadActor(t,user);
        const sender=user?.id??null;
        const body=required(data.body,'消息正文',3000);
        const request=required(data.request,'消息 ID',80);
        const mentions=pickedSessions(data.mentions??[]);
        const previous=one('SELECT * FROM mw_thread_post WHERE id=?',request);
        if(previous){
          if(previous.thread!==t.id||previous.sender!==sender||previous.body!==body||previous.targets!==JSON.stringify(mentions))
            throw new Fault(409,'消息 ID 已用于其他内容');
          return {id:request,seq:previous.seq};
        }
        const recipients=mentions.map(target=>{
          const s=one('SELECT id,agent,name FROM mw_session WHERE space=? AND id=?',id,target);
          if(!s||s.id===sender||!threadMember(t.id,s.id))throw new Fault(403,'提及对象不是可投递的线程成员');
          return s;
        });
        const at=Date.now(),label=user?user.agent+' / '+user.name:'我（本机操作者）';
        const seq=Number(write('INSERT INTO mw_thread_post(id,thread,sender,sender_label,body,targets,at) VALUES (?,?,?,?,?,?,?)',
          request,t.id,sender,label,body,JSON.stringify(mentions),at).lastInsertRowid);
        for(const s of recipients){
          const inbox=write('INSERT INTO mw_message(space,sender,recipient,body,at) VALUES (?,?,?,?,?)',id,sender,s.id,body,at).lastInsertRowid;
          write('INSERT INTO mw_thread_delivery(inbox,post,target,display_name) VALUES (?,?,?,?)',inbox,seq,s.id,s.agent+' / '+s.name);
        }
        return {id:request,seq};
      });
    },
    acknowledgeThread(user,inbox){
      if(!Number.isSafeInteger(inbox)||inbox<1)throw new Fault(400,'无效的投递记录');
      const entry=one(`SELECT d.inbox FROM mw_thread_delivery d JOIN mw_thread_post p ON p.seq=d.post
        JOIN mw_thread t ON t.id=p.thread JOIN mw_thread_member m ON m.thread=t.id AND m.session=d.target
        WHERE d.inbox=? AND d.target=? AND t.space=?`,inbox,user.id,user.space);
      if(!entry)throw missing();
      write('UPDATE mw_thread_delivery SET delivered=COALESCE(delivered,?) WHERE inbox=?',Date.now(),inbox);
      return true;
    },
    identity(actor) {
      const user=one('SELECT * FROM mw_session WHERE id=?',actor);
      if(!user) throw new Fault(401,'会话凭据未绑定有效会话');
      const item=space(user.space);
      return {user,requirements:all("SELECT id,title,body,revision FROM mw_requirement WHERE space=? AND planner=? AND state='delegated'",user.space,user.id),
        availableWp:user.kind==='master'?all(`SELECT id,title,scope,criteria,revision FROM mw_wp WHERE space=? AND state='planned' AND wbs IN (${requirementWp})`,user.space,user.space,user.id):[],
        project:{id:item.id,name:item.name,root:item.root,agentsPath:item.root?join(item.root,'AGENTS.md'):null},
        handoffTargets:all('SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? ORDER BY rowid',user.space,user.id),
        peers:all("SELECT id,name,agent,kind FROM mw_session WHERE space=? AND id<>? AND (kind='master' OR ?='master') ORDER BY rowid",
          user.space,user.id,user.kind),
        wp:all(`SELECT * FROM (${selectWp} WHERE w.space=?) WHERE owner=? OR target=? OR manager=?`,
          user.space,user.id,user.id,user.id)};
    },
    mailbox({space:id,id:actor},after) {
      if(!Number.isSafeInteger(after) || after<0) throw new Fault(400,'无效的消息游标');
      return all(`SELECT m.*,p.thread AS thread_id,p.id AS post_id FROM mw_message m
        LEFT JOIN mw_thread_delivery d ON d.inbox=m.seq LEFT JOIN mw_thread_post p ON p.seq=d.post
        WHERE m.space=? AND m.recipient=? AND m.seq>? AND
          (d.inbox IS NULL OR EXISTS(SELECT 1 FROM mw_thread_member tm WHERE tm.thread=p.thread AND tm.session=m.recipient))
        ORDER BY m.seq LIMIT 50`,id,actor,after);
    },
    sessionMessage(identity,data) {
      const {user,peers}=identity;
      const recipient=data.to??null;
      if(recipient!==null && !peers.some(p=>p.id===recipient)) throw missing();
      return this.message({id:user.space,sender:user.id,recipient,body:data.body,
        wp:data.wp,phase:data.phase,revision:data.revision});
    },
    messages(data) {
      const {id}=space(data?.id);
      const a=data.a??null,b=data.b??null;
      for(const key of [a,b]) if(key!==null && !one('SELECT id FROM mw_session WHERE id=? AND space=?',key,id)) throw missing();
      if(a===b) throw deny();
      const before=data.before??Number.MAX_SAFE_INTEGER;
      if(!Number.isSafeInteger(before) || before<1) throw new Fault(400,'无效的消息游标');
      return all(`SELECT * FROM mw_message WHERE space=? AND seq<? AND
        ((sender IS ? AND recipient IS ?) OR (sender IS ? AND recipient IS ?)) AND
        NOT EXISTS (SELECT 1 FROM mw_thread_delivery d WHERE d.inbox=mw_message.seq) ORDER BY seq DESC LIMIT 50`,id,before,a,b,b,a);
    },
    inbox(data) {
      const {id}=space(data?.id);
      const recipient=data.recipient??null;
      if(recipient && !one("SELECT id FROM mw_session WHERE space=? AND id=? AND kind='master'",id,recipient)) throw missing();
      return all('SELECT * FROM mw_message WHERE space=? AND phase IS NOT NULL AND (? IS NULL OR recipient=?) ORDER BY seq DESC LIMIT 30',id,recipient,recipient);
    },
    progress(data) {
      const {id}=space(data?.id);
      if(!one('SELECT id FROM mw_wp WHERE id=? AND space=?',data.wp??null,id)) throw missing();
      return all('SELECT * FROM mw_message WHERE space=? AND wp=? ORDER BY seq DESC LIMIT 50',id,data.wp);
    },
    message(data) {
      return tx(()=>{
        const {id}=space(data?.id);
        const a=data.sender??null,b=data.recipient??null;
        const getSession=key=>key===null?null:one('SELECT * FROM mw_session WHERE id=? AND space=?',key,id);
        const sender=getSession(a),recipient=getSession(b);
        if((a!==null && !sender) || (b!==null && !recipient)) throw missing();
        if(a===b) throw deny();
        const wp=data.wp??null,phase=data.phase??null;
        if(wp!==null){
          const task=one(selectWp+' WHERE w.id=? AND w.space=?',wp,id);
          if(!task) throw missing();
          if(!['进展','阻塞','里程碑'].includes(phase)) throw new Fault(400,'请选择有效的上报类型');
          if(sender?.kind!=='worker' || recipient?.kind!=='master' ||
             task.owner!==a || task.state!=='active' || task.revision!==data.revision ||
             (task.manager!==b && !sameAgent(sender,recipient))) throw deny();
        }else if(phase!==null) throw deny();
        write('INSERT INTO mw_message(space,sender,recipient,wp,phase,body,at) VALUES (?,?,?,?,?,?,?)',
          id,a,b,wp,phase,required(data.body,'消息内容',3000),Date.now());
        return true;
      });
    },
    move(data) {
      return tx(()=>{
        const {id}=space(data?.id);
        const task=one(selectWp+' WHERE w.id=? AND w.space=?',data.wp??null,id);
        const actor=one('SELECT * FROM mw_session WHERE id=? AND space=?',data.actor??null,id);
        if(!task || !actor) throw missing();
        if(task.revision!==data.revision) throw deny();
        const isMaster=actor.kind==='master';
        let {state,owner,target}=task;
        let eventTarget=null,note='';
        const recipient=()=>{
          const session=one('SELECT id FROM mw_session WHERE id=? AND space=?',data.target??null,id);
          if(!session) throw missing();
          return session.id;
        };
        switch(data.action) {
          case 'assign':
            if(!isMaster || state!=='planned') throw deny();
            owner=recipient();state='active';eventTarget=owner;break;
          case 'offer':
            if(owner!==actor.id || state!=='active') throw deny();
            target=recipient();if(target===owner) throw deny();
            note=required(data.note,'进展、接续点与下一步',3000);
            state='handoff';eventTarget=target;break;
          case 'accept':
          case 'return':
            if(state!=='handoff' || target!==actor.id) throw deny();
            eventTarget=owner;
            if(data.action==='accept') owner=target;
            else note=required(data.note,'退回原因',2000);
            target=null;state='active';break;
          case 'submit':
            if(state!=='active' || owner!==actor.id) throw deny();
            note=required(data.note,'交付说明及证据',3000);state='review';break;
          case 'approve':
          case 'rework':
            if(state!=='review' || !isMaster || task.manager!==actor.id) throw deny();
            note=required(data.note,'验收结论',2000);
            state=data.action==='approve'?'done':'active';break;
          default:throw deny();
        }
        write('UPDATE mw_wp SET state=?,owner=?,target=?,revision=revision+1 WHERE id=?',state,owner,target,task.id);
        write('INSERT INTO mw_event(wp,action,actor,target,note,at) VALUES (?,?,?,?,?,?)',task.id,data.action,actor.id,eventTarget,note,Date.now());
        return snapshot(id);
      });
    }
  };
}
