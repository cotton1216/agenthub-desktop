import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, delimiter, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { Fault } from './store.mjs';
import { hubEnv } from './env-compat.mjs';

export function doubaoPrompt(card) {
  return '仅执行纯文本演练。不要调用工具、读取或写入文件、访问外部链接或执行命令。仅使用以下样例，直接给出可供独立验收的完整文本结果。\n\n' + card;
}

export async function findDoubao(env = process.env) {
  const override = hubEnv('AGENTHUB_DOUBAO_CLI', env);
  if (override && !isAbsolute(override)) throw new Fault(400,'豆包 CLI 路径必须是绝对路径');
  const candidates = override ? [override] :
    [...(env.PATH || '').split(delimiter).filter(isAbsolute), join(homedir(),'.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
      .map(dir=>join(dir,'doubao'));
  for (const path of candidates) {
    try { await access(path,constants.X_OK); return path; } catch {}
  }
  throw new Fault(400,'找不到豆包 CLI。请在能运行 doubao 的终端启动桌面端，或设置 COMPERE_DOUBAO_CLI。');
}

export function parseDoubao(stdout) {
  let output;
  try { output = JSON.parse(stdout); } catch { throw new Fault(502,'豆包没有返回有效 JSON，未回填结果'); }
  if (output?.type !== 'result' || output.subtype !== 'success' || output.is_error !== false ||
      output.result?.type !== 'text' || typeof output.result.content !== 'string' ||
      !output.result.content.trim() || output.tool_calls_truncated !== false ||
      !Array.isArray(output.tool_calls) || output.tool_calls.length !== 0 ||
      !/^[a-zA-Z0-9_-]{1,120}$/.test(String(output.session_id ?? '')))
    throw new Fault(502,'豆包未返回可用于纯文本演练的结果，未回填');
  if (output.result.content.length > 16_000) throw new Fault(502,'豆包结果超过演练长度限制，未回填');
  return {session:String(output.session_id), text:output.result.content.trim()};
}

export async function runDoubao({cli, root, prompt, timeout = 120_000}) {
  await mkdir(root,{recursive:true,mode:0o700});
  const cwd = await mkdtemp(join(root,'run-'));
  // No shell, no resume/continue, no inherited app secrets or bypass flags.
  const env = {HOME:homedir(), PATH:[dirname(cli),
    '/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'].join(delimiter), LANG:'en_US.UTF-8'};
  return new Promise((resolve,reject)=>{
    const grouped = process.platform !== 'win32';
    const child = spawn(cli,['-C',cwd,'-p','-','--permission-mode','ask_always','--output-format','json'],{
      cwd, env, stdio:['pipe','pipe','pipe'], detached:grouped, windowsHide:true
    });
    let bytes = 0, failure, killer;
    const chunks = [];
    const kill = signal => {
      if (!child.pid) return;
      try { if (grouped) process.kill(-child.pid,signal); else child.kill(signal); } catch {}
    };
    const abort = message => {
      if (failure) return;
      failure = new Fault(502,message);
      kill('SIGTERM');
      killer = setTimeout(()=>kill('SIGKILL'),1000);
      killer.unref();
    };
    const timer = setTimeout(()=>abort('豆包执行超时；请先核对豆包侧是否仍在运行，再重试或改用手动'),timeout);
    child.stdout.on('data',chunk=>{
      bytes += chunk.length;
      if (bytes > 256_000) abort('豆包输出超限，已停止本机调用');
      else if (!failure) chunks.push(chunk);
    });
    child.stderr.resume(); // do not store vendor diagnostics that may contain account information
    child.stdin.on('error',()=>{});
    child.once('error',()=>{failure ??= new Fault(502,'无法启动豆包 CLI，请检查安装和登录状态');});
    child.once('close',code=>{
      clearTimeout(timer); clearTimeout(killer);
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Fault(502,'豆包 CLI 执行失败；请检查登录、网络或权限提示'));
      try { resolve(parseDoubao(Buffer.concat(chunks).toString('utf8'))); } catch(error) { reject(error); }
    });
    child.stdin.end(prompt,'utf8');
  });
}
