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

/**
 * 旧版 dsh 内核的精简上下文兜底：仅在无法加载同目录真实 cordis 时使用。
 * dsh 0.4.0-rc.1 起 SessionPersistence 构造函数会调用 ctx.effect，必须补齐，
 * 否则会在 try/catch 之外抛出裸 TypeError（ctx.effect is not a function）。
 */
function createStandaloneContext() {
  // JsonlSessionPersistence 继承 cordis Service，独立进程内不挂事件总线也能安全使用其文件级 API。
  return {
    reflect: { provide: noop, get: () => undefined },
    logger: mockLogger,
    effect: () => noop,
    get: () => undefined,
    on: noop,
    once: noop,
    emit: noop,
  };
}

/**
 * 构造内核持久化器所需的 cordis 上下文。
 * 优先复用如意 dsh 自带的 @deepseek-ai/cordis（与持久化包解析到同一份，避免多实例 symbol 不一致），
 * 由真实框架满足新版 Service 基类的 effect/reflect/logger 等契约；加载失败再回退精简 mock。
 */
export async function createKernelContext(scopeDir) {
  const cordisPath = join(scopeDir, 'cordis', 'lib', 'index.js');
  if (fs.existsSync(cordisPath)) {
    try {
      const cordis = await import(pathToFileURL(cordisPath).href);
      const ContextCtor = cordis.Context || cordis.default?.Context;
      if (typeof ContextCtor === 'function') {
        const ctx = new ContextCtor();
        if (ctx && typeof ctx.effect === 'function') {
          return {
            ctx,
            dispose: async () => { try { await ctx.dispose?.(); } catch {} },
          };
        }
      }
    } catch {
      // 落到精简 mock
    }
  }
  return { ctx: createStandaloneContext(), dispose: async () => {} };
}

export async function forkRuyiSession({ originId, cwd = '', env = process.env, homeDir = homedir(), persistenceFactory } = {}) {
  const cleanOrigin = String(originId || '').trim();
  if (!cleanOrigin) throw new Fault(400, '缺少原如意会话 ID，无法创建代跑副本');
  const ruyiHome = String(hubEnv('AGENTHUB_RUYI_HOME', env) || '').trim() || join(homeDir, '.xianxingtong');
  const sessionsRoot = String(hubEnv('AGENTHUB_RUYI_SESSIONS_DIR', env) || '').trim() || join(ruyiHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) throw new Fault(404, '未找到如意本地会话目录，无法创建代跑副本');

  const runtimeEntry = String(hubEnv('AGENTHUB_RUYI_DSH_ENTRY', env) || '').trim();
  const scopeDir = resolveScopeDir({ env, entryPath: runtimeEntry });

  let kernel = null;
  let writer = null;
  try {
    const { pMod, sMod } = await loadKernelModules(scopeDir);
    kernel = await createKernelContext(scopeDir);
    const sp = typeof persistenceFactory === 'function'
      ? await persistenceFactory({ root: sessionsRoot })
      : new pMod.JsonlSessionPersistence(kernel.ctx, { root: sessionsRoot });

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

    const parentId = String(header.id || cleanOrigin);
    if (sourceEvents.length > 0) {
      const boundary = sourceEvents.length - 1;
      const endSeq = boundary + 1; // 继承的前缀事件数（父会话前 endSeq 条，seq 0..endSeq-1）
      const seed = sMod.buildForkSeed(sourceEvents, boundary);
      // dsh 0.4.0-rc.1 起 create 不再读取 parentSource.events：后端按 sessionId/endSeq 自行回读
      // 父会话已落盘前缀（forkPrefix），调用方只需提供前缀之后的合成尾部 continuation
      // （session/end-seed 继承标记 + 未闭合 turn/step 的 forked 收尾），其 seq 从 endSeq 起连续。
      const continuation = Array.isArray(seed) ? seed.slice(endSeq) : [];
      const forkHeader = { ...baseHeader, isSeeded: true, parentSession: parentId };
      writer = await sp.create(forkHeader, {
        inheritedEventCount: endSeq,
        parentSource: { sessionId: parentId, endSeq, continuation },
      });
    } else {
      const forkHeader = { ...baseHeader, isSeeded: false };
      writer = await sp.create(forkHeader, {});
    }
    await writer.flush();

    return { forkId, cwd: header.cwd || cwd, parentId: String(header.id || cleanOrigin) };
  } catch (error) {
    if (error instanceof Fault) throw error;
    // 新版 dsh 升级可能改变内核构造/API（如 0.4.0-rc.1 要求 ctx.effect）。
    // 统一包装成可操作的 Fault，避免裸 TypeError 逃逸到上层被兜底成笼统的「CLI 通信异常」。
    throw new Fault(502, '如意代跑副本创建失败（可能与当前如意/dsh 版本不兼容）：' + (error?.message || String(error)) + '。可先在如意桌面端关闭该会话标签页后重试。');
  } finally {
    if (writer) { try { await writer.close(); } catch {} }
    if (kernel) { try { await kernel.dispose(); } catch {} }
  }
}
