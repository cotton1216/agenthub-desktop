import { renderMarkdownMessage } from './markdown-preview.mjs';

/**
 * Codex 自动规划（automation / heartbeat）消息展示格式化：
 * - user 侧 <external_automation_run><heartbeat>…<instructions>…</instructions></heartbeat></external_automation_run>
 *   → 提取 instructions 正文 + 「自动规划指令」标签，隐藏外壳 XML 与 automation_id。
 * - assistant 侧纯 <heartbeat>…<decision>…</decision><message>…</message></heartbeat>
 *   → 「自动规划」标签 + 决策状态胶囊（DONT_NOTIFY→静默，NOTIFY→需通知）+ message 正文。
 * - assistant 正文 + 末尾 <heartbeat> 块 → 正文照常 Markdown，末尾块变成分隔线下方的紧凑「规划结论」行。
 * 仅改展示层，不改数据库 body；严格匹配整段外壳或独立行首末尾块并避开 fenced code，防误伤普通聊天。
 */

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function tagValue(inner, tag) {
  const m = String(inner || '').match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

function decisionView(decision) {
  const raw = String(decision || '').trim();
  const upper = raw.toUpperCase();
  if (upper === 'DONT_NOTIFY') return { label: '静默', cls: 'is-silent', title: 'DONT_NOTIFY（后台已执行，不通知）' };
  if (upper === 'NOTIFY') return { label: '需通知', cls: 'is-notify', title: 'NOTIFY（需要用户关注）' };
  return { label: escapeHtml(raw || '已记录'), cls: 'is-other', title: escapeHtml(raw) };
}

function isInsideCodeFence(textBefore) {
  const fences = String(textBefore || '').match(/^[ \t]*```/gm);
  return Boolean(fences && fences.length % 2 === 1);
}

/**
 * @returns {null | { kind: 'instruction', instructions: string } | { kind: 'heartbeat', before: string, decision: string, message: string }}
 */
export function parseAutomationMessage(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  if (raw.startsWith('<external_automation_run>') && raw.endsWith('</external_automation_run>')) {
    const inner = raw.slice('<external_automation_run>'.length, -'</external_automation_run>'.length);
    const instructions = tagValue(inner, 'instructions');
    if (instructions) return { kind: 'instruction', instructions };
    return null;
  }

  // assistant 纯心跳块，或正文末尾独立行首的 <heartbeat> 块（必须含 decision 与 message 才视为规划回执）
  if (!raw.includes('<heartbeat>') || !raw.endsWith('</heartbeat>')) return null;
  const re = /<heartbeat>([\s\S]*?)<\/heartbeat>/g;
  let m;
  let found = null;
  while ((m = re.exec(raw)) !== null) {
    const linePrefix = raw.slice(raw.lastIndexOf('\n', m.index - 1) + 1, m.index);
    if (linePrefix.trim() !== '') continue;
    if (raw.slice(m.index + m[0].length).trim() !== '') continue;
    if (isInsideCodeFence(raw.slice(0, m.index))) continue;
    const decision = tagValue(m[1], 'decision');
    const message = tagValue(m[1], 'message');
    if (!decision || !message) continue;
    found = { before: raw.slice(0, m.index).trim(), decision, message };
  }
  if (found) return { kind: 'heartbeat', ...found };
  return null;
}

export function isAutomationMessage(input) {
  return Boolean(parseAutomationMessage(input));
}

export function renderMessageHtml(input) {
  const parsed = parseAutomationMessage(input);
  if (!parsed) return renderMarkdownMessage(typeof input === 'string' ? input : '');

  if (parsed.kind === 'instruction') {
    return `<div class="ah-auto ah-auto-instruction"><div class="ah-auto-head"><span class="ah-auto-title">自动规划指令</span></div><div class="ah-auto-content">${renderMarkdownMessage(parsed.instructions)}</div></div>`;
  }

  const dv = decisionView(parsed.decision);
  const headHtml = `<div class="ah-auto-head"><span class="ah-auto-title">自动规划</span><span class="ah-auto-pill ${dv.cls}" title="${escapeHtml(dv.title)}">${dv.label}</span></div>`;
  const blockHtml = `<div class="ah-auto ah-auto-result">${headHtml}<div class="ah-auto-content">${renderMarkdownMessage(parsed.message)}</div></div>`;
  if (!parsed.before) return blockHtml;
  return `${renderMarkdownMessage(parsed.before)}<div class="ah-auto ah-auto-foot">${blockHtml}</div>`;
}
