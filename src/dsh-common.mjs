import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Fault } from './store.mjs';

/**
 * 如意 AI（xianxingtong，DeepSeek Harness / dsh 二开）接入的共享纯逻辑：
 * DSH_HOME 解析、账号网关 Key 读取、desktop profile 精简 patch 生成、
 * 子进程运行时组装、错误归一化与 headless NDJSON 结果解析。
 * ACP 常驻总线（dsh-acp-bus.mjs）与 headless 兜底（cli-adapters.mjs）共用本模块，
 * 且本模块不依赖 cli-adapters，避免循环引用。
 */

export const DSH_AGENT_TYPE = 'ruyi';
export const DSH_CHATABLE_TYPES = new Set(['ruyi']);
export const DSH_HOME_ENV = 'AGENTHUB_DSH_HOME';
export const DSH_CLI_ENV = 'AGENTHUB_DSH_CLI';
export const DSH_TRANSPORT_ENV = 'AGENTHUB_DSH_TRANSPORT';

export const DSH_DEFAULT_TIMEOUT_MS = 30 * 60_000;
export const DSH_RESUME_TIMEOUT_MS = 90_000;
export const DSH_NEW_TIMEOUT_MS = 60_000;
export const DSH_CLOSE_TIMEOUT_MS = 10_000;
const PATCH_FILE_NAME = 'hub-dsh-acp.patch.yml';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveDshHome(env = process.env, homeDir = homedir()) {
  const explicit = String(env[DSH_HOME_ENV] || '').trim();
  if (explicit) return explicit;
  const xxt = join(homeDir, '.xianxingtong');
  if (existsSync(xxt)) return xxt;
  return join(homeDir, '.dsh');
}

/**
 * 从如意 `.credentials.yaml` 提取 ai-server-account 的网关 API Key（行扫描，避免引入 yaml 依赖）。
 * 只返回密钥本身，调用方不得记录、打印或回显。
 */
export function readDshAccountKey(home) {
  const file = join(home, '.credentials.yaml');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const sectionMatch = /^ {2}ai-server-account\/account:\s*$/m.exec(text);
  if (!sectionMatch) return null;
  const start = sectionMatch.index;
  const afterHeader = text.slice(start + sectionMatch[0].length);
  const nextRecord = /^ {2}\S/m.exec(afterHeader);
  const section = nextRecord ? text.slice(start, start + sectionMatch[0].length + nextRecord.index) : text.slice(start);

  const apiKeyBlock = /^ {6}apiKey:\s*$/m.exec(section) || /apiKey:\s*\n/m.exec(section);
  if (apiKeyBlock) {
    const tail = section.slice(apiKeyBlock.index).split('\n').slice(0, 8).join('\n');
    const valueMatch = /^\s+value:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(tail);
    const value = valueMatch?.[1]?.trim();
    if (value) {
      const expiresMatch = /^\s+expiresAt:\s*(\d+)\s*$/m.exec(section);
      return { apiKey: value, expiresAt: expiresMatch ? Number(expiresMatch[1]) : null };
    }
  }
  const fallback = /sk-[A-Za-z0-9_-]{16,}/.exec(section);
  return fallback ? { apiKey: fallback[0], expiresAt: null } : null;
}

/** 从 dsh profile 的 cordis.patch.yml（顶层 `- id: xxx` 列表）原样提取一个插件段。 */
export function extractTopLevelSection(text, id) {
  const startRe = new RegExp(`^- id:\\s*["']?${escapeRegExp(id)}["']?\\s*$`, 'm');
  const match = startRe.exec(text);
  if (!match) return null;
  const bodyStart = match.index + match[0].length;
  const rest = text.slice(bodyStart);
  const next = /^- id:/m.exec(rest);
  const end = next ? bodyStart + next.index : text.length;
  return text.slice(match.index, end).replace(/\s+$/, '\n');
}

