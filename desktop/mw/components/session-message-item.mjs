import { make, btn } from '../dom.mjs';
import { renderRichText } from './rich-text.mjs';
import { renderMessageImages, hydrateMarkdownImages, hydratePathImages } from './message-images.mjs';
import { extractImagePaths } from './session-image-paths.mjs';
import { typePill, labelPill } from './agent-type-pill.mjs';

const STATUS_TEXT = { running: '运行中', completed: '已完成', failed: '失败', canceled: '已取消', interrupted: '已打断' };

function messageContent(message, session) {
  const meta = message.meta || {};
  // 仅影响界面显示：去掉 Codex 附件占位空标签 <image ...></image>，数据库 body 与去重/搜索键保持不变
  const text = String(message.body || '').replace(/<image\b[^>]*>\s*<\/image>/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const wrap = make('div', '', 'mw-message-content');
  if (Array.isArray(meta.blocks)) {
    const reasoning = meta.blocks.filter(b => b?.type === 'reasoning' && b.text).map(b => b.text).join('\n\n').trim();
    if (reasoning) {
      const det = make('details', '', 'mw-agent-reasoning-details');
      const sum = make('summary', `思考摘要（${reasoning.length} 字）`);
      det.append(sum, renderRichText(reasoning, 'mw-agent-reasoning-body'));
      wrap.append(det);
    }
  }
  const gallery = renderMessageImages(meta.images, session?.id || '', wrap);
  if (gallery) wrap.append(gallery);
  if (text) {
    const body = renderRichText(text, 'mw-agent-message-body');
    hydrateMarkdownImages(body, session?.id || '');
    wrap.append(body);
  }
  hydratePathImages(wrap, extractImagePaths(String(message.body || '')), session?.id || '', gallery);
  return wrap;
}

function statusBadge(status) {
  const s = status || 'running';
  const cls = ['completed', 'failed', 'canceled', 'interrupted'].includes(s) ? s : 'running';
  return make('span', STATUS_TEXT[s] || s, `mw-agent-status-badge is-${cls}`);
}

function renderStepsDetails(steps) {
  const details = make('details', '', 'mw-agent-steps-details');
  const summary = make('summary', `执行过程记录（${steps.length} 项）`);
  details.append(summary);
  const list = make('ul', '', 'mw-agent-steps-list');
  for (const step of steps.slice(-30)) {
    const li = make('li', '', `is-${step.status || 'done'}`);
    const title = step.name ? `[${step.name}] ${step.title || ''}` : (step.title || '');
    li.append(make('span', title, 'mw-agent-step-title'));
    if (step.detail) li.append(make('span', step.detail, 'mw-agent-step-detail'));
    list.append(li);
  }
  details.append(list);
  return details;
}

function actionLink(text, cls, onClick) {
  const el = make('span', text, 'mw-agent-action-btn ' + cls);
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); onClick?.(); });
  el.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onClick?.(); } });
  return el;
}

function jumpLink(text, cls, onClick) {
  const el = make('span', text, cls);
  el.setAttribute('role', 'button');
  el.setAttribute('tabindex', '0');
  el.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); onClick?.(); });
  el.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onClick?.(); } });
  return el;
}

