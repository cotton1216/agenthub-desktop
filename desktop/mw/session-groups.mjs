// Agent 会话列表分组纯函数：智能体类型 -> 项目/工作目录 两级。
//
// 顺序契约（重要）：分组严格跟随入参顺序，用「首次出现」建组，不另外按时间重排。
// 后端 mwAgentSessions 已按 pinned DESC, updated_at DESC, id DESC 返回，因此组顺序
// 等价于「按组内最靠前（置顶/最新）会话排序」，且分组后 DOM 第一个 .mw-agent-session-row
// 仍是当前排序的第一条，避免破坏置顶优先与烟测的首行断言。

export const NO_PROJECT_KEY = '__no_cwd__';

export function agentTypeOf(session) {
  return session?.agent_type || 'codex';
}

export function projectKeyOf(session) {
  const cwd = typeof session?.cwd === 'string' ? session.cwd.trim() : '';
  return cwd ? `cwd:${cwd}` : NO_PROJECT_KEY;
}

export function projectLabelOf(session) {
  const cwd = typeof session?.cwd === 'string' ? session.cwd.trim() : '';
  if (!cwd) return '未记录工作目录';
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || cwd;
}

function bucketProjects(sessions, agentType) {
  const map = new Map();
  for (const session of sessions) {
    const projectKey = projectKeyOf(session);
    const key = `project:${agentType}:${projectKey}`;
    let group = map.get(key);
    if (!group) {
      const cwd = typeof session.cwd === 'string' ? session.cwd.trim() : '';
      group = {
        type: 'project',
        key,
        agentType,
        projectKey,
        label: projectLabelOf(session),
        path: cwd,
        sessions: [],
      };
      map.set(key, group);
    }
    group.sessions.push(session);
  }
  const groups = [...map.values()];
  for (const group of groups) group.count = group.sessions.length;
  return groups;
}

/**
 * 把扁平会话列表组装成「智能体组 -> 项目组」树。
 * @param {Array<object>} sessions 已按置顶/更新时间排序的可见会话
 * @param {{typeLabel?: (type:string)=>string}} [options]
 * @returns {Array<{type:'agent',key,agentType,label,count,sessions,projects:Array}>}
 */
export function buildAgentGroups(sessions, { typeLabel = value => value } = {}) {
  const list = Array.isArray(sessions) ? sessions.filter(Boolean) : [];
  if (!list.length) return [];

  const agentMap = new Map();
  for (const session of list) {
    const agentType = agentTypeOf(session);
    let group = agentMap.get(agentType);
    if (!group) {
      group = {
        type: 'agent',
        key: `agent:${agentType}`,
        agentType,
        label: typeLabel(agentType),
        sessions: [],
      };
      agentMap.set(agentType, group);
    }
    group.sessions.push(session);
  }

  const agents = [...agentMap.values()];
  for (const agent of agents) {
    agent.projects = bucketProjects(agent.sessions, agent.agentType);
    agent.count = agent.sessions.length;
  }
  return agents;
}

/** 单类型 Tab 下不显示智能体层，直接把各智能体组里的项目组平铺出来。 */
export function flattenProjectGroups(agentGroups) {
  const out = [];
  for (const agent of Array.isArray(agentGroups) ? agentGroups : []) {
    if (agent?.type === 'agent' && Array.isArray(agent.projects)) out.push(...agent.projects);
  }
  return out;
}
