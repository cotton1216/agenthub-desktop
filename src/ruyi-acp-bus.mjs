import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { Fault } from './store.mjs';
import { AUTO_CLI_SESSION, candidateBinDirs, findCliBinary } from './cli-adapters.mjs';
import { createDoubaoAcpClient } from './doubao-acp-client.mjs';
import { readRuyiSessionById } from './local-agent-history.mjs';
import { forkRuyiSession } from './ruyi-session-fork.mjs';
import {
  defaultRuyiForkMapFile,
  normalizeRuyiForkIds,
  readRuyiForkMap,
  RUYI_KNOWN_FORK_IDS_KEY,
  shouldUseRuyiFork,
  writeRuyiForkMap,
} from './ruyi-fork-map.mjs';
import { hubEnv } from './env-compat.mjs';
import { resolveRuyiCredentials } from './ruyi-credentials.mjs';

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const RESUME_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 15_000;
const DEFAULT_LOCK_RETRY_DELAYS_MS = [1500, 3500];

function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(b => blockText(b?.text ?? b?.content)).filter(Boolean).join('');
  return content && typeof content.text === 'string' ? content.text : '';
}

function shortId(id) {
  return String(id || '').slice(0, 24) || '(空)';
}

export function isRuyiWriterHeldError(error) {
  const raw = [error?.message, error?.rpcError?.data?.details, error?.rpcError?.message].filter(Boolean).join(' ');
  return /already owned by an active write handle|active write handle|writer-held|writer held/i.test(raw);
}

/**
 * 如意内置的后台会话（小通记忆摘要器 digest-*、导入暂存 import-*）：
 * 它们不是用户可继续的聊天会话，历史控制器按 _no-cwd 地址解析时会抛 session/not-found。
 * Compere 任何恢复/直聊路径都不应对这些 ID 发 session/resume。
 */
export function isRuyiBackgroundSessionId(id) {
  const s = String(id || '').trim();
  return /^(digest|import)([-_]|$)/i.test(s) || /[-_](digest|import)-[0-9a-fA-F-]{8,}/.test(s);
}

export function friendlyRuyiAcpError(error, sessionId = '', phase = 'prompt') {
  if (error?.status === 499) return new Fault(499, error.message || '已被手动打断');
  if (phase === 'prompt' && error?.status === 504) return new Fault(504, '如意 ACP 执行超时，请检查会话后重试');
  if (isRuyiWriterHeldError(error)) {
    return new Fault(409, '如意会话正在桌面端「如意AI」中打开并持有写入锁，暂时不能同时写入。请先在如意桌面端关闭该会话的标签页（关闭标签页即释放写锁，历史记录不会丢失），然后回到这里重新发送。');
  }
  const code = error?.code ?? error?.rpcError?.code;
  const raw = [error?.rpcError?.data?.details, error?.message].filter(Boolean).join(' ').trim() || '未知错误';
  if (/different working directory|cwd mismatch|working directory.*mismatch/i.test(raw)) {
    return new Fault(409, '如意会话记录的工作目录与当前工作目录不一致，无法恢复续接（' + raw.slice(0, 200) + '）');
  }
  if (code === -32602 && /not resumable/i.test(raw)) {
    const fault = new Fault(404, '这条如意会话的原始文件已不存在或已被删除，无法继续对话。残留列表记录已自动清理，请新建如意会话后发送');
    fault.orphanSession = true;
    return fault;
  }
  if (code === -32002 || /session not found|session_not_found|unknown session|not found.*session/i.test(raw)) {
    const background = isRuyiBackgroundSessionId(sessionId) || /digest-|import-/i.test(raw);
    if (background) {
      const fault = new Fault(404, '这是如意的后台自动会话（小通记忆摘要 / 导入暂存，ID 以 digest-/import- 开头），不是可继续对话的聊天会话，如意 App 自身也可能对它弹出 not-found 提示；Compere 不会恢复这类会话。请选择正常对话会话，或用「新建会话并注入云端上下文」方式恢复。');
      fault.ruyiBackgroundSession = true;
      return fault;
    }
    return new Fault(404, `未在本机如意会话索引中找到该会话（${shortId(sessionId)}…，可能已删除），请刷新历史后重试`);
  }
  // dsh llm-pi-ai 缺凭证时原文为 "no credential for provider route \"aiServer\"; its profile resolves
  // AI_SERVER_API_KEY, which is not set — store AI_SERVER_API_KEY through the credentials service ..."
  if (/api[ _-]?key|no credential|missing_credential|credential.*not set|which is not set|unauthorized|401|invalid.*credential|authentication|not logged in|login required/i.test(raw)) {
    const fault = new Fault(401, '如意模型凭证缺失或登录已过期：请打开「如意AI」桌面端确认已登录、能正常发起对话（Compere 直接复用如意的登录凭证，不会单独保存账号密码），然后回到这里点「重试发送上下文」。');
    fault.ruyiCredentialMissing = true;
    return fault;
  }
  if (error instanceof Fault) return error;
  return new Fault(502, '如意 ACP 调用失败：' + raw);
}

