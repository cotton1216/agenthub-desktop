import { spawn } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { Fault } from './store.mjs';
import { parseDshHeadlessOutput, friendlyDshError } from './dsh-common.mjs';

export const AUTO_CLI_SESSION = 'auto';

const SPECS = {
  codex: {
    name: 'Codex',
    bin: 'codex',
    envKey: 'AGENTHUB_CODEX_CLI',
    args: ({ cliSession, outFile }) => cliSession === AUTO_CLI_SESSION
      ? ['exec', '--json', '--skip-git-repo-check', '-o', outFile, '-']
      : ['exec', 'resume', '--all', '--skip-git-repo-check', '-o', outFile, cliSession, '-'],
    outputFile: true,
  },
  doubao: {
    name: '豆包',
    bin: 'doubao',
    envKey: 'AGENTHUB_DOUBAO_CLI',
    args: ({ cliSession, workdir, permissionMode, outputFormat }) => cliSession === AUTO_CLI_SESSION
      ? ['-C', workdir, '-p', '-', '--permission-mode', permissionMode || 'ask_risky', '--output-format', outputFormat || 'json']
      : ['-C', workdir, '--resume', cliSession, '--permission-mode', permissionMode || 'ask_risky', '-p', '-', '--output-format', outputFormat || 'json'],
    outputFile: false,
  },
  // 如意（xianxingtong，dsh 二开）/ 官方 DeepSeek Harness 的 headless 一次性通道，
  // 作为常驻 `dsh --profile acp` 不可用时的兜底；--patch 由 dsh-acp-bus 运行时生成。
  dsh: {
    name: '如意/dsh',
    bin: 'dsh',
    envKey: 'AGENTHUB_DSH_CLI',
    args: ({ cliSession, patchFile }) => {
      const args = ['--profile', 'headless'];
      if (patchFile) args.push('--patch', patchFile);
      args.push('--json', '--permission-mode', 'workspace-write', '--approval-policy', 'never');
      if (cliSession && cliSession !== AUTO_CLI_SESSION) args.push('--session-id', cliSession);
      args.push('-');
      return args;
    },
    outputFile: false,
  },
};

const MAX_OUTPUT_BYTES = 256_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export function isExecutableBinary(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch { return false; }
}

