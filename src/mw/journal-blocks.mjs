/**
 * 借鉴 Orca NativeChatBlock 的统一 Journal 内容块模型（纯 JSON 可序列化）。
 * 支持的块类型：
 *   text        { type:'text', text }
 *   reasoning   { type:'reasoning', text }
 *   tool-call   { type:'tool-call', callId?, name, input }
 *   tool-result { type:'tool-result', callId?, name?, output, isError? }
 *   image       { type:'image', ... }（保留 Hub 现有图片对象字段）
 * 说明：聊天主表 mw_agent_message 的 body 只存人类可读聊天正文；工具调用块存旁表 mw_agent_tool_block，
 *       避免工具输出污染消息条数、列表 preview 与正文搜索索引（与 Orca 一致：Tool output is not indexed）。
 */
export const JOURNAL_BLOCK_TYPES = new Set(['text', 'reasoning', 'tool-call', 'tool-result', 'image']);

const MAX_TEXT_CHARS = 20000;
const MAX_REASONING_CHARS = 12000;
const MAX_TOOL_INPUT_CHARS = 2000;
const MAX_TOOL_OUTPUT_CHARS = 4000;
const MAX_BLOCKS_PER_MESSAGE = 40;

/** 轻量密钥脱敏（与 codex-sessions redactSecrets 核心规则一致，独立实现避免循环依赖） */
export function redactBlockSecrets(input) {
  return String(input ?? '')
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, '[已隐藏]')
    .replace(/(Bearer\s+)([A-Za-z0-9._~-]{12,})/gi, '$1[已隐藏]')
    .replace(/((?:api[_-]?key|access[_-]?token|secret|password|authorization)\s*[:=]\s*["']?)([^\s"']{12,})/gi, '$1[已隐藏]');
}

export function clipBlockText(text, maxChars) {
  const value = redactBlockSecrets(text);
  return value.length > maxChars ? value.slice(0, maxChars) + '\n…（已截断）' : value;
}

/** 将工具参数/输出（字符串、content block 数组、嵌套对象）统一转为可读纯文本 */
export function toolValueToText(value, maxChars = MAX_TOOL_OUTPUT_CHARS) {
  if (value === null || value === undefined) return '';
  let raw = '';
  if (typeof value === 'string') raw = value;
  else if (Array.isArray(value)) {
    const texts = value.map(item => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object' && typeof item.text === 'string') return item.text;
      if (item && typeof item === 'object' && typeof item.content === 'string') return item.content;
      try { return JSON.stringify(item); } catch { return String(item); }
    });
    raw = texts.filter(Boolean).join('\n');
  } else if (typeof value === 'object') {
    if (typeof value.output === 'string' || Array.isArray(value.output)) raw = toolValueToText(value.output, maxChars * 2);
    else if (typeof value.content === 'string' || Array.isArray(value.content)) raw = toolValueToText(value.content, maxChars * 2);
    else if (typeof value.text === 'string') raw = value.text;
    else { try { raw = JSON.stringify(value); } catch { raw = String(value); } }
  } else raw = String(value);
  return clipBlockText(raw, maxChars);
}

export function sanitizeJournalBlocks(rawBlocks, { max = MAX_BLOCKS_PER_MESSAGE } = {}) {
  if (!Array.isArray(rawBlocks)) return [];
  const out = [];
  for (const raw of rawBlocks) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.type === 'text') {
      const text = clipBlockText(String(raw.text || '').trim(), MAX_TEXT_CHARS);
      if (text) out.push({ type: 'text', text });
    } else if (raw.type === 'reasoning') {
      const text = clipBlockText(String(raw.text || '').trim(), MAX_REASONING_CHARS);
      if (text) out.push({ type: 'reasoning', text });
    } else if (raw.type === 'tool-call') {
      const name = String(raw.name || 'tool').slice(0, 120);
      const input = toolValueToText(raw.input, MAX_TOOL_INPUT_CHARS);
      out.push({
        type: 'tool-call', name, input,
        ...(raw.callId ? { callId: String(raw.callId).slice(0, 200) } : {}),
      });
    } else if (raw.type === 'tool-result') {
      const output = toolValueToText(raw.output, MAX_TOOL_OUTPUT_CHARS);
      const isError = Boolean(raw.isError);
      if (!output && !isError) continue;
      out.push({
        type: 'tool-result', output, isError,
        ...(raw.name ? { name: String(raw.name).slice(0, 120) } : {}),
        ...(raw.callId ? { callId: String(raw.callId).slice(0, 200) } : {}),
      });
    } else if (raw.type === 'image') {
      const copy = { type: 'image' };
      for (const k of ['src', 'url', 'path', 'file', 'alt', 'name', 'kind']) {
        if (typeof raw[k] === 'string' && raw[k]) copy[k] = raw[k].slice(0, 1000);
      }
      if (Object.keys(copy).length > 1) out.push(copy);
    }
    if (out.length >= max) break;
  }
  return out;
}

/** 为聊天消息生成带 blocks 的 meta：reasoning 摘要放前，text 正文放后；保留 images/status 等原有 meta 字段 */
export function withChatBlocks(existingMeta, { text = '', reasoning = '' } = {}) {
  const meta = existingMeta && typeof existingMeta === 'object' ? { ...existingMeta } : {};
  const blocks = [];
  if (reasoning && String(reasoning).trim()) blocks.push({ type: 'reasoning', text: String(reasoning) });
  if (text && String(text).trim()) blocks.push({ type: 'text', text: String(text) });
  const clean = sanitizeJournalBlocks(blocks);
  if (clean.length) meta.blocks = clean;
  else delete meta.blocks;
  return Object.keys(meta).length ? meta : null;
}

/** 把 Codex reasoning.summary 数组提取为纯文本摘要 */
export function reasoningSummaryText(summary) {
  if (typeof summary === 'string') return summary.trim();
  if (!Array.isArray(summary)) return '';
  return summary.map(item => {
    if (typeof item === 'string') return item;
    if (item && typeof item.text === 'string') return item.text;
    return '';
  }).filter(Boolean).join('\n').trim();
}
