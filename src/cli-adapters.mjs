import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { Fault } from './store.mjs';

const SPECS = {
  codex: {
    name: 'Codex',
    bin: 'codex',
    envKey: 'AGENTHUB_CODEX_CLI',
    args: ({ cliSession, outFile }) => ['exec', 'resume', '--all', '-o', outFile, cliSession, '-'],
    outputFile: true,
  },
  doubao: {
    name: '豆包',
    bin: 'doubao',
    envKey: 'AGENTHUB_DOUBAO_CLI',
    args: ({ cliSession, workdir }) => ['-C', workdir, '--resume', cliSession, '--permission-mode', 'ask_risky', '-p', '-', '--output-format', 'text'],
    outputFile: false,
  },
};

const MAX_OUTPUT_BYTES = 256_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export function resolveCli(adapter, env = process.env) {
  const spec = SPECS[adapter];
  if (!spec) throw new Fault(400, '不支持的 CLI 类型');
  const override = env[spec.envKey];
  const executable = path => {
    try { accessSync(path, constants.X_OK); return true; } catch { return false; }
  };
  if (override) {
    if (!isAbsolute(override)) throw new Fault(400, spec.name + ' CLI 路径必须是绝对路径');
    if (executable(override)) return override;
    throw new Fault(400, '找不到' + spec.name + ' CLI：' + override);
  }
  const dirs = [
    ...(env.PATH || '').split(delimiter).filter(isAbsolute),
    join(homedir(), '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter((dir, index, list) => list.indexOf(dir) === index);
  for (const dir of dirs) {
    const candidate = join(dir, spec.bin);
    if (executable(candidate)) return candidate;
  }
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
  timeoutMs = DEFAULT_TIMEOUT_MS, signal,
}) {
  const spec = SPECS[adapter];
  if (!spec) throw new Fault(400, '不支持的 CLI 类型');
  if (!bin || typeof bin !== 'string') throw new Fault(400, '未找到' + spec.name + ' CLI');
  if (signal?.aborted) throw new Fault(502, signal.reason || '执行已中止');
  const outputDir = await mkdtemp(join(tmpdir(), 'agenthub-cli-bridge-'));
  const outFile = spec.outputFile ? join(outputDir, 'last-message.txt') : null;
  try {
    const args = spec.args({ cliSession, workdir, outFile });
    return await spawnTurn({ command: bin, args, cwd: workdir, env, label: spec.name, prompt, outFile, timeoutMs, signal });
  } finally {
    await rm(outputDir, { recursive: true, force: true }).catch(() => {});
  }
}

function spawnTurn({ command, args, cwd, env, label, prompt, outFile, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    let failure;
    let settled = false;
    let killer;
    let bytes = 0;
    const chunks = [];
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
    const onAbort = () => fail(signal?.reason || '执行已中止');
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => fail(label + ' CLI 执行超时，请检查会话后重试'), Math.max(1000, timeoutMs || DEFAULT_TIMEOUT_MS));
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(killer);
      signal?.removeEventListener('abort', onAbort);
    };
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) fail(label + ' CLI 输出超限，已停止调用');
      else if (!failure) chunks.push(chunk);
    });
    child.stderr.resume();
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
      if (failure) return reject(failure);
      if (code !== 0) {
        return reject(new Fault(502, label + ' CLI 执行失败（退出码 ' + code + '）；请检查登录、网络或权限提示'));
      }
      try {
        let text = '';
        if (outFile) {
          try { text = await readFile(outFile, 'utf8'); } catch {}
        }
        if (!text.trim()) text = Buffer.concat(chunks).toString('utf8');
        resolve(text.trim());
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(prompt, 'utf8');
  });
}
