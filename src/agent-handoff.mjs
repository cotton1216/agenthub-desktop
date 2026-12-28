import { mkdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { createTaskWorktree, inspectWorktreeDiff, removeWorktreeIfSafe, worktreeSafetyCheck, findRepoRoot, committedHead } from './worktree.mjs';
import { isAbsolute, join, resolve } from 'node:path';
import { Fault } from './store.mjs';
import { AGENT_TYPE_LABELS } from './agent-session-chat.mjs';
import { findDuplicateGroupKey, HANDOFF_ACCEPT_TASK_PROMPT, HANDOFF_ACCEPT_TASK_DOC_LINE } from './handoff-target-rules.mjs';

const CHATABLE = new Set(['codex', 'doubao', 'ruyi']);

function isDir(p) {
  try { return Boolean(p) && statSync(p).isDirectory(); } catch { return false; }
}

function compact(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/**
 * 纯本地确定性压缩历史会话（不额外调用模型）：提取目标线索、近期对话与文件路径。
 */
export function compressHistory(messages = [], { budgetChars = 4800 } = {}) {
  const rows = (Array.isArray(messages) ? messages : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.body || '').trim())
    .filter(m => m.kind !== 'progress');
  const userRows = rows.filter(m => m.role === 'user');
  const goals = [];
  if (userRows.length) goals.push(compact(userRows[0].body, 320));
  for (const m of userRows.slice(-3)) {
    const g = compact(m.body, 240);
    if (g && !goals.includes(g)) goals.push(g);
  }
  const recent = rows.slice(-14).map(m => `${m.role === 'user' ? '用户' : '助手'}：${compact(m.body, 320)}`);

  const pathSet = new Set();
  const scan = s => {
    for (const m of String(s || '').matchAll(/(?:\/[\w.\-@+~]+){2,}\.[A-Za-z0-9]{1,10}/g)) {
      if (pathSet.size < 24) pathSet.add(m[0]);
    }
  };
  for (const m of rows.slice(-40)) scan(m.body);

  const sections = [];
  if (goals.length) sections.push('用户目标线索：\n' + goals.map((g, i) => `${i + 1}. ${g}`).join('\n'));
  if (pathSet.size) sections.push('历史涉及文件路径：\n' + [...pathSet].map(p => `- ${p}`).join('\n'));
  if (recent.length) sections.push('近期对话摘要（旧→新）：\n' + recent.join('\n'));

  let out = sections.join('\n\n');
  if (out.length > budgetChars) out = out.slice(0, budgetChars - 40) + '\n\n…（摘要超出长度上限，已截断）';
  return out || '（源会话暂无可用历史文本，按交接指令执行即可）';
}

const TEXT_DOC_RE = /\.(md|markdown|txt|json|jsonl|yaml|yml|toml|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|css|html|sh|sql)$/i;

function readDocExcerpts(docPaths, workdir, maxTotal = 7000) {
  const parts = [];
  let total = 0;
  for (const raw of docPaths) {
    if (total >= maxTotal) break;
    const p = isAbsolute(raw) ? raw : resolve(workdir, raw);
    try {
      const st = statSync(p);
      if (!st.isFile() || st.size > 128 * 1024) continue;
      if (!TEXT_DOC_RE.test(p)) continue;
      const content = readFileSync(p, 'utf8').slice(0, 12000);
      const chunk = content.slice(0, Math.min(3500, maxTotal - total));
      total += chunk.length;
      parts.push({ path: p, excerpt: chunk });
    } catch {}
  }
  return parts;
}

function buildDocMarkdown({ handoff, sourceSession, compressed, docPaths, excerpts, acceptTask = true }) {
  const lines = [
    '# Agent 会话交接文档',
    '',
    `- 交接编号：\`${handoff.id}\``,
    `- 发起会话：${sourceSession?.title || handoff.from_label}（${sourceSession?.agent_type || 'unknown'} · ${handoff.from_session}）`,
    `- 接收目标：${handoff.target_label}（${handoff.target_kind}）`,
    `- 工作目录：\`${handoff.workdir || ''}\``,
    `- 生成时间：${new Date(handoff.created_at || Date.now()).toISOString()}`,
    `- 回执要求：${handoff.need_receipt ? '完成后将结果作为回执返回原会话' : '仅执行，不强制回执'}`,
    `- 任务授权方式：${acceptTask ? HANDOFF_ACCEPT_TASK_DOC_LINE : '先确认任务范围与前置条件后执行'}`,
    '',
    '## 一、交接任务指令',
    '',
    handoff.body,
    '',
  ];
  if (compressed) {
    lines.push('## 二、来源会话背景与压缩历史', '', compressed, '');
  }
  if (docPaths.length) {
    lines.push('## 三、相关文档与文件路径', '', ...docPaths.map(p => `- \`${p}\``), '');
  }
  if (excerpts.length) {
    lines.push('## 四、相关文档内容摘录', '');
    for (const item of excerpts) lines.push(`### ${item.path}`, '', '```text', item.excerpt, '```', '');
  }
  lines.push('---', acceptTask ? `请${HANDOFF_ACCEPT_TASK_DOC_LINE}。完成后给出清晰、可核对的结果与产出文件路径。` : '请先确认任务范围与前置条件后再执行，并在最终回复中给出清晰、可核对的结果。');
  return lines.join('\n');
}

export function createAgentHandoff({
  mw,
  agentChat,
  a2aClient,
  dataDir,
  onChanged,
  worktreesRootDir,
} = {}) {
  const controllers = new Map();
  const handoffDir = join(dataDir, 'handoffs');
  const emit = (payload = {}) => { try { onChanged?.(payload); } catch {} };

  function ensureDir() {
    mkdirSync(handoffDir, { recursive: true, mode: 0o700 });
    return handoffDir;
  }

  function resolveWorkdir(sourceSession, explicit) {
    if (explicit && String(explicit).trim()) {
      const p = resolve(String(explicit).trim());
      if (!isDir(p)) throw new Fault(400, '指定的工作目录不存在或不是文件夹：' + p);
      return p;
    }
    if (isDir(sourceSession.cwd)) return sourceSession.cwd;
    return homedir();
  }

  async function resolveTargetSession(target) {
    const id = target.sessionId || target.ref;
    if (!id) throw new Fault(400, '交接目标缺少会话 ID');
    let session;
    try { session = mw.agentSession({ id: String(id) }).session; } catch { throw new Fault(404, '交接目标会话不存在：' + id); }
    if (!CHATABLE.has(session.agent_type)) throw new Fault(400, `「${session.title}」为 ${AGENT_TYPE_LABELS[session.agent_type] || session.agent_type} 类型，暂不支持直接交接；请选择 Codex/豆包/如意会话或外部 A2A 智能体`);
    return session;
  }

  function targets({ sourceSessionId, query = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const listed = mw.agentSessions({ query: String(query || ''), limit: 200 }).sessions || [];
    const sessionTargets = listed
      .filter(s => CHATABLE.has(s.agent_type) && s.id !== sourceSessionId)
      .slice(0, 60)
      .map(s => ({
        kind: 'session', ref: s.id, sessionId: s.id, label: s.title, agentType: s.agent_type,
        subtitle: [s.cwd, (s.message_count ?? 0) + ' 条消息'].filter(Boolean).join(' · '),
      }));
    const newOptions = [
      { kind: 'new', ref: 'new:codex', label: '新建 Codex 会话', agentType: 'codex', subtitle: '携带交接上下文创建全新的 Codex CLI 会话' },
      { kind: 'new', ref: 'new:doubao', label: '新建豆包会话', agentType: 'doubao', subtitle: '携带交接上下文创建全新的豆包 CLI 会话' },
    ].filter(o => !q || o.label.toLowerCase().includes(q) || o.subtitle.toLowerCase().includes(q));

    const a2aAgents = mw.listA2aAgents()
      .filter(a => !q || a.name.toLowerCase().includes(q) || a.url.toLowerCase().includes(q))
      .map(a => ({
        kind: 'a2a', ref: a.url, label: a.name || a.card?.name || a.url, agentType: 'a2a',
        iconUrl: a.icon_url || a.card?.iconUrl || '', subtitle: 'A2A · ' + a.url,
      }));

    return { sessions: sessionTargets, newOptions, a2aAgents };
  }

  function worktreeNote(handoffId) {
    try {
      const info = mw.getHandoffWorktreeInfo?.(handoffId);
      if (!info) return '';
      const lines = [`\n\n---\n🌿 **独立工作树**：\`${info.path}\``, `分支：\`${info.branch}\`（起点 ${String(info.baseCommit || '').slice(0, 10)}）`];
      if (info.summary) lines.push(`代码变更：${info.summary.fileCount} 个文件（+${info.summary.additions || 0} / -${info.summary.deletions || 0}）`);
      return lines.join('\n');
    } catch { return ''; }
  }

  function receiptCardBody(handoff, reply, error, status) {
    if (status === 'completed') {
      return `📥 **来自「${handoff.target_label}」的交接回执**（已完成）\n\n${reply}` + worktreeNote(handoff.id);
    }
    return `📥 **来自「${handoff.target_label}」的交接回执**（${status === 'canceled' ? '已取消' : '未完成'}）\n\n> ⚠️ ${error || '对方未返回结果'}` + worktreeNote(handoff.id);
  }

  function recordWorktreeSummary(handoffId) {
    try {
      const info = mw.getHandoffWorktreeInfo?.(handoffId);
      if (!info || !info.path) return;
      const d = inspectWorktreeDiff({ path: info.path, baseCommit: info.baseCommit, maxPatchChars: 2000 });
      mw.setHandoffWorktreeInfo(handoffId, {
        ...info,
        summary: { fileCount: d.fileCount || 0, additions: d.additions || 0, deletions: d.deletions || 0, files: (d.files || []).slice(0, 30), checkedAt: Date.now() },
      });
    } catch {}
  }

  function worktreeDetail({ id } = {}) {
    const info = mw.getHandoffWorktreeInfo?.(String(id || ''));
    if (!info) return { info: null };
    const diff = inspectWorktreeDiff({ path: info.path, baseCommit: info.baseCommit, maxPatchChars: 80000 });
    const safety = existsSync(info.path) ? worktreeSafetyCheck({ repoRoot: info.repoRoot, path: info.path }) : { safe: false, reasons: ['目录已不存在'] };
    return { info: { ...info, removed: Boolean(info.removed) || !existsSync(info.path) }, diff, safety };
  }

  function cleanupWorktree({ id } = {}) {
    const key = String(id || '');
    const info = mw.getHandoffWorktreeInfo?.(key);
    if (!info) { const e = new Fault(404, '该交接没有关联的独立工作树'); e.code = 'worktree-not-found'; throw e; }
    const res = removeWorktreeIfSafe({ repoRoot: info.repoRoot, path: info.path });
    mw.setHandoffWorktreeInfo(key, { ...info, removed: Boolean(res.removed), lastCleanup: { ...res, at: Date.now() } });
    emit({ reason: 'handoff-worktree-cleanup', handoffId: key });
    return res;
  }

  async function deliverReceipt(handoff, { status, reply = '', error = '' }) {
    const targetSessionId = handoff.target_session || null;
    const meta = {
      handoffId: handoff.id, targetKind: handoff.target_kind, targetLabel: handoff.target_label,
      targetSessionId, targetAgentType: handoff.target_agent_type || undefined, status, docPath: handoff.doc_path || undefined,
    };
    const body = receiptCardBody(handoff, reply.slice(0, 18000), error, status);
    // 回执一律写回交接创建时固定的 from_session，与当前前端选中会话无关
    if (status === 'completed' && handoff.inject_cli) {
      try {
        const srcSession = mw.agentSession({ id: handoff.from_session }).session;
        if (CHATABLE.has(srcSession.agent_type) && !agentChat.isBusy(srcSession.id)) {
          const promptForCli = `【交接回执】你交接给「${handoff.target_label}」的任务已完成，对方回执如下。请结合原工作上下文判断是否继续下一步：\n\n${reply.slice(0, 12000)}`;
          await agentChat.sendMessage({
            id: srcSession.id, body: promptForCli, workdir: handoff.workdir || undefined, signal: undefined,
            userKind: 'receipt', userMeta: meta,
          });
          return { injected: true };
        }
      } catch {}
    }
    mw.appendSessionMessages(handoff.from_session, [{
      role: 'assistant', body, kind: 'receipt',
      externalId: `local:receipt-${handoff.id}`, meta,
    }]);
    return { injected: false };
  }

  async function executeOne(handoff, promptParts) {
    const controller = new AbortController();
    controllers.set(handoff.id, controller);
    let reply = '';
    let targetSessionId = handoff.target_session || null;
    // 目标会话里的用户消息标记为「交接来源」，带上发起会话 ID / 标题 / 智能体类型，前端据此展示「交接自 <来源会话>」
    let sourceOrigin = { fromSessionId: handoff.from_session, fromLabel: handoff.from_label || '', fromAgentType: '' };
    try {
      const src = mw.agentSession({ id: handoff.from_session })?.session;
      if (src) {
        sourceOrigin.fromAgentType = src.agent_type || '';
        if (!sourceOrigin.fromLabel) sourceOrigin.fromLabel = src.title || '';
      }
    } catch {}
    const originMeta = {
      handoff: true, handoffId: handoff.id,
      fromSessionId: sourceOrigin.fromSessionId, fromLabel: sourceOrigin.fromLabel, fromAgentType: sourceOrigin.fromAgentType,
      ...(handoff.doc_path ? { docPath: handoff.doc_path } : {}),
    };
    try {
      if (handoff.target_kind === 'session') {
        const res = await agentChat.sendMessage({
          id: targetSessionId || handoff.target_ref, body: promptParts.prompt,
          workdir: handoff.workdir || undefined, signal: controller.signal,
          userKind: 'handoff-in', userMeta: originMeta,
        });
        reply = res.reply;
        targetSessionId = targetSessionId || handoff.target_ref;
      } else if (handoff.target_kind === 'new') {
        const res = await agentChat.sendNewSessionTurn({
          agentType: handoff.target_agent_type === 'doubao' ? 'doubao' : 'codex',
          title: `${handoff.target_label.replace(/^新建/, '').trim() || '交接任务'} · ${compact(handoff.body, 24)}`,
          body: promptParts.prompt, workdir: handoff.workdir || undefined, signal: controller.signal,
          userKind: 'handoff-in', userMeta: originMeta,
        });
        reply = res.reply;
        targetSessionId = res.sessionId;
        mw.updateHandoffRecord(handoff.id, { targetSessionId });
      } else if (handoff.target_kind === 'a2a') {
        const url = handoff.target_ref;
        let saved = mw.listA2aAgents().find(a => a.url === url);
        let card = saved?.card;
        if (!card?.url) {
          const fetched = await a2aClient.fetchAgentCard(url, { signal: controller.signal });
          card = fetched.card;
          mw.saveA2aAgent({ url, name: card.name, card, iconUrl: card.iconUrl || '' });
          if (card.iconUrl) emit({ reason: 'a2a-logo', url });
        }
        const res = await a2aClient.sendA2aTask({
          card,
          text: promptParts.prompt,
          files: [{ name: `handoff-${handoff.id.slice(0, 8)}.md`, mimeType: 'text/markdown', content: promptParts.docMarkdown }],
          metadata: { handoff: true, handoffId: handoff.id, sourceSessionId: handoff.from_session, ...(targetSessionId ? { sessionId: targetSessionId } : {}) },
          signal: controller.signal,
        });
        reply = String(res.text || '').trim() || '（A2A 对方已完成任务但未返回文本）';
      } else {
        throw new Fault(400, '不支持的交接目标类型');
      }

      recordWorktreeSummary(handoff.id);
      mw.updateHandoffRecord(handoff.id, { status: 'completed', reply, targetSessionId });
      if (handoff.need_receipt) {
        await deliverReceipt(mw.getHandoff(handoff.id), { status: 'completed', reply });
      }
    } catch (error) {
      recordWorktreeSummary(handoff.id);
      const status = controller.signal.aborted || error?.status === 499 ? 'canceled' : 'failed';
      const message = status === 'canceled' ? '已取消交接，本轮执行已中止' : (error?.message || '交接执行失败');
      mw.updateHandoffRecord(handoff.id, { status, error: message });
      // 失败/取消也回写失败回执到原会话（只写本地 Hub 记录，不额外唤醒模型避免循环）
      if (handoff.need_receipt || status === 'failed') {
        mw.appendSessionMessages(handoff.from_session, [{
          role: 'assistant', body: receiptCardBody(handoff, '', message, status), kind: 'receipt',
          externalId: `local:receipt-${handoff.id}`,
          meta: {
            handoffId: handoff.id, targetKind: handoff.target_kind, targetLabel: handoff.target_label,
            targetSessionId: targetSessionId || undefined, targetAgentType: handoff.target_agent_type || undefined,
            status, error: message,
          },
        }]);
      }
    } finally {
      controllers.delete(handoff.id);
      emit({ reason: 'handoff-done', sessionId: handoff.from_session, handoffId: handoff.id });
    }
    return mw.getHandoff(handoff.id);
  }

  async function start(options = {}) {
    const { sourceSessionId, body, targets: selectedTargets = [] } = options;
    const text = String(body || '').trim();
    if (!sourceSessionId) throw new Fault(400, '缺少来源会话');
    if (!text) throw new Fault(400, '请先输入要交接给对方的任务内容');
    if (text.length > 8000) throw new Fault(400, '单次交接指令不能超过 8000 字');
    if (!Array.isArray(selectedTargets) || !selectedTargets.length) throw new Fault(400, '请至少选择一个 @ 交接目标');
    if (selectedTargets.length > 5) throw new Fault(400, '单次最多同时交接给 5 个目标');

    let sourceDetail;
    try { sourceDetail = mw.agentSession({ id: sourceSessionId }); } catch { throw new Fault(404, '来源会话不存在'); }
    const sourceSession = sourceDetail.session;
    const baseWorkdir = resolveWorkdir(sourceSession, options.workdir);
    const isolateWorktree = Boolean(options.isolateWorktree);
    let isolateRepoRoot = null;
    if (isolateWorktree) {
      isolateRepoRoot = findRepoRoot(baseWorkdir);
      if (!isolateRepoRoot) {
        const e = new Fault(400, `启用独立工作树失败：当前交接工作目录不在 Git 仓库内（${baseWorkdir}）`); e.code = 'not-git-repo'; throw e;
      }
      // 在任何交接记录落库前先做 caller 干净校验（untracked 也算脏），脏则直接拒绝不留半截记录
      committedHead(isolateRepoRoot);
    }
    const workdir = baseWorkdir;
    const docPaths = (Array.isArray(options.docPaths) ? options.docPaths : [])
      .map(s => String(s || '').trim()).filter(Boolean).slice(0, 20).map(s => s.length > 500 ? s.slice(0, 500) : s);
    const includeContext = options.includeContext !== false;
    const needReceipt = options.needReceipt !== false;
    const acceptTask = options.acceptTask !== false;
    const injectCli = Boolean(options.injectCli);
    const compressed = includeContext ? compressHistory(sourceDetail.messages, { budgetChars: 4500 }) : '';
    const excerpts = readDocExcerpts(docPaths, workdir, 6500);

    // 先完整解析并校验全部目标，确保任一目标不合法或同一智能体重复时零副作用返回 400
    const prepared = [];
    for (const target of selectedTargets) {
      const targetKind = ['session', 'new', 'a2a'].includes(target?.kind) ? target.kind : null;
      if (!targetKind) throw new Fault(400, '交接目标缺少有效 kind');
      let targetRef = String(target.ref || '').trim();
      let targetLabel = String(target.label || '').trim();
      let targetAgentType = target.agentType || null;
      let targetSessionId = target.sessionId || null;
      if (targetKind === 'session') {
        const s = await resolveTargetSession(target);
        if (s.id === sourceSession.id) throw new Fault(400, '不能交接给当前会话自身，可选择「新建会话」或外部 A2A 智能体');
        targetRef = s.id; targetSessionId = s.id; targetLabel = targetLabel || s.title; targetAgentType = s.agent_type;
      } else if (targetKind === 'new') {
        targetAgentType = targetAgentType === 'doubao' || String(target.ref || '').startsWith('new:doubao') ? 'doubao' : 'codex';
        targetRef = targetRef || `new:${targetAgentType}`;
        targetLabel = targetLabel || `新建 ${targetAgentType === 'doubao' ? '豆包' : 'Codex'} 会话`;
      } else if (targetKind === 'a2a') {
        if (!targetRef) throw new Fault(400, 'A2A 交接目标缺少地址');
        try { new URL(targetRef); } catch { throw new Fault(400, 'A2A 目标地址不是合法 URL'); }
        targetLabel = targetLabel || targetRef;
        targetAgentType = 'a2a';
      }
      prepared.push({ kind: targetKind, ref: targetRef, agentType: targetAgentType, targetKind, targetRef, targetLabel, targetAgentType, targetSessionId });
    }
    if (findDuplicateGroupKey(prepared)) {
      throw new Fault(400, '同一个智能体一次只能选择一个会话（或新建项）；可以选择多个不同智能体同时交接');
    }

    const jobs = [];
    const createdRows = [];
    for (const p of prepared) {
      const { targetKind, targetRef, targetLabel, targetAgentType, targetSessionId: preparedSessionId } = p;
      let targetSessionId = preparedSessionId;

      let handoff = mw.createHandoffRecord({
        fromSessionId: sourceSession.id, fromLabel: sourceSession.title,
        targetKind, targetRef, targetLabel, targetAgentType, targetSessionId,
        body: text, workdir: baseWorkdir, docPaths, includeContext, needReceipt, injectCli,
      });
      let wtInfo = null;
      if (isolateWorktree && targetKind !== 'a2a') {
        try {
          wtInfo = createTaskWorktree({ repoPath: isolateRepoRoot, feature: compact(text, 14) || '交接任务', tag: handoff.id, rootDir: worktreesRootDir });
          mw.updateHandoffRecord(handoff.id, { workdir: wtInfo.path });
          mw.setHandoffWorktreeInfo(handoff.id, wtInfo);
          handoff = mw.getHandoff(handoff.id);
        } catch (err) {
          mw.updateHandoffRecord(handoff.id, { status: 'failed', error: `创建独立工作树失败：${err?.message || err}` });
          throw err;
        }
      }
      const docMarkdown = buildDocMarkdown({ handoff, sourceSession, compressed: includeContext ? compressed : '', docPaths, excerpts, acceptTask });
      const docPath = join(ensureDir(), `${handoff.id}.md`);
      writeFileSync(docPath, docMarkdown, { mode: 0o600 });
      mw.updateHandoffRecord(handoff.id, { docPath });

      const docRefBlock = [
        `交接文档绝对路径（完整背景与文档摘录已写入此文件，可自行读取）：${docPath}`,
        `本次任务执行工作目录：${handoff.workdir || workdir}`,
        ...(wtInfo ? [`（已启用独立工作树隔离，请只在此目录内修改代码，不要改动原工作目录）`, `工作树分支：${wtInfo.branch}（基于提交 ${wtInfo.baseCommit.slice(0, 12)}）`] : [`源会话工作目录：${workdir}`]),
      ].join('\n');
      const inlineParts = acceptTask ? [HANDOFF_ACCEPT_TASK_PROMPT, text, docRefBlock] : [text, docRefBlock];
      if (includeContext && compressed) inlineParts.push('来源会话背景摘要：\n' + compressed.slice(0, 4200));
      if (docPaths.length) inlineParts.push('相关文档路径（相对路径基于上述工作目录解析）：\n' + docPaths.map(p => `- ${p}`).join('\n'));
      if (excerpts.length) {
        inlineParts.push('部分相关文档摘录：\n' + excerpts.map(e => `文件 ${e.path}：\n${e.excerpt.slice(0, 1800)}`).join('\n\n').slice(0, 5200));
      }
      if (needReceipt) inlineParts.push('请在最终回复中直接给出结果正文，你的回复将作为交接回执准确返回给发起会话。');
      const prompt = inlineParts.join('\n\n---\n\n');
      const boundedPrompt = prompt.length > 18500 ? prompt.slice(0, 18500) + '\n\n…（其余背景见交接文档文件）' : prompt;

      mw.appendSessionMessages(sourceSession.id, [{
        role: 'user', body: text, kind: 'handoff',
        externalId: `local:handoff-card-${handoff.id}`,
        meta: { handoffId: handoff.id, targetKind, targetRef, targetLabel, targetAgentType, fromSessionId: sourceSession.id, fromLabel: sourceSession.title, fromAgentType: sourceSession.agent_type, workdir: handoff.workdir || workdir, ...(wtInfo ? { worktree: wtInfo } : {}), docPaths, needReceipt, acceptTask, status: 'running' },
      }]);
      createdRows.push(mw.getHandoff(handoff.id));
      jobs.push(executeOne(mw.getHandoff(handoff.id), { prompt: boundedPrompt, docMarkdown }));
    }

    emit({ reason: 'handoff-start', sessionId: sourceSession.id });
    if (options.wait === true) await Promise.all(jobs);
    return { handoffs: createdRows };
  }

  function cancel({ id } = {}) {
    const key = String(id || '');
    const controller = controllers.get(key);
    if (controller) {
      controller.abort('已取消交接');
      return { canceled: true, id: key };
    }
    // 兜底：重启后残留的 running 记录没有活动控制器时直接落库取消状态
    try {
      const row = mw.getHandoff(key);
      if (row && row.status === 'running') {
        mw.updateHandoffRecord(key, { status: 'canceled', error: '已取消交接，本轮执行已中止' });
        emit({ reason: 'handoff-cancel', sessionId: row.from_session, handoffId: key });
        return { canceled: true, id: key };
      }
    } catch {}
    return { canceled: false, id: key };
  }

  async function retry({ id, wait = true } = {}) {
    const handoff = mw.getHandoff(String(id || ''));
    if (!handoff) throw new Fault(404, '交接记录不存在');
    if (handoff.status === 'running' && controllers.has(handoff.id)) throw new Fault(409, '该交接仍在执行中，无需重复重试');
    let acceptTask = false;
    try {
      const docPath = handoff.doc_path;
      if (docPath && existsSync(docPath)) acceptTask = readFileSync(docPath, 'utf8').slice(0, 4000).includes(HANDOFF_ACCEPT_TASK_DOC_LINE);
    } catch {}
    return start({
      sourceSessionId: handoff.from_session,
      body: handoff.body,
      targets: [{
        kind: handoff.target_kind, ref: handoff.target_ref, label: handoff.target_label,
        agentType: handoff.target_agent_type || undefined, sessionId: handoff.target_session || undefined,
      }],
      workdir: handoff.workdir || undefined,
      docPaths: handoff.doc_paths || [],
      includeContext: handoff.include_context !== false,
      needReceipt: handoff.need_receipt !== false,
      acceptTask,
      injectCli: Boolean(handoff.inject_cli),
      isolateWorktree: Boolean(mw.getHandoffWorktreeInfo?.(handoff.id)),
      wait,
    });
  }

  /**
   * A2A 服务端收到外部 message/send 时的本地执行入口。
   */
  async function executeInboundTask({ text, metadata = {}, signal } = {}) {
    const body = String(text || '').trim();
    if (!body) throw new Fault(400, 'A2A 任务内容为空');
    const sid = metadata.sessionId || metadata.session_id;
    if (sid) {
      const detail = mw.agentSession({ id: String(sid) });
      if (!CHATABLE.has(detail.session.agent_type)) throw new Fault(400, '目标会话类型不支持直接对话');
      const res = await agentChat.sendMessage({ id: detail.session.id, body: body.slice(0, 20000), signal });
      return { reply: res.reply, sessionId: detail.session.id };
    }
    const agentType = metadata.agentType === 'doubao' ? 'doubao' : 'codex';
    const res = await agentChat.sendNewSessionTurn({ agentType, body: body.slice(0, 20000), title: compact(body, 30), signal });
    return { reply: res.reply, sessionId: res.sessionId };
  }

  return {
    targets, start, cancel, retry, list: ({ sessionId, limit } = {}) => mw.listHandoffs({ sessionId, limit }),
    executeInboundTask, compressHistory, worktreeDetail, cleanupWorktree,
  };
}