export function renderSessionMessage({ message, session, typeLabel, fmtTime, handoffMap, onOpenSession, onCancelHandoff, onRetryHandoff, onWorktreeDetail }) {
  const kind = message.kind || 'chat';
  const meta = message.meta || {};
  const item = make('li', '', `mw-agent-message is-${message.role} is-kind-${kind}`);
  item.dataset.messageKind = kind;
  const metaLine = make('div', '', 'mw-agent-message-head');

  if (kind === 'handoff-in') {
    // 目标会话里收到的交接指令：明确标出「交接自 <来源智能体> · <来源会话>」，可点击跳回来源会话
    const originAgentType = meta.fromAgentType || '';
    if (originAgentType) metaLine.append(typePill(originAgentType));
    else metaLine.append(labelPill('交接', 'handoff'));
    metaLine.append(make('span', '交接自', 'mw-agent-source-verb'));
    const fromTitle = meta.fromLabel || '来源会话';
    const fromSessionId = meta.fromSessionId || '';
    if (fromSessionId && onOpenSession) {
      const link = jumpLink(`「${fromTitle}」`, 'mw-agent-source-title is-link', () => onOpenSession(fromSessionId));
      link.title = `来自会话：${fromTitle}（点击打开来源会话）`;
      metaLine.append(link);
    } else {
      metaLine.append(make('span', `「${fromTitle}」`, 'mw-agent-source-title'));
    }
    if (message.at) metaLine.append(make('time', fmtTime(message.at)));
    const fullText = String(message.body || '').trim();
    const collapsible = fullText.length > 360;
    const bodyHost = make('div', '', 'mw-agent-handoff-in-body');
    let collapsed = collapsible;
    const renderOriginBody = () => {
      const text = collapsed
        ? fullText.slice(0, 320).replace(/\s+\S*$/, '') + ' …'
        : fullText;
      bodyHost.replaceChildren(messageContent({ ...message, body: text }, session));
      bodyHost.classList.toggle('is-collapsed', collapsed);
    };
    renderOriginBody();
    item.append(metaLine, bodyHost);
    if (collapsible) {
      const toggle = jumpLink('', 'mw-agent-handoff-in-toggle', () => {
        collapsed = !collapsed;
        toggle.textContent = collapsed ? `展开全部（${fullText.length} 字）` : '收起';
        toggle.setAttribute('aria-expanded', String(!collapsed));
        renderOriginBody();
      });
      toggle.textContent = `展开全部（${fullText.length} 字）`;
      toggle.setAttribute('aria-expanded', 'false');
      item.append(toggle);
    }
    return item;
  }

  if (kind === 'handoff') {
    item.classList.add('is-card');
    metaLine.append(labelPill('交接', 'handoff'), make('span', '发送至', 'mw-agent-source-verb'), make('strong', meta.targetLabel || '目标智能体', 'mw-agent-message-subject'));
    metaLine.append(statusBadge(handoffMap?.get(meta.handoffId)?.status || meta.status || 'running'));
    if (message.at) metaLine.append(make('time', fmtTime(message.at)));
    item.append(metaLine, messageContent(message, session));
    const handoffRow = handoffMap?.get(meta.handoffId);
    const foot = make('div', '', 'mw-agent-handoff-card-foot');
    const docPath = handoffRow?.doc_path || '';
    if (docPath) {
      const docLabel = make('span', '交接文档：' + docPath, 'mw-agent-handoff-docpath');
      docLabel.title = docPath;
      foot.append(docLabel);
    }
    const targetSessionId = handoffRow?.target_session || meta.targetSessionId || (meta.targetKind === 'session' ? meta.targetRef : '');
    if (targetSessionId && onOpenSession) {
      const jump = make('span', '查看目标会话', 'mw-agent-jump-target-btn');
      jump.setAttribute('role', 'button');
      jump.setAttribute('tabindex', '0');
      jump.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); onOpenSession(targetSessionId); });
      jump.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpenSession(targetSessionId); } });
      foot.append(jump);
    }
    const hId = handoffRow?.id || meta.handoffId;
    const hStatus = handoffRow?.status || meta.status || 'running';
    if (hId && hStatus === 'running' && onCancelHandoff) {
      foot.append(actionLink('取消交接', 'mw-agent-cancel-handoff-btn', () => onCancelHandoff(hId)));
    }
    if (hId && (hStatus === 'failed' || hStatus === 'canceled') && onRetryHandoff) {
      foot.append(actionLink('重试交接', 'mw-agent-retry-handoff-btn', () => onRetryHandoff(hId)));
    }
    if (meta.worktree && onWorktreeDetail && hId) {
      foot.append(actionLink('🌿 工作树与变更', 'mw-agent-worktree-btn', () => onWorktreeDetail(hId)));
    }
    if (foot.children.length) item.append(foot);
    return item;
  }

  if (kind === 'receipt') {
    item.classList.add('is-card');
    metaLine.append(labelPill('回执', 'receipt'), make('span', '来自', 'mw-agent-source-verb'));
    const receiptTitle = meta.targetLabel || '交接回执';
    const receiptSessionId = meta.targetSessionId || (meta.targetKind === 'session' ? meta.targetRef : '');
    if (receiptSessionId && onOpenSession) {
      const link = jumpLink(`「${receiptTitle}」`, 'mw-agent-message-subject mw-agent-source-title is-link', () => onOpenSession(receiptSessionId));
      link.title = `回执来自会话：${receiptTitle}（点击打开来源会话）`;
      metaLine.append(link);
    } else {
      metaLine.append(make('strong', `「${receiptTitle}」`, 'mw-agent-message-subject'));
    }
    metaLine.append(statusBadge(meta.status || 'completed'));
    if (message.at) metaLine.append(make('time', fmtTime(message.at)));
    item.append(metaLine, messageContent(message, session));
    if (meta.worktree && onWorktreeDetail && meta.handoffId) {
      const wtFoot = make('div', '', 'mw-agent-handoff-card-foot');
      wtFoot.append(actionLink('🌿 工作树与变更', 'mw-agent-worktree-btn', () => onWorktreeDetail(meta.handoffId)));
      item.append(wtFoot);
    }
    if (meta.handoffId && (meta.status === 'failed' || meta.status === 'canceled') && onRetryHandoff) {
      const foot = make('div', '', 'mw-agent-handoff-card-foot');
      foot.append(actionLink('重试交接', 'mw-agent-retry-handoff-btn', () => onRetryHandoff(meta.handoffId)));
      item.append(foot);
    }
    return item;
  }

  if (kind === 'progress' || meta.status === 'running') {
    item.classList.add('is-progress');
    metaLine.append(typePill(session.agent_type), make('strong', '实时执行中', 'mw-agent-message-subject'));
    metaLine.append(statusBadge('running'));
    if (message.at) metaLine.append(make('time', fmtTime(message.at)));
    item.append(metaLine, messageContent(message, session));
    return item;
  }

  metaLine.append(message.role === 'user' ? labelPill('用户', 'user') : typePill(session.agent_type));
  if (meta.forked) {
    const forkPill = make('span', meta.ephemeralFork ? '临时分支代执行' : '分支代执行', 'mw-fork-pill');
    forkPill.title = meta.ephemeralFork
      ? '原会话正被 Codex 桌面端占用写锁，已在不显示于 Codex 侧边栏的临时分支代执行，回复已回写本会话'
      : '原会话正被 Codex 桌面端占用写锁，已在带完整上下文的分支代执行并回写本会话';
    metaLine.append(forkPill);
  }
  if (message.meta?.status && ['interrupted', 'failed'].includes(message.meta.status)) metaLine.append(statusBadge(message.meta.status));
  if (message.at) metaLine.append(make('time', fmtTime(message.at)));
  item.append(metaLine, messageContent(message, session));
  if (Array.isArray(meta.steps) && meta.steps.length) item.append(renderStepsDetails(meta.steps));
  return item;
}

export function renderToolBlock(tb) {
  const isCall = tb.blockType === 'tool-call';
  const li = make('li', '', 'mw-agent-message mw-agent-tool-item' + (tb.isError ? ' is-error' : ''));
  const det = make('details', '', 'mw-agent-tool-details');
  const summary = make('summary');
  summary.append(
    make('span', isCall ? '工具调用' : '工具结果', 'mw-agent-tool-tag' + (tb.isError ? ' is-error' : '')),
    make('strong', tb.name || (isCall ? 'tool' : '输出'), 'mw-agent-tool-name'),
    make('span', String(tb.content || '').replace(/\s+/g, ' ').slice(0, 90), 'mw-agent-tool-peek'),
  );
  const pre = make('pre', tb.content || (isCall ? '(无参数)' : '(无输出)'), 'mw-agent-tool-code');
  det.append(summary, pre);
  li.append(det);
  return li;
}

export function hasRunningTurn(messages, sendingFor, sessionId) {
  if (sendingFor && sendingFor === sessionId) return true;
  return (Array.isArray(messages) ? messages : []).some(m => m.kind === 'progress' && m.meta?.status === 'running');
}
