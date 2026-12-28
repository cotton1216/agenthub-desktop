/**
 * Compere 环境变量兼容层（品牌改名 AgentHub → Compere 的迁移期垫片）。
 *
 * 约定：
 * - 新前缀 `COMPERE_*` 优先；
 * - 旧前缀 `AGENTHUB_*` 继续作为兼容回退，行为与原读取完全一致（含显式空串）；
 * - 调用方传入的 name 可以写旧名（如 `'AGENTHUB_HOME'`），也可以只写裸名（`'HOME'`）。
 *
 * 迁移期结束后删除旧前缀回退即可，业务代码不用再动。
 */

export const ENV_PREFIX = 'COMPERE_';
export const LEGACY_ENV_PREFIX = 'AGENTHUB_';

function bareName(name) {
  const key = String(name || '');
  if (key.startsWith(ENV_PREFIX)) return key.slice(ENV_PREFIX.length);
  if (key.startsWith(LEGACY_ENV_PREFIX)) return key.slice(LEGACY_ENV_PREFIX.length);
  return key;
}

/** 读取环境变量：COMPERE_<NAME> 优先，未定义时回退 AGENTHUB_<NAME>。 */
export function hubEnv(name, env = process.env) {
  if (!env) return undefined;
  const bare = bareName(name);
  const next = env[ENV_PREFIX + bare];
  if (next !== undefined) return next;
  return env[LEGACY_ENV_PREFIX + bare];
}

/** 对外提示用的新变量名（把旧名翻成 COMPERE_*）。 */
export function hubEnvName(name) {
  return ENV_PREFIX + bareName(name);
}