function defaultYamlParse() {
  // 仓库本身不直接依赖 yaml 包，优先复用如意内置 dsh 依赖树里的 yaml（纯解析器，不触发任何插件）。
  const candidates = [
    '/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
    join(homedir(), 'Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'),
  ];
  for (const entry of candidates) {
    try {
      if (existsSync(entry)) {
        const req = createRequire(entry);
        const mod = req('yaml');
        if (mod?.parse) return mod.parse;
      }
    } catch {}
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req('yaml');
    if (mod?.parse) return mod.parse;
  } catch {}
  return null;
}

/**
 * 如意 dsh ACP 运行入口定位：直接运行如意桌面 App 内置的 @deepseek-ai/dsh/lib/bin.js。
 * 通过环境变量 COMPERE_RUYI_DSH_ENTRY 可覆盖入口脚本，COMPERE_RUYI_HOME 可覆盖如意数据根目录。
 */
export function resolveRuyiRuntime({ env = process.env, homeDir = homedir() } = {}) {
  const ruyiHome = String(hubEnv('AGENTHUB_RUYI_HOME', env) || '').trim() || join(homeDir, '.xianxingtong');
  const override = String(hubEnv('AGENTHUB_RUYI_DSH_ENTRY', env) || '').trim();
  let entry = '';
  if (override) {
    entry = override;
  } else {
    const appCandidates = [
      '/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
      join(homeDir, 'Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    ];
    entry = appCandidates.find(p => existsSync(p)) || '';
  }
  if (!entry || !existsSync(entry)) {
    throw new Fault(404, '未在本机找到如意（如意AI）内置运行组件，请确认已安装如意桌面端，或设置 COMPERE_RUYI_DSH_ENTRY');
  }
  const nodeOverride = String(hubEnv('AGENTHUB_RUYI_NODE_BIN', env) || '').trim();
  const nodeBin = (nodeOverride && existsSync(nodeOverride) ? nodeOverride : '') || findCliBinary('node', env) || process.execPath;
  const profile = String(hubEnv('AGENTHUB_RUYI_ACP_PROFILE', env) || 'acp').trim() || 'acp';
  return { ruyiHome, entry, nodeBin, profile };
}

/**
 * 从桌面 profile 的 cordis.patch.yml 提取 llm-pi-ai 模型目录配置与默认模型（仅含 provider/baseURL/模型元数据与 apiKeyEnv 引用名，
 * 不复制任何密钥值；密钥由 llm-pi-ai 运行时按 apiKeyEnv 从 .credentials.yaml 解析）。
 */
export function loadRuyiDesktopModelConfig({ ruyiHome, yamlParse = defaultYamlParse() } = {}) {
  const file = join(ruyiHome, 'profiles', 'desktop', 'cordis.patch.yml');
  if (!yamlParse || !existsSync(file)) return { llmPiAiItem: null, defaultModel: null };
  try {
    const doc = yamlParse(readFileSync(file, 'utf8'));
    if (!Array.isArray(doc)) return { llmPiAiItem: null, defaultModel: null };
    const llm = doc.find(i => i && i.id === 'llm-pi-ai' && i.config && typeof i.config === 'object');
    const def = doc.find(i => i && i.id === 'agent-default-model' && i.config && typeof i.config === 'object');
    const llmPiAiItem = llm ? { id: 'llm-pi-ai', name: llm.name || '@deepseek-ai/dsh-llm-pi-ai', config: llm.config } : null;
    const dc = def?.config || {};
    const defaultModel = dc.provider && dc.model ? { provider: String(dc.provider), model: String(dc.model) } : null;
    return { llmPiAiItem, defaultModel };
  } catch {
    return { llmPiAiItem: null, defaultModel: null };
  }
}

export function writeRuyiAcpPatch({ cacheDir, modelConfig }) {
  const items = [];
  if (modelConfig?.llmPiAiItem) items.push(modelConfig.llmPiAiItem);
  if (modelConfig?.defaultModel) {
    items.push({ id: 'acp', config: { provider: modelConfig.defaultModel.provider, model: modelConfig.defaultModel.model } });
  }
  if (!items.length) return '';
  try {
    const req = createRequire('/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js');
    const YAML = req('yaml');
    if (!cacheDir) return '';
    mkdirSync(cacheDir, { recursive: true });
    const file = join(cacheDir, 'acp-model-patch.yml');
    writeFileSync(file, YAML.stringify(items), { mode: 0o600 });
    return file;
  } catch {
    // 若 yaml.stringify 不可用，回退简单 JSON 兼容 YAML 1.2（JSON 是 YAML 子集，启动器 yaml 解析器可直接读）
    try {
      if (!cacheDir) return '';
      mkdirSync(cacheDir, { recursive: true });
      const file = join(cacheDir, 'acp-model-patch.json');
      writeFileSync(file, JSON.stringify(items), { mode: 0o600 });
      return file;
    } catch {
      return '';
    }
  }
}

function flattenOptionValues(configOption) {
  const out = [];
  for (const opt of (Array.isArray(configOption?.options) ? configOption.options : [])) {
    if (Array.isArray(opt?.options)) {
      for (const sub of opt.options) out.push({ value: String(sub?.value ?? ''), name: String(sub?.name || ''), group: String(opt.group || '') });
    } else if (opt && opt.value !== undefined) {
      out.push({ value: String(opt.value), name: String(opt.name || ''), group: String(opt.group || '') });
    }
  }
  return out.filter(o => o.value);
}

/** 将 Hub 模型标识（纯模型名 / provider/model / ["provider","model"] JSON 元组）映射为 ACP select 的合法 value */
export function resolveRuyiModelValue(modelInput, configOptions = []) {
  const raw = String(modelInput || '').trim();
  if (!raw) return '';
  const modelOpt = (configOptions || []).find(c => c?.id === 'model');
  const flat = flattenOptionValues(modelOpt);
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length === 2) return JSON.stringify([String(arr[0]), String(arr[1])]);
    } catch {}
  }
  // 优先匹配服务端真实下拉项（支持纯模型名、provider/model 或展示名）
  const byValue = flat.find(o => o.value === raw);
  if (byValue) return byValue.value;
  const byTuple = flat.find(o => {
    try {
      const arr = JSON.parse(o.value);
      if (!Array.isArray(arr)) return false;
      return `${arr[1]}` === raw || `${arr[0]}/${arr[1]}` === raw;
    } catch { return false; }
  });
  if (byTuple) return byTuple.value;
  const byName = flat.find(o => o.name === raw);
  if (byName) return byName.value;
  if (raw.includes('/')) {
    const idx = raw.indexOf('/');
    return JSON.stringify([raw.slice(0, idx), raw.slice(idx + 1)]);
  }
  let provider = '';
  try { provider = JSON.parse(modelOpt?.currentValue || '[]')?.[0] || ''; } catch {}
  provider = provider || 'aiServer';
  return JSON.stringify([provider, raw]);
}