export function candidateBinDirs(env = process.env) {
  const home = env.HOME || homedir();
  const nvmRoot = join(home, '.nvm/versions/node');
  let nvmBins = [];
  try {
    nvmBins = readdirSync(nvmRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^v\d+/.test(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => {
        const pa = a.slice(1).split('.').map(Number);
        const pb = b.slice(1).split('.').map(Number);
        for (let i = 0; i < 3; i++) {
          if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
        }
        return 0;
      })
      .slice(0, 8)
      .map(version => join(nvmRoot, version, 'bin'));
  } catch {}
  return [
    ...String(env.AGENTHUB_EXTRA_BIN_DIRS || '').split(delimiter).filter(isAbsolute),
    ...(env.PATH || '').split(delimiter).filter(isAbsolute),
    ...nvmBins,
    join(home, '.local/bin'),
    join(home, '.volta/bin'),
    join(home, '.bun/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter((dir, index, list) => list.indexOf(dir) === index);
}

export function findCliBinary(bin, env = process.env) {
  for (const dir of candidateBinDirs(env)) {
    const candidate = join(dir, bin);
    if (isExecutableBinary(candidate)) return candidate;
  }
  return null;
}

export function resolveCli(adapter, env = process.env) {
  const spec = SPECS[adapter];
  if (!spec) throw new Fault(400, '不支持的 CLI 类型');
  const override = env[spec.envKey];
  const executable = isExecutableBinary;
  if (override) {
    if (!isAbsolute(override)) throw new Fault(400, spec.name + ' CLI 路径必须是绝对路径');
    if (executable(override)) return override;
    throw new Fault(400, '找不到' + spec.name + ' CLI：' + override);
  }
  const found = findCliBinary(spec.bin, env);
  if (found) return found;
  throw new Fault(400, '找不到' + spec.name + ' CLI。请在能运行 ' + spec.bin + ' 的终端启动桌面端，或设置 ' + spec.envKey + '。');
}

export function bridgePrompt(task) {
  const from = task.thread_id
    ? (task.sender_label || task.sender_label_direct || '会话成员')
    : (task.sender_label_direct || '会话成员');
  const lines = [
    '你正在通过 AgentHub Desktop 接收消息，并代当前会话回复。',
    task.thread_id
      ? '上下文：项目集会话「' + (task.thread_title || '会话') + '」'
      : '上下文：点对点消息',
    ...(task.wp ? ['关联 WP：' + task.wp + (task.phase ? '（' + task.phase + '）' : '')] : []),
    '发件人：' + from,
    '消息正文：',
    String(task.body ?? ''),
    '',
    '请直接处理并给出可回传给发件人的最终答复。不要尝试调用 AgentHub 接口，最终答复会自动写回 AgentHub。',
  ];
  return lines.join('\n');
}

export async function runCliTurn({
  adapter, bin, cliSession, workdir, prompt, env = process.env,
  timeoutMs = DEFAULT_TIMEOUT_MS, idleTimeoutMs = 0, signal, onEvent, permissionMode, outputFormat, patchFile,
}) {
  const spec = SPECS[adapter];
  if (!spec) throw new Fault(400, '不支持的 CLI 类型');
  if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到' + spec.name + ' CLI');
  if (signal?.aborted) throw new Fault(499, signal.reason || '已被手动打断');
  const outputDir = await mkdtemp(join(tmpdir(), 'agenthub-cli-bridge-'));
  const outFile = spec.outputFile ? join(outputDir, 'last-message.txt') : null;
  try {
    const args = spec.args({ cliSession, workdir, outFile, permissionMode, outputFormat, patchFile });
    const result = await spawnTurn({ command: bin, args, cwd: workdir, env, label: spec.name, prompt, outFile, timeoutMs, idleTimeoutMs, signal, onEvent });
    if (adapter === 'codex') return parseCodexTurnResult(result, cliSession);
    if (adapter === 'dsh') return parseDshHeadlessOutput(result.stdout, '', 0, cliSession);
    return parseDoubaoTurnResult(result, cliSession, spec.name);
  } catch (error) {
    // dsh headless 非零退出时 stdout 仍可能有 type:error / final.reason.error 结构化事件，
    // 优先解析为带中文提示与状态码的 Fault（401/404/409/429…），解析不了再用通用错误。
    if (adapter === 'dsh' && (error?.stdout || error?.stderr)) {
      try {
        return parseDshHeadlessOutput(error.stdout || '', error.stderr || '', error.exitCode || 1, cliSession);
      } catch (normalized) {
        if (normalized instanceof Fault) throw normalized;
      }
      if (error?.stderr) throw friendlyDshError({ message: error.stderr, code: '' }, cliSession, 'headless');
    }
    throw error;
  } finally {
    await rm(outputDir, { recursive: true, force: true }).catch(() => {});
  }
}

function spawnTurn({ command, args, cwd, env, label, prompt, outFile, timeoutMs, idleTimeoutMs = 0, signal, onEvent }) {
  return new Promise((resolve, reject) => {
    let failure;
    let settled = false;
    let killer;
    let bytes = 0;
    const chunks = [];
    const errChunks = [];
    let errBytes = 0;
    const grouped = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: grouped,
      windowsHide: true,
    });
    const kill = sig => {
      if (!child.pid) return;
      try { if (grouped) process.kill(-child.pid, sig); else child.kill(sig); } catch {}
    };
    const fail = (message, status = 502) => {
      if (failure || settled) return;
      failure = new Fault(status, message);
      kill('SIGTERM');
      killer = setTimeout(() => kill('SIGKILL'), 1000);
      killer.unref?.();
    };
    const onAbort = () => fail(signal?.reason || '已被手动打断', 499);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => fail(label + ' CLI 执行超时（超过 ' + Math.round(Math.max(1000, timeoutMs || DEFAULT_TIMEOUT_MS) / 60000) + ' 分钟），已自动停止'), Math.max(1000, timeoutMs || DEFAULT_TIMEOUT_MS));
    timer.unref?.();
    let idleTimer = null;
    const idleMs = Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : 0;
    const resetIdle = () => {
      if (!idleMs) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(label + ' CLI 超过 ' + (idleMs >= 60000 ? Math.round(idleMs / 60000) + ' 分钟' : Math.round(idleMs / 1000) + ' 秒') + '没有任何输出，已自动停止'), idleMs);
      idleTimer.unref?.();
    };
    resetIdle();
    let lineCarry = '';
    const emitLine = line => {
      if (!onEvent) return;
      try { onEvent(line); } catch {}
    };
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(killer);
      if (idleTimer) clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    child.stdout.on('data', chunk => {
      resetIdle();
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) fail(label + ' CLI 输出超限，已停止调用');
      else if (!failure) {
        chunks.push(chunk);
        if (onEvent) {
          lineCarry += chunk.toString('utf8');
          const parts = lineCarry.split('\n');
          lineCarry = parts.pop() || '';
          for (const line of parts) if (line.trim()) emitLine(line);
        }
      }
    });
    child.stderr.on('data', chunk => {
      resetIdle();
      errBytes += chunk.length;
      if (errBytes <= 64_000) errChunks.push(chunk);
    });
    child.stdin.on('error', () => {});
    child.once('error', error => {
      if (failure) return;
      failure = error.code === 'ENOENT'
        ? new Fault(400, '无法启动' + label + ' CLI，请检查安装路径和可执行权限')
        : new Fault(502, '无法启动' + label + ' CLI，请检查安装和登录状态');
      kill('SIGTERM');
    });
    child.once('close', async code => {
      cleanup();
      if (settled) return;
      settled = true;
      if (lineCarry.trim() && !failure) emitLine(lineCarry);
      if (failure) return reject(failure);
      if (code !== 0) {
        const stdoutText = Buffer.concat(chunks).toString('utf8');
        const stderrRaw = Buffer.concat(errChunks).toString('utf8');
        const stderrText = stderrRaw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim().split('\n').filter(Boolean).slice(-3).join('；').slice(0, 300);
        const failure = new Fault(502, label + ' CLI 执行失败（退出码 ' + code + '）' + (stderrText ? '：' + stderrText : '；请检查登录、网络或权限提示'));
        failure.stdout = stdoutText;
        failure.stderr = stderrRaw;
        failure.exitCode = code;
        return reject(failure);
      }
      try {
        let lastMessage = '';
        if (outFile) {
          try { lastMessage = (await readFile(outFile, 'utf8')).trim(); } catch {}
        }
        resolve({ stdout: Buffer.concat(chunks).toString('utf8'), lastMessage });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(prompt, 'utf8');
  });
}


function parseCodexTurnResult(result, cliSession) {
  const stdout = result.stdout;
  const lastMessage = result.lastMessage;
  const lines = String(stdout || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{'));
  let createdId = '';
  let lastAgentText = '';
  for (const line of lines) {
    try {
      const event = JSON.parse(line);
      if (event?.type === 'thread.started' && event.thread_id && !createdId) createdId = String(event.thread_id);
      if (event?.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
        lastAgentText = event.item.text;
      }
    } catch {}
  }
  const sessionId = cliSession === AUTO_CLI_SESSION ? createdId : cliSession;
  if (!sessionId || sessionId === AUTO_CLI_SESSION) throw new Fault(502, 'Codex 新建会话未返回会话 ID，未回写');
  return { text: lastMessage || lastAgentText || (lines.length ? '' : stdout.trim()), cliSession: sessionId };
}

function parseDoubaoTurnResult(result, cliSession, label) {
  const raw = result.stdout;
  const lastMessage = result.lastMessage;
  const lines = String(raw || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{'));
  let payload = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed?.type === 'result') { payload = parsed; break; }
    } catch {}
  }
  if (!payload) {
    if (raw.trim()) return { text: raw.trim(), cliSession };
    throw new Fault(502, label + ' CLI 未返回有效 JSON 结果');
  }
  if (payload.is_error !== false || payload.subtype !== 'success') {
    throw new Fault(502, label + ' CLI 返回失败：' + (payload.errors?.[0] || payload.error?.message || '未知错误'));
  }
  const content = typeof payload.result === 'string' ? payload.result : payload.result?.content;
  const text = String(content ?? lastMessage ?? '').trim();
  const sessionId = String(payload.session_id || (cliSession !== AUTO_CLI_SESSION ? cliSession : ''));
  if (!sessionId || sessionId === AUTO_CLI_SESSION) throw new Fault(502, label + ' 新建会话未返回会话 ID，未回写');
  return { text, cliSession: sessionId };
}
