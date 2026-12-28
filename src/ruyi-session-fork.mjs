import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Fault } from './store.mjs';
import { hubEnv } from './env-compat.mjs';

/**
 * 如意内核会话 fork 构建器：
 * 通过 dsh 官方导出的 JsonlSessionPersistence（只读打开原会话，不触碰桌面 flock 写锁）
 * 与官方 buildForkSeed 构造带 `session/end-seed` 继承结束标记的合法种子，
 * 由内核 create 写入一个全新的独立会话文件，供 ACP session/resume 恢复并代执行本轮消息。
 * 全程只调用官方读写 API 与格式校验，绝不手拼 zstd/jsonl 字节或绕过写锁写原会话。
 */
const moduleCache = new Map();

function resolveScopeDir({ env = process.env, entryPath = '' } = {}) {
  const override = String(hubEnv('AGENTHUB_RUYI_DSH_SCOPE_DIR', env) || '').trim();
  if (override && fs.existsSync(override)) return override;
  if (entryPath) {
    // entry 形如 .../@deepseek-ai/dsh/lib/bin.js，向上两级是 @deepseek-ai scope 目录
    const scopeDir = resolve(entryPath, '..', '..', '..');
    if (fs.existsSync(join(scopeDir, 'dsh-session-persistence-jsonl'))) return scopeDir;
  }
  const candidates = [
    '/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai',
    join(homedir(), 'Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai'),
  ];
  const found = candidates.find(p => fs.existsSync(join(p, 'dsh-session-persistence-jsonl')));
  if (!found) throw new Fault(503, '未找到如意会话持久化组件，无法创建代跑副本（可先关闭如意桌面端该会话标签页后重试）');
  return found;
}

async function loadKernelModules(scopeDir) {
  const cached = moduleCache.get(scopeDir);
  if (cached) return cached;
  const p = loadKernelModulesUncached(scopeDir);
  moduleCache.set(scopeDir, p);
  return p;
}

async function loadKernelModulesUncached(scopeDir) {
  const persistencePath = join(scopeDir, 'dsh-session-persistence-jsonl', 'lib', 'index.js');
  const sessionPath = join(scopeDir, 'dsh-session', 'lib', 'index.js');
  if (!fs.existsSync(persistencePath) || !fs.existsSync(sessionPath)) {
    throw new Fault(503, '如意持久化模块不完整，无法创建代跑副本');
  }
  const [pMod, sMod] = await Promise.all([
    import(pathToFileURL(persistencePath).href),
    import(pathToFileURL(sessionPath).href),
  ]);
  return { pMod, sMod };
}

const noop = () => {};
const mockLogger = { warn: noop, info: noop, error: noop, debug: noop, trace: noop };

function createStandaloneContext() {
  // JsonlSessionPersistence 继承 cordis Service，构造时仅调用 ctx.reflect.provide 与日志接口；
  // 独立进程内不挂事件总线也能安全使用其 open/read/create/append/close 文件级 API。
  return {
    reflect: { provide: noop, get: () => undefined },
    logger: mockLogger,
    get: () => undefined,
    on: noop,
    once: noop,
    emit: noop,
  };
}

export async function forkRuyiSession({ originId, cwd = '', env = process.env, homeDir = homedir(), persistenceFactory } = {}) {
  const cleanOrigin = String(originId || '').trim();
  if (!cleanOrigin) throw new Fault(400, '缺少原如意会话 ID，无法创建代跑副本');
  const ruyiHome = String(hubEnv('AGENTHUB_RUYI_HOME', env) || '').trim() || join(homeDir, '.xianxingtong');
  const sessionsRoot = String(hubEnv('AGENTHUB_RUYI_SESSIONS_DIR', env) || '').trim() || join(ruyiHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) throw new Fault(404, '未找到如意本地会话目录，无法创建代跑副本');

  const runtimeEntry = String(hubEnv('AGENTHUB_RUYI_DSH_ENTRY', env) || '').trim();
  const scopeDir = resolveScopeDir({ env, entryPath: runtimeEntry });
  const { pMod, sMod } = await loadKernelModules(scopeDir);
  const sp = typeof persistenceFactory === 'function'
    ? await persistenceFactory({ root: sessionsRoot })
    : new pMod.JsonlSessionPersistence(createStandaloneContext(), { root: sessionsRoot });

  // 只读句柄不抢 flock：桌面端「如意AI」即使持有写锁，也能读取最新完整事件流
  let header = null;
  let sourceEvents = [];
  for (const candidateId of [...new Set([cleanOrigin, cleanOrigin.startsWith('session-') ? cleanOrigin.slice(8) : `session-${cleanOrigin}`])]) {
    let handle = null;
    try {
      handle = await sp.open(candidateId, 'read');
      header = handle.header;
      const result = await handle.read(0, Number.MAX_SAFE_INTEGER);
      sourceEvents = Array.isArray(result?.events) ? result.events : [];
      break;
    } catch {
      header = null;
    } finally {
      if (handle) { try { await handle.close(); } catch {} }
    }
  }
  if (!header) throw new Fault(404, '找不到该如意会话的本地文件，无法创建代跑副本');

  const forkId = 'session-' + randomUUID();
  const baseHeader = { ...header, id: forkId };
  delete baseHeader.origin; // 不能带 subagent origin，否则 ACP resume 会拒绝非主会话恢复

  let writer = null;
  try {
    if (sourceEvents.length > 0) {
      const boundary = sourceEvents.length - 1;
      const seed = sMod.buildForkSeed(sourceEvents, boundary);
      const forkHeader = { ...baseHeader, isSeeded: true, parentSession: String(header.id || cleanOrigin) };
      writer = await sp.create(forkHeader, {
        parentSource: { events: seed },
        inheritedEventCount: boundary + 1,
      });
    } else {
      const forkHeader = { ...baseHeader, isSeeded: false };
      writer = await sp.create(forkHeader, {});
    }
    await writer.flush();
  } catch (error) {
    throw new Fault(502, '创建如意代跑副本失败：' + (error?.message || String(error)));
  } finally {
    if (writer) { try { await writer.close(); } catch {} }
  }

  return { forkId, cwd: header.cwd || cwd, parentId: String(header.id || cleanOrigin) };
}
