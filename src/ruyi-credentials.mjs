import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { hubEnv } from './env-compat.mjs';

/**
 * 如意（dsh）模型凭证只读解析。
 *
 * 背景：如意 ACP 子进程由 Compere 拉起，`llm-pi-ai` provider `aiServer` 的
 * `apiKeyEnv` 指向 `AI_SERVER_API_KEY`。dsh 的 credentials 服务在存在时只走
 * `$DSH_HOME/.credentials.yaml` 的 `refs` / `records`，不回退 process.env；
 * 因此 Compere 也要能只读地判断凭证是否就位，并在需要时把同一把 key 注入子进程环境，
 * 让「凭证服务不可用」的旧 profile 也能走 env 兜底。
 *
 * 安全红线：本模块只在本机主进程内读取；`resolveRuyiCredentials()` 返回的 `key`
 * 仅用于注入子进程 env，严禁写日志、写补丁、经 IPC/网络下发；面向界面的
 * `checkRuyiCredentials()` 只返回是否就位与来源，绝不返回明文。
 */

const DSH_ENTRY_CANDIDATES = [
  '/Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
  join(homedir(), 'Applications/如意AI.app/Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'),
];

export function defaultRuyiYamlParse() {
  for (const entry of DSH_ENTRY_CANDIDATES) {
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

export function defaultRuyiHome(env = process.env, homeDir = homedir()) {
  return String(hubEnv('AGENTHUB_RUYI_HOME', env) || '').trim() || join(homeDir, '.xianxingtong');
}

function asSecretString(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    if (typeof value.value === 'string') return value.value.trim();
    if (typeof value.secret === 'string') return value.secret.trim();
  }
  return '';
}

/** 从解析后的 YAML 对象里取 AI_SERVER_API_KEY（refs 优先，其次 account 记录里的 apiKey）。 */
export function pickRuyiCredentialFromDoc(doc) {
  if (!doc || typeof doc !== 'object') return '';
  const refs = doc.refs || doc.credentials?.refs || {};
  const fromRef = asSecretString(refs.AI_SERVER_API_KEY);
  if (fromRef) return fromRef;
  const records = doc.records || doc.credentials?.records || {};
  const account = records['ai-server-account/account'] || records['ai-server-account'];
  const nested = account?.payload?.apiKey?.value
    || account?.payload?.apiKey
    || account?.apiKey?.value
    || account?.apiKey;
  return asSecretString(nested);
}

/** 无 yaml 解析器时的保守正则兜底：只认明显的密钥赋值，避免误抓 JWT。 */
function pickRuyiCredentialFromText(text) {
  const refMatch = String(text || '').match(/^\s*AI_SERVER_API_KEY\s*:\s*["']?([A-Za-z0-9_.\-]{16,})["']?\s*$/m);
  if (refMatch?.[1]) return refMatch[1];
  const blockMatch = String(text || '').match(/apiKey\s*:\s*\n\s*value\s*:\s*["']?([A-Za-z0-9_.\-]{16,})["']?/);
  if (blockMatch?.[1]) return blockMatch[1];
  return '';
}

function readDotenvKey(file) {
  try {
    if (!existsSync(file)) return '';
    const text = readFileSync(file, 'utf8');
    const m = text.match(/^\s*(?:export\s+)?AI_SERVER_API_KEY\s*=\s*["']?([^\s"'#]+)["']?/m);
    return m?.[1]?.trim() || '';
  } catch {
    return '';
  }
}

/**
 * 解析当前可用的如意模型凭证。
 * @returns {{key:string, source:''|'env'|'file'|'dotenv', ruyiHome:string, filePresent:boolean, fileReadable:boolean}}
 */
export function resolveRuyiCredentials({
  ruyiHome = '',
  homeDir = homedir(),
  env = process.env,
  yamlParse = defaultRuyiYamlParse(),
} = {}) {
  const home = String(ruyiHome || defaultRuyiHome(env, homeDir));
  const envKey = String(env.AI_SERVER_API_KEY || '').trim();
  if (envKey) return { key: envKey, source: 'env', ruyiHome: home, filePresent: false, fileReadable: false };

  const credFile = join(home, '.credentials.yaml');
  let filePresent = false;
  let fileReadable = false;
  let fileKey = '';
  try {
    if (existsSync(credFile)) {
      filePresent = true;
      const text = readFileSync(credFile, 'utf8');
      fileReadable = true;
      let doc = null;
      if (typeof yamlParse === 'function') {
        try { doc = yamlParse(text); } catch { doc = null; }
      }
      fileKey = pickRuyiCredentialFromDoc(doc) || pickRuyiCredentialFromText(text);
    }
  } catch {
    fileReadable = false;
  }
  if (fileKey) return { key: fileKey, source: 'file', ruyiHome: home, filePresent, fileReadable };

  const dotenvKey = readDotenvKey(join(home, '.env'));
  if (dotenvKey) return { key: dotenvKey, source: 'dotenv', ruyiHome: home, filePresent, fileReadable };

  return { key: '', source: '', ruyiHome: home, filePresent, fileReadable };
}

/** 面向界面/恢复预检的安全状态（不含明文 key）。 */
export function checkRuyiCredentials(options = {}) {
  const resolved = resolveRuyiCredentials(options);
  if (resolved.key) {
    return { ready: true, source: resolved.source, ruyiHome: resolved.ruyiHome, filePresent: resolved.filePresent };
  }
  return {
    ready: false,
    source: '',
    ruyiHome: resolved.ruyiHome,
    filePresent: resolved.filePresent,
    fileReadable: resolved.fileReadable,
    reason: resolved.filePresent
      ? 'credentials-file-present-but-key-missing'
      : 'credentials-file-missing',
  };
}
