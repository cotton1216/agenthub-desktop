// WP / 任务状态机纯函数模块（零依赖，Node 后端与浏览器 UI 共用）
// 借鉴 Antumi 的纪律：迁移规则只在单一模块定义，UI 与 handler 都调用它，禁止各自手写状态判断。
// 注意：所有实现均为本项目自研重写，不复制第三方代码。

export const WP_STATES = Object.freeze(['planned', 'active', 'handoff', 'review', 'done']);

export const WP_ACTION_META = Object.freeze({
  assign: { nextState: 'active', noteRequired: false },
  offer: { nextState: 'handoff', noteRequired: true },
  accept: { nextState: 'active', noteRequired: false },
  return: { nextState: 'active', noteRequired: true },
  submit: { nextState: 'review', noteRequired: true },
  approve: { nextState: 'done', noteRequired: true },
  rework: { nextState: 'active', noteRequired: true },
});

const isManagerKind = kind => kind === 'master' || kind === 'dispatcher' || kind === undefined || kind === null;

/**
 * 纯函数：判断在指定 actor 与目标下，WP 是否允许执行某个 action。
 * ctx: { actorId, canManage, targetId, note, checkTarget = false, checkNote = false, revisionMatch = true }
 */
export function wpActionCheck(task, action, ctx = {}) {
  const meta = WP_ACTION_META[action];
  const fail = reason => ({ ok: false, action, reason, nextState: null, noteRequired: Boolean(meta?.noteRequired) });
  if (!task || !meta) return fail('unknown-action');
  if (ctx.revisionMatch === false) return fail('revision-mismatch');
  const actorId = ctx.actorId;
  if (!actorId) return fail('missing-actor');
  const canManage = ctx.canManage !== undefined ? Boolean(ctx.canManage) : isManagerKind(ctx.actorKind);
  const targetProvided = ctx.targetId !== undefined && ctx.targetId !== null;

  let allowed = false;
  switch (action) {
    case 'assign':
      allowed = canManage && task.state === 'planned';
      if (allowed && (ctx.checkTarget || targetProvided)) allowed = Boolean(ctx.targetId);
      break;
    case 'offer':
      allowed = task.owner === actorId && task.state === 'active';
      if (allowed && (ctx.checkTarget || targetProvided)) allowed = Boolean(ctx.targetId) && ctx.targetId !== task.owner;
      break;
    case 'accept':
    case 'return':
      allowed = task.state === 'handoff' && task.target === actorId;
      break;
    case 'submit':
      allowed = task.state === 'active' && task.owner === actorId;
      break;
    case 'approve':
    case 'rework':
      allowed = task.state === 'review' && canManage && task.manager === actorId;
      break;
    default:
      allowed = false;
  }
  if (!allowed) return fail('not-allowed');
  if (meta.noteRequired && ctx.checkNote && !String(ctx.note || '').trim()) return fail('note-required');
  return { ok: true, action, nextState: meta.nextState, noteRequired: meta.noteRequired, reason: '' };
}

/** Antumi 风格命名：canMove 返回布尔值 */
export function canMove(task, action, ctx = {}) {
  return wpActionCheck(task, action, ctx).ok;
}

/** WP 是否处于可启动派发状态 */
export function canStart(task) {
  return Boolean(task && task.state === 'planned');
}

/** 返回当前给定 actor 视角下允许手动执行的动作列表 */
export function manualMoves(task, ctx = {}) {
  return Object.keys(WP_ACTION_META).filter(action => canMove(task, action, ctx));
}

/**
 * 供桌面 plan.mjs 使用的“当前页面可展示动作清单”（把各角色候选 actor 传进来一次性算好）。
 * roles: { managerId, managerCanManage, ownerId, targetId, firstOfferTargetId, hasManager, hasOtherSession }
 */
export function wpUiActionPlan(task, roles = {}) {
  const { managerId, managerCanManage = false, ownerId, targetId, firstOfferTargetId, hasManager = false, hasOtherSession = false } = roles;
  const plan = [];
  if (canStart(task) && hasManager) plan.push('assign');
  if (canMove(task, 'offer', { actorId: ownerId, targetId: firstOfferTargetId, checkTarget: true }) && hasOtherSession) plan.push('offer');
  if (canMove(task, 'submit', { actorId: ownerId })) plan.push('submit');
  if (canMove(task, 'accept', { actorId: targetId })) plan.push('accept');
  if (canMove(task, 'return', { actorId: targetId })) plan.push('return');
  if (canMove(task, 'approve', { actorId: managerId, canManage: managerCanManage }) && canMove(task, 'rework', { actorId: managerId, canManage: managerCanManage })) {
    plan.push('approve', 'rework');
  }
  return plan;
}
