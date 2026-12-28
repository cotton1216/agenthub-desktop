// 纯函数模块：无 Node 内置依赖，可同时被后端 src/agent-handoff.mjs 与前端 handoff-composer 引用。

// 同一分组代表「同一个智能体」：同类型智能体（codex / doubao / ruyi）或同一外部 A2A 地址，最多同时选择 1 个目标。
export function handoffGroupKey(target) {
  if (!target || typeof target !== 'object') return '';
  if (target.kind === 'a2a') return 'a2a:' + String(target.ref || target.url || '').trim().toLowerCase();
  const type = String(target.agentType || target.agent_type || '').trim();
  if (type) return 'type:' + type;
  if (target.kind === 'new') {
    const ref = String(target.ref || '');
    if (ref.startsWith('new:')) return 'type:' + ref.slice(4);
  }
  return '';
}

// 将选中目标规范到「每个智能体分组只保留最后一次选择」，供后端校验兜底使用。
export function findDuplicateGroupKey(targets) {
  const seen = new Set();
  for (const t of Array.isArray(targets) ? targets : []) {
    const key = handoffGroupKey(t);
    if (!key) continue;
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return '';
}

export const HANDOFF_ACCEPT_TASK_PROMPT = '【默认接受任务】请直接默认接受本次交接任务并立即开始执行，无需先回复“收到/确认/好的”或等待二次授权；充分使用当前工作目录、工具与交接文档中的上下文推进任务，除非遇到确实无法自行解决的权限或环境阻塞。';

export const HANDOFF_ACCEPT_TASK_DOC_LINE = '默认接受本任务并立即执行（无需先回复确认或等待二次授权）';
