import { createAcpClient, acpRpcErrorMessage } from './acp-client.mjs';

export { acpRpcErrorMessage };

/** 将 Hub 内部豆包权限配置（或已是 ACP 模式）映射为 ACP modeId。 */
export function doubaoAcpModeFor(permissionMode) {
  const raw = String(permissionMode || 'always_allow').trim();
  const byInternal = { ask_always: 'default', ask_risky: 'auto', always_allow: 'bypass_permissions' };
  if (byInternal[raw]) return byInternal[raw];
  if (['default', 'auto', 'plan', 'bypass_permissions'].includes(raw)) return raw;
  return 'bypass_permissions';
}

export function doubaoPermissionLevelFor(permissionMode) {
  const raw = String(permissionMode || 'always_allow').trim();
  const byAcp = { default: 'ask_always', auto: 'ask_risky', bypass_permissions: 'always_allow', plan: 'ask_always' };
  if (byAcp[raw]) return byAcp[raw];
  if (['ask_always', 'ask_risky', 'always_allow'].includes(raw)) return raw;
  return 'always_allow';
}

/**
 * 豆包 ACP 客户端：协议实现已抽到通用 `acp-client.mjs`，这里固定豆包文案与默认启动参数。
 * 单个 `doubao acp serve` 子进程的 JSON-RPC（stdio 换行分隔）客户端（ACP v1）。
 */
export function createDoubaoAcpClient({
  bin,
  env = process.env,
  cwd,
  args = ['acp', 'serve'],
  handshakeTimeoutMs,
  spawnImpl,
}) {
  return createAcpClient({
    bin,
    env,
    cwd,
    args,
    agentLabel: '豆包',
    ...(handshakeTimeoutMs ? { handshakeTimeoutMs } : {}),
    ...(spawnImpl ? { spawnImpl } : {}),
  });
}