function parseProviderModel(agentDefaultSection) {
  const provider = /^\s+provider:\s*["']?([\w.-]+)["']?\s*$/m.exec(agentDefaultSection || '')?.[1] || 'aiServer';
  const model = /^\s+model:\s*["']?([\w./-]+)["']?\s*$/m.exec(agentDefaultSection || '')?.[1] || 'deepseek-v4-pro';
  return { provider, model };
}

/**
 * 生成只包含如意模型网关配置的精简 patch。
 * 没有如意 desktop profile（纯官方 dsh）时 content=null，由 dsh 内置默认配置启动。
 */
export function buildDshPatchContent(home) {
  const desktopPatch = join(home, 'profiles', 'desktop', 'cordis.patch.yml');
  if (!existsSync(desktopPatch)) return { content: null, source: 'builtin', warning: null };
  let text = '';
  try {
    text = readFileSync(desktopPatch, 'utf8');
  } catch (error) {
    return { content: null, source: 'builtin', warning: '读取如意 desktop patch 失败：' + (error?.message || error) };
  }
  const llmSection = extractTopLevelSection(text, 'llm-pi-ai');
  if (!llmSection) {
    return { content: null, source: 'builtin', warning: '如意 desktop patch 中未找到 llm-pi-ai 段，已使用 dsh 默认模型配置' };
  }
  const defaultSection = extractTopLevelSection(text, 'agent-default-model');
  const { provider, model } = parseProviderModel(defaultSection);
  const parts = [llmSection];
  if (defaultSection) parts.push(defaultSection);
  // acp 插件自身的 provider/model 决定 ACP 会话初始路由；resume 的旧会话优先还原其记录的模型选择。
  parts.push([
    '- id: acp',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '',
  ].join('\n'));
  return { content: parts.join('\n'), source: 'ruyi-desktop', provider, model, warning: null };
}

function dshCandidatePathDirs(env, homeDir, binDir) {
  const dirs = [];
  if (binDir) dirs.push(binDir);
  for (const item of String(env.PATH || '').split(delimiter)) if (item) dirs.push(item);
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', join(homeDir, '.local', 'bin'));
  try {
    const nvmNodeDir = join(homeDir, '.nvm', 'versions', 'node');
    for (const version of readdirSync(nvmNodeDir).sort().reverse()) {
      dirs.push(join(nvmNodeDir, version, 'bin'));
    }
  } catch {}
  return [...new Set(dirs)];
}

/**
 * 组装 dsh 子进程运行时：DSH_HOME、网关凭据环境变量、PATH（保证 shebang 的 node 可解析）、
 * 精简 --patch 文件与启动参数。ACP bus 与 headless 兜底共用，保证两条通道配置一致。
 */
export function prepareDshRuntime(env = process.env, options = {}) {
  const homeDir = options.homeDir || homedir();
  const home = resolveDshHome(env, homeDir);
  const credential = readDshAccountKey(home);
  const patch = buildDshPatchContent(home);
  const patchDir = options.patchDir || join(tmpdir(), 'agenthub-dsh-acp');
  let patchFile = null;
  if (patch.content) {
    mkdirSync(patchDir, { recursive: true, mode: 0o700 });
    patchFile = join(patchDir, PATCH_FILE_NAME);
    writeFileSync(patchFile, patch.content, { mode: 0o600 });
  }

  const binDir = options.bin ? dirname(options.bin) : '';
  const childEnv = {
    ...env,
    DSH_HOME: home,
    PATH: dshCandidatePathDirs(env, homeDir, binDir).join(delimiter),
  };
  // 仅在确实读到账号 key 且用户未显式配置时注入。
  if (credential?.apiKey && !env.AI_SERVER_API_KEY) childEnv.AI_SERVER_API_KEY = credential.apiKey;

  return {
    home,
    patchFile,
    patchSource: patch.source,
    patchWarning: patch.warning,
    model: patch.model || null,
    credentialPresent: Boolean(credential?.apiKey),
    credentialExpiresAt: credential?.expiresAt || null,
    env: childEnv,
    acpArgs: ['--profile', 'acp', ...(patchFile ? ['--patch', patchFile] : [])],
    headlessArgs: ['--profile', 'headless', ...(patchFile ? ['--patch', patchFile] : [])],
  };
}

function shortId(id) {
  return String(id || '').slice(0, 8) || '(空)';
}

/** 把 ACP RPC 错误或 headless 错误事件归一化为带 HTTP 状态码的 Fault。 */
export function friendlyDshError(error, sessionId = '', phase = 'prompt') {
  if (error?.status === 499) return new Fault(499, error.message || '已被手动打断');
  if (phase === 'prompt' && error?.status === 504) {
    return new Fault(504, '如意 / dsh ACP 执行超时，请检查会话后重试');
  }
  const code = error?.code ?? error?.rpcError?.code;
  const raw = String(error?.message ?? error ?? '未知错误');
  if (/already active/i.test(raw)) {
    return new Fault(409, `如意会话 ${shortId(sessionId)} 正被占用（可能正在如意 AI 桌面端打开，或已被另一个 Hub 任务续接），请在如意中关闭该会话标签后重试，或用 @ 交接派发到新会话`);
  }
  if (/not resumable|session not found|does not exist|no persisted session|unknown session/i.test(raw)) {
    return new Fault(404, `如意会话 ${shortId(sessionId)} 不存在或已被清理，无法续接`);
  }
  if (/cwd does not match/i.test(raw)) {
    return new Fault(409, '如意会话记录的工作目录与当前工作目录不一致，无法续接（' + raw + '）');
  }
  if (/\b40[13]\b|invalid_api_key|unauthorized|forbidden|invalid\s+(api\s*)?key|authentication\s+(failed|required)|login required/i.test(raw)) {
    return new Fault(401, '如意账号凭据失效或网关拒绝访问，请打开「如意 AI」重新登录后再试（Hub 不保存账号密码，仅读取本机登录态）');
  }
  if (/\b429\b|rate limit|too many requests/i.test(raw)) {
    return new Fault(429, '如意模型网关限流（429），请稍后再试');
  }
  if (code === -32602) return new Fault(400, '如意 / dsh ACP 参数错误：' + raw);
  if (code === -32603) {
    if (/\b5\d\d\b|gateway|upstream|fetch failed|network|ECONN|ENOTFOUND|timeout/i.test(raw)) {
      return new Fault(502, '如意模型网关或网络异常：' + raw);
    }
    return new Fault(502, '如意 / dsh ACP 内部错误：' + raw);
  }
  if (error instanceof Fault) return error;
  return new Fault(502, '如意 / dsh 调用失败：' + raw);
}

export function realpathSafe(target) {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/**
 * 解析 `dsh --profile headless --json` 的 NDJSON 输出。
 * 实测事件：`session`（sessionId/cwd）、`status`（phase/turn/usage）、
 * `final`（text/reason，成功时 text 为完整答案）、`error`（message）。
 * 不同版本可能有流式 delta/message 事件，这里做宽容兜底。
 */
export function parseDshHeadlessOutput(stdout, stderr = '', exitCode = 0, cliSession = '') {
  const raw = String(stdout || '');
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let finalText = '';
  let finalError = null;
  let sessionId = '';
  const deltaChunks = [];

  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'session' && ev.sessionId) sessionId = String(ev.sessionId);
    if (ev.type === 'error' && ev.message) {
      finalError = { message: String(ev.message), code: ev.code || '' };
    }
    if (ev.type === 'final') {
      if (typeof ev.text === 'string' && ev.text.trim()) finalText = ev.text;
      const reason = ev.reason || {};
      if (reason.kind === 'error' || reason.error) {
        finalError = {
          message: reason.error?.message || reason.message || ev.message || 'headless 执行失败',
          code: reason.error?.code || reason.code || ev.code || '',
        };
      }
      if (ev.sessionId) sessionId = String(ev.sessionId);
    }
    if (ev.type !== 'final' && ev.type !== 'error' && /delta|chunk|message|text/i.test(String(ev.type || ''))) {
      const delta = ev.delta?.text ?? (typeof ev.delta === 'string' ? ev.delta : '') ?? ev.text;
      if (typeof delta === 'string' && delta) deltaChunks.push(delta);
    }
  }

  if (finalError) throw friendlyDshError(finalError, sessionId || cliSession, 'headless');
  if (finalText.trim()) return { text: finalText.trim(), cliSession: sessionId || cliSession };
  if (deltaChunks.length) return { text: deltaChunks.join('').trim(), cliSession: sessionId || cliSession };

  const plain = raw.trim();
  if (plain && !lines.some(line => line.startsWith('{'))) {
    return { text: plain, cliSession: sessionId || cliSession };
  }
  if (exitCode !== 0) {
    const tail = String(stderr || '').trim().slice(-400);
    throw friendlyDshError({ message: tail || `dsh headless 退出码 ${exitCode}`, code: '' }, sessionId || cliSession, 'headless');
  }
  throw new Fault(502, '如意 / dsh headless 未返回文本结果');
}
