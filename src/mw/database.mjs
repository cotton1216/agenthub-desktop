import { DatabaseSync } from 'node:sqlite';

export function openDatabase(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS mw_space(id TEXT PRIMARY KEY,name TEXT NOT NULL,goal TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_root(space TEXT PRIMARY KEY REFERENCES mw_space(id),path TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS mw_session(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),kind TEXT NOT NULL CHECK(kind IN ('dispatcher','master','worker')),
      name TEXT NOT NULL,agent TEXT NOT NULL,UNIQUE(space,name)
    );
    DROP INDEX IF EXISTS mw_one_master;
    CREATE TABLE IF NOT EXISTS mw_directory(space TEXT NOT NULL REFERENCES mw_space(id),path TEXT NOT NULL,PRIMARY KEY(space,path));
    CREATE TABLE IF NOT EXISTS mw_directory_skip(space TEXT NOT NULL REFERENCES mw_space(id),path TEXT NOT NULL,PRIMARY KEY(space,path));
    CREATE TABLE IF NOT EXISTS mw_wbs(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),parent TEXT REFERENCES mw_wbs(id),title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_wp(
      id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),wbs TEXT NOT NULL REFERENCES mw_wbs(id),
      title TEXT NOT NULL,scope TEXT NOT NULL,criteria TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'planned',
      owner TEXT REFERENCES mw_session(id),target TEXT REFERENCES mw_session(id),manager TEXT REFERENCES mw_session(id),revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mw_invite(
      digest TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),kind TEXT NOT NULL,agent TEXT NOT NULL,expires INTEGER NOT NULL,sessions TEXT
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
    CREATE TABLE IF NOT EXISTS mw_setting(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mw_agent_session(
      id TEXT PRIMARY KEY,provider TEXT NOT NULL,external_id TEXT NOT NULL,title TEXT NOT NULL,cwd TEXT,
      model_provider TEXT,originator TEXT,cli_version TEXT,source_path TEXT NOT NULL,
      source_mtime INTEGER NOT NULL,source_size INTEGER NOT NULL,started_at INTEGER,updated_at INTEGER,
      message_count INTEGER NOT NULL DEFAULT 0,synced_at INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,pin_manual INTEGER NOT NULL DEFAULT 0,source_pinned INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,source_signature TEXT NOT NULL DEFAULT '',
      title_manual INTEGER NOT NULL DEFAULT 0,title_source TEXT NOT NULL DEFAULT '',
      UNIQUE(provider,external_id)
    );
    CREATE TABLE IF NOT EXISTS mw_notice(
      id TEXT PRIMARY KEY,kind TEXT NOT NULL DEFAULT 'info',source TEXT NOT NULL DEFAULT 'system',
      title TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,read_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mw_notice_created ON mw_notice(created_at DESC);
    CREATE TABLE IF NOT EXISTS mw_agent_message(
      id INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL REFERENCES mw_agent_session(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,role TEXT NOT NULL CHECK(role IN ('user','assistant')),body TEXT NOT NULL,
      at INTEGER,external_id TEXT,kind TEXT NOT NULL DEFAULT 'chat',meta TEXT,UNIQUE(session,seq)
    );
    CREATE TABLE IF NOT EXISTS mw_agent_tool_block(
      session TEXT NOT NULL REFERENCES mw_agent_session(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,block_type TEXT NOT NULL,call_id TEXT,name TEXT,content TEXT NOT NULL,
      is_error INTEGER NOT NULL DEFAULT 0,at INTEGER,PRIMARY KEY(session,seq)
    );
    CREATE INDEX IF NOT EXISTS mw_agent_tool_block_session ON mw_agent_tool_block(session,at,seq);
    CREATE TABLE IF NOT EXISTS mw_agent_send_queue(
      id TEXT PRIMARY KEY,session_id TEXT NOT NULL,body TEXT NOT NULL,workdir TEXT,
      attachments_json TEXT NOT NULL DEFAULT '[]',user_kind TEXT,user_meta_json TEXT,
      status TEXT NOT NULL DEFAULT 'queued',error TEXT,
      created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mw_agent_send_queue_session ON mw_agent_send_queue(session_id,status,created_at);
    CREATE TABLE IF NOT EXISTS mw_handoff(
      id TEXT PRIMARY KEY,from_session TEXT NOT NULL,from_label TEXT NOT NULL,
      target_kind TEXT NOT NULL,target_ref TEXT NOT NULL,target_label TEXT NOT NULL,
      target_agent_type TEXT,target_session TEXT,body TEXT NOT NULL,workdir TEXT,
      doc_paths TEXT NOT NULL DEFAULT '[]',doc_path TEXT,include_context INTEGER NOT NULL DEFAULT 1,
      need_receipt INTEGER NOT NULL DEFAULT 1,inject_cli INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',reply TEXT,error TEXT,
      created_at INTEGER NOT NULL,finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mw_handoff_from ON mw_handoff(from_session,created_at DESC);
    CREATE TABLE IF NOT EXISTS mw_a2a_task(
      id TEXT PRIMARY KEY,context_id TEXT,session_id TEXT,kind TEXT NOT NULL DEFAULT 'chat',
      state TEXT NOT NULL,input_text TEXT NOT NULL DEFAULT '',output_text TEXT NOT NULL DEFAULT '',
      error TEXT,meta TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mw_a2a_task_context ON mw_a2a_task(context_id,created_at);
    CREATE TABLE IF NOT EXISTS mw_a2a_agent(
      url TEXT PRIMARY KEY,name TEXT NOT NULL,card_json TEXT NOT NULL,icon_url TEXT,
      logo_cached INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_wecom_outbound(
      id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES mw_agent_session(id) ON DELETE CASCADE,
      body TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_wecom_reply(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL REFERENCES mw_wecom_outbound(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL,sender TEXT NOT NULL,chat_id TEXT NOT NULL,received_at INTEGER NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'queued',delivery_error TEXT,delivery_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS mw_wecom_reply_id_seq ON mw_wecom_reply(id,seq);
    CREATE INDEX IF NOT EXISTS mw_agent_message_session_seq ON mw_agent_message(session,seq);
    CREATE INDEX IF NOT EXISTS mw_agent_session_updated ON mw_agent_session(provider,updated_at);
    CREATE TABLE IF NOT EXISTS mw_cli_binding(
      session TEXT PRIMARY KEY REFERENCES mw_session(id) ON DELETE CASCADE,
      adapter TEXT NOT NULL CHECK(adapter IN ('codex','doubao')),
      cli_session TEXT NOT NULL,
      workdir TEXT NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_bridge_receipt(
      inbox INTEGER PRIMARY KEY REFERENCES mw_message(seq) ON DELETE CASCADE,
      session TEXT NOT NULL REFERENCES mw_session(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mw_bridge_receipt_session_status ON mw_bridge_receipt(session,status,updated);
    CREATE TABLE IF NOT EXISTS mw_scheduled_task(
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      session_id TEXT NOT NULL,
      agent_type TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      rrule TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      next_run_at INTEGER,
      last_run_at INTEGER,
      last_status TEXT NOT NULL DEFAULT '',
      last_message TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mw_scheduled_task_due ON mw_scheduled_task(enabled, next_run_at);

    /* ===== 会话双模存储：原始层（raw，原样留存）+ 适配层（canonical，统一结构）===== */
    /* 原始层：一个上游源文件/一次导出对应一行；事件逐行/逐条留存，恢复时优先回放原始形态 */
    CREATE TABLE IF NOT EXISTS mw_raw_source(
      id TEXT PRIMARY KEY,
      agent_type TEXT NOT NULL,
      format TEXT NOT NULL,
      external_id TEXT NOT NULL DEFAULT '',
      source_path TEXT NOT NULL DEFAULT '',
      source_name TEXT NOT NULL DEFAULT '',
      source_mtime INTEGER NOT NULL DEFAULT 0,
      source_size INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      event_count INTEGER NOT NULL DEFAULT 0,
      captured_at INTEGER NOT NULL,
      parser_version TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_mw_raw_source_agent ON mw_raw_source(agent_type, external_id);
    CREATE TABLE IF NOT EXISTS mw_raw_event(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL REFERENCES mw_raw_source(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      event_kind TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      at INTEGER,
      payload TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL DEFAULT '',
      UNIQUE(source_id, line_no)
    );
    CREATE INDEX IF NOT EXISTS idx_mw_raw_event_source ON mw_raw_event(source_id, line_no);

    /* 适配层：跨平台统一的会话/消息/内容块，Hub 多端展示、搜索与云端同步都走这里 */
    CREATE TABLE IF NOT EXISTS mw_canonical_session(
      id TEXT PRIMARY KEY REFERENCES mw_agent_session(id) ON DELETE CASCADE,
      agent_type TEXT NOT NULL,
      external_id TEXT NOT NULL DEFAULT '',
      raw_source_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      cwd TEXT,
      model TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '',
      started_at INTEGER,
      updated_at INTEGER,
      parser_version TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT '',
      updated_canonical_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mw_canonical_message(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES mw_canonical_session(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      turn_seq INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'chat',
      at INTEGER,
      time_source TEXT NOT NULL DEFAULT 'source',
      external_id TEXT NOT NULL DEFAULT '',
      dedupe_key TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL DEFAULT '',
      meta TEXT,
      raw_event_id INTEGER,
      UNIQUE(session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_mw_canonical_message_session ON mw_canonical_message(session_id, seq);
    CREATE TABLE IF NOT EXISTS mw_canonical_block(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER REFERENCES mw_canonical_message(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES mw_canonical_session(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      block_type TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      call_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      UNIQUE(message_id, idx)
    );
    CREATE INDEX IF NOT EXISTS idx_mw_canonical_block_session ON mw_canonical_block(session_id, message_id, idx);
  `);
  migrate(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mw_cloud_session(
      key TEXT PRIMARY KEY,device_id TEXT NOT NULL,device_name TEXT NOT NULL DEFAULT '',platform TEXT NOT NULL DEFAULT '',
      origin_id TEXT NOT NULL,agent_type TEXT NOT NULL,title TEXT NOT NULL,cwd TEXT,model TEXT NOT NULL DEFAULT '',effort TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,message_count INTEGER NOT NULL DEFAULT 0,preview TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,unread INTEGER NOT NULL DEFAULT 0,rev INTEGER NOT NULL DEFAULT 1,synced_at INTEGER NOT NULL,
      source_external_id TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_mw_cloud_session_list ON mw_cloud_session(updated_at DESC);
    CREATE TABLE IF NOT EXISTS mw_cloud_message(
      session_key TEXT NOT NULL,seq INTEGER NOT NULL,role TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'chat',
      body TEXT NOT NULL,at INTEGER NOT NULL,external_id TEXT NOT NULL DEFAULT '',meta TEXT,
      PRIMARY KEY(session_key,seq)
    );
    CREATE TABLE IF NOT EXISTS mw_cloud_resume_link(
      local_session_id TEXT PRIMARY KEY,source_key TEXT NOT NULL,origin_agent_type TEXT NOT NULL,target_adapter TEXT NOT NULL,
      source_cwd TEXT,target_workdir TEXT NOT NULL,package_hash TEXT NOT NULL,package_chars INTEGER NOT NULL,
      status TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,note TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'canonical',raw_file TEXT NOT NULL DEFAULT '',upstream_session_id TEXT NOT NULL DEFAULT ''
    );
  `);
  // 云端镜像消息携带 canonical blocks（统一内容块，M3a）；云端表在 migrate() 之后创建，故列迁移放这里
  const cloudMessageColumns = db.prepare('PRAGMA table_info(mw_cloud_message)').all();
  if (!cloudMessageColumns.some(column => column.name === 'blocks')) {
    db.exec('ALTER TABLE mw_cloud_message ADD COLUMN blocks TEXT');
  }
  // M3c：raw 源保留原始文件名（仅 basename，绝不上传绝对路径），供跨机按原文件名/日期目录回放分页链
  const rawSourceColumns = db.prepare('PRAGMA table_info(mw_raw_source)').all();
  if (rawSourceColumns.length && !rawSourceColumns.some(column => column.name === 'source_name')) {
    db.exec("ALTER TABLE mw_raw_source ADD COLUMN source_name TEXT NOT NULL DEFAULT ''");
  }
  // M3c：恢复链接持久化恢复方式（raw 原始回放 / canonical 恢复包）与 raw 落盘位置、上游会话 ID
  const resumeLinkColumns = db.prepare('PRAGMA table_info(mw_cloud_resume_link)').all();
  if (resumeLinkColumns.length) {
    if (!resumeLinkColumns.some(column => column.name === 'mode')) {
      db.exec("ALTER TABLE mw_cloud_resume_link ADD COLUMN mode TEXT NOT NULL DEFAULT 'canonical'");
    }
    if (!resumeLinkColumns.some(column => column.name === 'raw_file')) {
      db.exec("ALTER TABLE mw_cloud_resume_link ADD COLUMN raw_file TEXT NOT NULL DEFAULT ''");
    }
    if (!resumeLinkColumns.some(column => column.name === 'upstream_session_id')) {
      db.exec("ALTER TABLE mw_cloud_resume_link ADD COLUMN upstream_session_id TEXT NOT NULL DEFAULT ''");
    }
  }
  return db;
}

function migrate(db) {
  const sessionSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mw_session'").get()?.sql ?? '';
  if (!sessionSql.includes("'dispatcher'")) {
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(`CREATE TABLE mw_session_new(
          id TEXT PRIMARY KEY,space TEXT NOT NULL REFERENCES mw_space(id),
          kind TEXT NOT NULL CHECK(kind IN ('dispatcher','master','worker')),
          name TEXT NOT NULL,agent TEXT NOT NULL,UNIQUE(space,name)
        )`);
        db.exec('INSERT INTO mw_session_new(id,space,kind,name,agent) SELECT id,space,kind,name,agent FROM mw_session');
        db.exec('DROP TABLE mw_session');
        db.exec('ALTER TABLE mw_session_new RENAME TO mw_session');
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      db.exec('PRAGMA foreign_keys=ON');
    }
  }
  const wpColumns = db.prepare('PRAGMA table_info(mw_wp)').all();
  if (!wpColumns.some(column => column.name === 'manager')) {
    db.exec('ALTER TABLE mw_wp ADD COLUMN manager TEXT REFERENCES mw_session(id)');
  }
  const agentSessionColumns = db.prepare('PRAGMA table_info(mw_agent_session)').all();
  if (!agentSessionColumns.some(column => column.name === 'agent_type')) {
    db.exec("ALTER TABLE mw_agent_session ADD COLUMN agent_type TEXT NOT NULL DEFAULT 'codex'");
  }
  db.exec('UPDATE mw_agent_session SET agent_type=provider');
  for (const col of ['pinned','pin_manual','source_pinned']) {
    if (!agentSessionColumns.some(column => column.name === col)) {
      db.exec(`ALTER TABLE mw_agent_session ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
    }
  }
  if (!agentSessionColumns.some(column => column.name === 'last_read_seq')) {
    db.exec('ALTER TABLE mw_agent_session ADD COLUMN last_read_seq INTEGER NOT NULL DEFAULT 0');
    // 升级前的历史会话以当前最大 seq 为已读基线，避免升级后历史消息全部变成未读角标
    db.exec('UPDATE mw_agent_session SET last_read_seq=(SELECT COALESCE(MAX(seq),0) FROM mw_agent_message m WHERE m.session=mw_agent_session.id)');
  }
  if (!agentSessionColumns.some(column => column.name === 'source_signature')) {
    db.exec("ALTER TABLE mw_agent_session ADD COLUMN source_signature TEXT NOT NULL DEFAULT ''");
  }
  // 会话名双向同步：title_manual=1 表示本机手动改过名，title_source=最近一次读到的上游名（用于判断上游是否改过名）
  if (!agentSessionColumns.some(column => column.name === 'title_manual')) {
    db.exec('ALTER TABLE mw_agent_session ADD COLUMN title_manual INTEGER NOT NULL DEFAULT 0');
  }
  if (!agentSessionColumns.some(column => column.name === 'title_source')) {
    db.exec("ALTER TABLE mw_agent_session ADD COLUMN title_source TEXT NOT NULL DEFAULT ''");
    // 升级前的存量行：把当前标题记为已见到的上游名，避免首次同步就把既有标题判定为「上游改名」
    db.exec("UPDATE mw_agent_session SET title_source=title WHERE title != ''");
  }
  const agentMessageColumns = db.prepare('PRAGMA table_info(mw_agent_message)').all();
  if (!agentMessageColumns.some(column => column.name === 'kind')) {
    db.exec("ALTER TABLE mw_agent_message ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'");
  }
  if (!agentMessageColumns.some(column => column.name === 'meta')) {
    db.exec('ALTER TABLE mw_agent_message ADD COLUMN meta TEXT');
  }
  const wecomReplyColumns = db.prepare('PRAGMA table_info(mw_wecom_reply)').all();
  if (!wecomReplyColumns.some(column => column.name === 'delivery_status')) {
    db.exec("ALTER TABLE mw_wecom_reply ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'queued'");
  }
  if (!wecomReplyColumns.some(column => column.name === 'delivery_error')) {
    db.exec('ALTER TABLE mw_wecom_reply ADD COLUMN delivery_error TEXT');
  }
  if (!wecomReplyColumns.some(column => column.name === 'delivery_at')) {
    db.exec('ALTER TABLE mw_wecom_reply ADD COLUMN delivery_at INTEGER');
  }
  const inviteColumns = db.prepare('PRAGMA table_info(mw_invite)').all();
  if (!inviteColumns.some(column => column.name === 'sessions')) {
    db.exec('ALTER TABLE mw_invite ADD COLUMN sessions TEXT');
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS mw_one_dispatcher ON mw_session(space) WHERE kind='dispatcher'");
}