export function mapRuyiEffortValue(effortInput, effortOption) {
  const eff = String(effortInput || '').trim().toLowerCase();
  if (!eff) return '';
  const available = flattenOptionValues(effortOption).map(o => o.value);
  const candidates = {
    none: ['off', 'none', 'low'],
    minimal: ['minimal', 'low', 'off'],
    low: ['low'],
    medium: ['medium', 'high', 'low'],
    high: ['high'],
    xhigh: ['xhigh', 'max', 'high'],
    max: ['max', 'xhigh', 'high'],
  }[eff] || [eff];
  if (!available.length) return candidates[0];
  return candidates.find(c => available.includes(c)) || '';
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Fault(499, '已被手动打断')); return; }
    const done = () => { signal?.removeEventListener('abort', onAbort); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    const onAbort = () => { clearTimeout(timer); reject(new Fault(499, '已被手动打断')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 如意直聊 ACP 总线：共享单个常驻 dsh `--profile acp` 子进程（加载如意企业模型目录补丁）。
 * 与豆包总线的重要区别：如意 ACP 不支持 session/load，而是 session/resume（获得独占写句柄），
 * 因此**不在进程内长期缓存已恢复会话，每轮 prompt 结束（含打断/异常）都在 finally 里 session/close 释放写句柄归还桌面**。
 */
export function createRuyiAcpBus({
  env = process.env,
  clientFactory = null,
  spawnImpl,
  homedirImpl = homedir,
  cacheDir = '',
  cancelGraceMs = 5000,
  lockRetryDelaysMs = DEFAULT_LOCK_RETRY_DELAYS_MS,
  yamlParse,
  readPersisted,
  forkSessionImpl = null,
  forkMapFile: forkMapFileOpt = '',
} = {}) {
  let client = null;
  let offClient = null;
  let patchFile = '';
  const activeTurns = new Map();
  const busyKeys = new Set();

  const forkMapFile = forkMapFileOpt || defaultRuyiForkMapFile(env);

  const persistReader = readPersisted || ((externalId) => {
    try { return readRuyiSessionById(externalId, { env }); } catch { return null; }
  });

  const cleanupClient = () => {
    try { offClient?.(); } catch {}
    offClient = null;
    if (client) {
      try { client.close(); } catch {}
    }
    client = null;
  };

  const handleNotification = msg => {
    if (msg?.method === '__ruyiAcpClosed') {
      cleanupClient();
      for (const turn of activeTurns.values()) turn.lastActivityAt = 0;
      return;
    }
    if (msg?.method !== 'session/update') return;
    const params = msg.params || {};
    const sessionId = params.sessionId;
    if (!sessionId) return;
    const turn = activeTurns.get(sessionId);
    if (!turn) return;
    turn.lastActivityAt = Date.now();
    const update = params.update || {};
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = blockText(update.content);
      if (text) {
        const key = update.messageId || 'main';
        turn.chunks.set(key, (turn.chunks.get(key) || '') + text);
      }
    }
    try { turn.onEvent?.(JSON.stringify({ sessionId, update })); } catch {}
  };

  const getClient = runtime => {
    if (client && !client.isClosed?.()) return client;
    cleanupClient();
    const homeForCache = cacheDir || hubEnv('AGENTHUB_HOME', env) || '';
    patchFile = writeRuyiAcpPatch({
      cacheDir: homeForCache,
      modelConfig: loadRuyiDesktopModelConfig({ ruyiHome: runtime.ruyiHome, ...(yamlParse ? { yamlParse } : {}) }),
    });
    const args = [runtime.entry, '--profile', runtime.profile, ...(patchFile ? ['--patch', patchFile] : [])];
    // 只读解析如意凭证：凭证服务存在时 dsh 优先读 .credentials.yaml，这里额外把同一把 key
    // 注入子进程 env，覆盖「凭证服务未加载 / 走 env 兜底」的 profile；不打印、不落盘、不写补丁。
    const credential = resolveRuyiCredentials({ ruyiHome: runtime.ruyiHome, env, yamlParse: defaultYamlParse() });
    const childEnv = {
      ...env,
      DSH_HOME: runtime.ruyiHome,
      ELECTRON_RUN_AS_NODE: '1',
      PATH: [...new Set([dirname(runtime.nodeBin), ...candidateBinDirs(env)])].join(delimiter),
      ...(credential.key && !String(env.AI_SERVER_API_KEY || '').trim() ? { AI_SERVER_API_KEY: credential.key } : {}),
    };
    client = clientFactory
      ? clientFactory({ bin: runtime.nodeBin, env: childEnv, cwd: homedirImpl(), args, label: '如意', closedEvent: '__ruyiAcpClosed' })
      : createDoubaoAcpClient({
          bin: runtime.nodeBin, env: childEnv, cwd: homedirImpl(), args,
          handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS, label: '如意', closedEvent: '__ruyiAcpClosed',
          spawnImpl: spawnImpl || undefined,
        });
    offClient = client.onNotification(handleNotification);
    return client;
  };

  async function resumeExistingSession(activeClient, externalId, workdir, signal) {
    if (isRuyiBackgroundSessionId(externalId)) {
      const fault = new Fault(404, '这是如意的后台自动会话（小通记忆摘要 / 导入暂存，ID 以 digest-/import- 开头），不是可继续对话的聊天会话；请选择正常会话，或用「新建会话并注入云端上下文」方式恢复。');
      fault.ruyiBackgroundSession = true;
      throw fault;
    }
    const cwd = workdir || homedirImpl();
    const params = { sessionId: externalId, cwd, mcpServers: [] };
    for (let attempt = 0; ; attempt++) {
      try {
        return await activeClient.call('session/resume', params, { timeoutMs: RESUME_TIMEOUT_MS, signal });
      } catch (error) {
        if (signal?.aborted) throw new Fault(499, '已被手动打断');
        if (isRuyiWriterHeldError(error)) {
          const delay = lockRetryDelaysMs[attempt];
          if (delay && delay > 0) {
            await sleepAbortable(delay, signal);
            continue;
          }
          const lockFault = friendlyRuyiAcpError(error, externalId, 'resume');
          lockFault.ruyiResumeLockHeld = true;
          throw lockFault;
        }
        const raw = String(error?.message || '');
        // cwd 不一致时从 session/list 取该会话自身记录的 cwd 重试一次
        if (/different working directory|cwd|working directory/i.test(raw) && params.cwd === cwd) {
          try {
            const lst = await activeClient.call('session/list', {}, { timeoutMs: 30_000 });
            const found = (lst?.sessions || []).find(s => String(s?.sessionId) === String(externalId));
            if (found?.cwd && found.cwd !== cwd) {
              params.cwd = found.cwd;
              continue;
            }
          } catch {}
        }
        throw friendlyRuyiAcpError(error, externalId, 'resume');
      }
    }
  }

  async function applyModelAndEffort(activeClient, sessionId, result, model, effort, signal) {
    let configOptions = Array.isArray(result?.configOptions) ? result.configOptions : [];
    if (String(model || '').trim()) {
      const value = resolveRuyiModelValue(model, configOptions);
      const modelOpt = configOptions.find(c => c?.id === 'model');
      const current = modelOpt?.currentValue;
      if (value && value !== current) {
        try {
          const res = await activeClient.call('session/set_config_option', { sessionId, configId: modelOpt?.id || 'model', value }, { timeoutMs: 15_000, signal });
          if (Array.isArray(res?.configOptions)) configOptions = res.configOptions;
        } catch (error) {
          if (signal?.aborted) throw new Fault(499, '已被手动打断');
          throw new Fault(400, '如意模型切换失败：' + friendlyRuyiAcpError(error, sessionId, 'model').message);
        }
      }
    }
    if (String(effort || '').trim()) {
      const effortOpt = configOptions.find(c => c?.id === 'reasoning_effort');
      const value = mapRuyiEffortValue(effort, effortOpt || {});
      if (value && value !== effortOpt?.currentValue) {
        try {
          await activeClient.call('session/set_config_option', { sessionId, configId: effortOpt?.id || 'reasoning_effort', value }, { timeoutMs: 15_000, signal });
        } catch {
          // 推理强度档位不被当前模型支持时不阻断发送，沿用会话默认强度
        }
      }
    }
  }

  async function closeSessionQuietly(activeClient, sessionId) {
    if (!activeClient || !sessionId || activeClient.isClosed?.()) return;
    try {
      await activeClient.call('session/close', { sessionId }, { timeoutMs: CLOSE_TIMEOUT_MS });
    } catch {}
  }

  function buildFallbackPrompt(prompt, contextFallback) {
    const ctx = String(contextFallback || '').trim();
    if (!ctx) return String(prompt ?? '');
    return `<hub_recent_turns>\n以下是你上一轮在原会话之外（代跑副本）与用户完成的对话摘要，仅作背景参考：\n${ctx}\n</hub_recent_turns>\n\n${String(prompt ?? '')}`;
  }

  function clearActiveForkEntry(originExternalId) {
    if (!originExternalId) return;
    try {
      const map = readRuyiForkMap(forkMapFile);
      if (!map[originExternalId]) return;
      delete map[originExternalId]; // 仅清理活跃映射；__knownForkIds 黑名单永久保留用于过滤历史分身文件
      writeRuyiForkMap(forkMapFile, map);
    } catch {}
  }

  function recordForkEntry(originExternalId, forkId, cwd, previousForkId = '') {
    try {
      const map = readRuyiForkMap(forkMapFile);
      const prevKnown = Array.isArray(map[RUYI_KNOWN_FORK_IDS_KEY]) ? map[RUYI_KNOWN_FORK_IDS_KEY] : [];
      const extra = previousForkId ? [previousForkId] : [];
      map[RUYI_KNOWN_FORK_IDS_KEY] = normalizeRuyiForkIds([...prevKnown, forkId, ...extra]);
      map[originExternalId] = { forkId, cwd: String(cwd || ''), updatedAt: Date.now() };
      writeRuyiForkMap(forkMapFile, map);
    } catch {}
  }

  /**
   * 在指定会话（原会话或影子 fork 会话）上执行一轮 prompt。
   * targetId 为实际 ACP 会话 ID；originExternalId 为对外归属的原会话 ID（用于 busy 状态展示）。
   * 仅在 resume 阶段失败时标记 ruyiResumeFailedBeforePrompt=true，确保上层只在尚未发出 prompt 时安全切换 fork。
   */
  async function runSessionTurn({
    targetId = '', originExternalId = '', isNewSession = false,
    workdir, prompt, contextFallback = '', useFallbackPrompt = false,
    model = '', effort = '', timeoutMs = DEFAULT_TIMEOUT_MS, idleTimeoutMs = 0, onEvent = null, signal,
  }) {
    if (signal?.aborted) throw new Fault(499, '已被手动打断');
    const budgetMs = Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
    const idleMs = Math.max(0, Number(idleTimeoutMs) || 0);
    const busyTag = originExternalId || targetId || '__pending__';
    const busyKey = busyTag || '__pending__';
    if (busyTag && busyKeys.has(busyTag)) {
      throw new Fault(409, '如意会话正在处理上一条消息，请稍候再发送');
    }

    const runtime = resolveRuyiRuntime({ env, homeDir: homedirImpl() });
    if (busyTag) busyKeys.add(busyTag);
    busyKeys.add(busyKey);

    const activeClient = getClient(runtime);
    try {
      await activeClient.ensureReady();
    } catch (error) {
      cleanupClient();
      busyKeys.delete(busyTag);
      busyKeys.delete(busyKey);
      throw error instanceof Fault ? error : new Fault(502, '如意 ACP 进程启动失败：' + (error.message || String(error)));
    }

    let sessionId = targetId || '';
    let closedSession = false;
    const turnStartedAt = Date.now();
    try {
      let resumed = null;
      try {
        resumed = isNewSession
          ? await activeClient.call('session/new', { cwd: workdir || homedirImpl(), mcpServers: [] }, { timeoutMs: RESUME_TIMEOUT_MS, signal })
          : await resumeExistingSession(activeClient, targetId, workdir, signal);
      } catch (resumeErr) {
        resumeErr.ruyiResumeFailedBeforePrompt = true;
        throw resumeErr;
      }
      sessionId = String(isNewSession ? (resumed?.sessionId || '') : (targetId || resumed?.sessionId || ''));
      if (!sessionId) throw new Fault(502, '如意 ACP session/new 未返回会话 ID');
      busyKeys.add(sessionId);
      if (signal?.aborted) throw new Fault(499, '已被手动打断');
      if (activeTurns.has(sessionId)) throw new Fault(409, '如意会话正在执行另一条回复，请稍候再试');

      await applyModelAndEffort(activeClient, sessionId, resumed, model, effort, signal);

      const turn = { chunks: new Map(), lastActivityAt: Date.now(), onEvent, settled: false };
      activeTurns.set(sessionId, turn);
      let aborted = signal?.aborted === true;
      const interruptedNote = String(signal?.reason || '已被手动打断');
      let timedOut = false;
      let interruptPromise = null;
      let graceTimer = null;

      const interrupt = () => {
        if (interruptPromise) return interruptPromise;
        interruptPromise = (async () => {
          try { activeClient.cancelPermissionsForSession(sessionId); } catch {}
          try { activeClient.notify('session/cancel', { sessionId }); } catch {}
          graceTimer = setTimeout(() => {
            if (!turn.settled) cleanupClient();
          }, cancelGraceMs);
          graceTimer.unref?.();
        })();
        return interruptPromise;
      };

      const onAbort = () => {
        if (aborted || turn.settled) return;
        aborted = true;
        void interrupt();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();

      const idleTimer = idleMs > 0 ? setInterval(() => {
        if (turn.settled || aborted) return;
        if (Date.now() - turn.lastActivityAt > idleMs) {
          timedOut = true;
          cleanupClient();
        }
      }, Math.min(5000, Math.max(200, Math.floor(idleMs / 2)))) : null;
      idleTimer?.unref?.();

      try {
        const finalPrompt = useFallbackPrompt ? buildFallbackPrompt(prompt, contextFallback) : String(prompt ?? '');
        const result = await activeClient.call('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: finalPrompt }],
        }, { timeoutMs: budgetMs });
        if (result?.stopReason === 'cancelled' || aborted || signal?.aborted) {
          throw new Fault(499, interruptedNote);
        }
        // 先关闭会话触发刷盘并释放写句柄，再从落盘文件校准本轮最终回复（避免读到上一轮未刷盘的旧正文）
        await closeSessionQuietly(activeClient, sessionId);
        closedSession = true;
        let text = [...turn.chunks.values()].map(s => String(s).trim()).filter(Boolean).join('\n\n');
        try {
          const found = persistReader(sessionId) || persistReader(`session-${sessionId}`);
          const lastAssistant = [...(found?.messages || [])].reverse().find(m => m?.role === 'assistant' && String(m?.body || '').trim());
          if (lastAssistant && (Number(lastAssistant.at || 0) >= turnStartedAt - 5000 || !text)) {
            text = String(lastAssistant.body).trim();
          }
        } catch {}
        return { text, cliSession: sessionId, sessionId };
      } catch (error) {
        if (error?.status === 504 && !timedOut && !aborted) {
          cleanupClient();
          timedOut = true;
        }
        if (aborted || signal?.aborted || error?.status === 499 || (error?.code === -32800 && aborted)) {
          throw new Fault(499, interruptedNote);
        }
        if (timedOut || error?.status === 504) throw new Fault(504, '如意 ACP 执行超时，请检查会话后重试');
        throw friendlyRuyiAcpError(error, sessionId, 'prompt');
      } finally {
        turn.settled = true;
        if (idleTimer) clearInterval(idleTimer);
        if (graceTimer) clearTimeout(graceTimer);
        signal?.removeEventListener('abort', onAbort);
        activeTurns.delete(sessionId);
      }
    } catch (error) {
      if (error instanceof Fault && [400, 404, 409, 499, 504].includes(error.status)) throw error;
      throw friendlyRuyiAcpError(error, sessionId, isNewSession ? 'new' : 'resume');
    } finally {
      // 每轮结束立即释放会话写句柄归还如意桌面；同时确认 prompt 落盘完成。
      if (!closedSession && !activeClient.isClosed?.()) {
        try { await closeSessionQuietly(activeClient, sessionId); } catch {}
      }
      if (busyTag) busyKeys.delete(busyTag);
      busyKeys.delete(busyKey);
      if (sessionId) busyKeys.delete(sessionId);
    }
  }

  async function runTurn({
    cliSession, workdir, prompt, model = '', effort = '',
    timeoutMs = DEFAULT_TIMEOUT_MS, idleTimeoutMs = 0, onEvent = null, signal, contextFallback = '',
  } = {}) {
    if (signal?.aborted) throw new Fault(499, '已被手动打断');
    const externalId = cliSession && cliSession !== AUTO_CLI_SESSION ? String(cliSession) : '';
    const common = { workdir, prompt, model, effort, timeoutMs, idleTimeoutMs, onEvent, signal };

    if (!externalId) {
      // auto：新建独立如意会话，并返回新建后的真实 sessionId 供调用方绑定
      const created = await runSessionTurn({ ...common, isNewSession: true, targetId: '' });
      return { ...created, cliSession: created.sessionId };
    }

    // 1) 优先直连原会话（若存在 fork 代跑期间的上下文缺口，由 contextFallback 补一次背景摘要）
    let directLockFault = null;
    try {
      const hasPriorFork = Boolean(readRuyiForkMap(forkMapFile)[externalId]);
      const direct = await runSessionTurn({
        ...common, targetId: externalId, originExternalId: externalId,
        contextFallback, useFallbackPrompt: hasPriorFork && Boolean(String(contextFallback || '').trim()),
      });
      clearActiveForkEntry(externalId);
      return direct;
    } catch (directErr) {
      // 仅在「原会话 resume 因写锁失败且尚未发出 prompt」时进入 fork 代跑；其余错误（超时/打断/已发 prompt 报错）原样抛出绝不重发
      if (signal?.aborted || directErr?.status === 499 || !directErr?.ruyiResumeLockHeld || !shouldUseRuyiFork(env)) {
        throw directErr;
      }
      directLockFault = directErr;
    }

    // 2) 原会话被如意桌面持写锁：优先复用该原会话尚未失效的影子 fork 保持连续上下文
    const existing = readRuyiForkMap(forkMapFile)[externalId];
    const existingForkId = existing && typeof existing === 'object' ? String(existing.forkId || '') : '';
    if (existingForkId) {
      try {
        const reused = await runSessionTurn({
          ...common, targetId: existingForkId, originExternalId: externalId,
          workdir: (existing?.cwd || workdir), contextFallback: '', useFallbackPrompt: false,
        });
        recordForkEntry(externalId, existingForkId, existing?.cwd || workdir);
        return { ...reused, cliSession: externalId, viaFork: true, forkThreadId: existingForkId, forkSessionId: existingForkId };
      } catch (reuseErr) {
        // 复用 fork 恢复失败（如文件被删/损坏）且尚未发 prompt 时才新建新 fork；若 fork 内部正在执行或已发 prompt 则直接抛错
        if (signal?.aborted || reuseErr?.status === 499 || !reuseErr?.ruyiResumeFailedBeforePrompt) throw reuseErr;
      }
    }

    // 3) 创建新的影子 fork 副本（内核官方 create + buildForkSeed，只读原会话事件，不抢桌面写锁）
    const createFork = forkSessionImpl || (opts => forkRuyiSession({ ...opts, env, homeDir: homedirImpl() }));
    let forked;
    try {
      forked = await createFork({ originId: externalId, cwd: workdir });
    } catch (forkErr) {
      // 代跑副本创建失败（常见于如意/dsh 升级后内核 API 变化，如 0.4.0-rc.1 的 ctx.effect 缺失）：
      // 不能把裸异常抛成笼统的「CLI 通信异常」，保留原始写锁 409 的可操作指引，并附上代跑失败原因。
      const base = friendlyRuyiAcpError(directLockFault, externalId, 'resume');
      base.ruyiResumeLockHeld = true;
      const detail = String(forkErr?.message || forkErr || '').slice(0, 200);
      base.message = `${base.message}（自动代跑副本创建失败：${detail}）`;
      base.forkCreateError = detail;
      throw base;
    }
    const forkId = String(forked?.forkId || '').trim();
    if (!forkId) throw new Fault(502, '如意代跑副本未返回会话 ID');
    const forkCwd = forked.cwd || workdir || homedirImpl();
    recordForkEntry(externalId, forkId, forkCwd, existingForkId);

    const result = await runSessionTurn({
      ...common, targetId: forkId, originExternalId: externalId,
      workdir: forkCwd, contextFallback, useFallbackPrompt: Boolean(String(contextFallback || '').trim()),
    });
    // 对外仍归属原 cliSession，保证 Hub 消息与手机展示都落在原会话内
    return { ...result, cliSession: externalId, viaFork: true, forkThreadId: forkId, forkSessionId: forkId };
  }

  return {
    runTurn,
    isSessionBusy: externalId => Boolean(externalId) && busyKeys.has(String(externalId)),
    close: cleanupClient,
    activeProcess: () => Boolean(client && !client.isClosed?.()),
  };
}
