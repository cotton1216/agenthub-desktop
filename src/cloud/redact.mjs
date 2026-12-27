/**
 * 云端同步脱敏与工作目录映射工具（纯函数、零外部依赖）。
 * 脱敏原则：宁可多掩码疑似凭据，也不让真实 Token / 私钥上传到服务器；保留键名与上下文可读性。
 */

const SECRET_RULES = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: () => '[已脱敏私钥块]' },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replace: () => '<REDACTED_JWT>' },
  { name: 'sk', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g, replace: () => 'sk-<REDACTED>' },
  { name: 'gh', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replace: () => 'gh_<REDACTED>' },
  { name: 'slack', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: () => 'xox-<REDACTED>' },
  { name: 'aws-ak', re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => 'AKIA<REDACTED>' },
  { name: 'ah-token', re: /\bahcs_[A-Za-z0-9_-]{20,}\b/g, replace: () => 'ahcs_<REDACTED>' },
  { name: 'bearer', re: /\b(Bearer\s+)[A-Za-z0-9._~+-]{20,}\b/g, replace: (_m, p1) => `${p1}<REDACTED>` },
  {
    name: 'kv-secret',
    re: /\b(api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key)\b(\s*[=:]\s*)("?)([^\s"'`]{10,})\3/gi,
    replace: (m, key, sep, q, val) => (/^(<|your[-_]|xxx|\*+|\$\{)/i.test(val) ? m : `${key}${sep}${q}<REDACTED>${q}`),
  },
];

export function redactSecretsWithCount(input) {
  let text = String(input ?? '');
  let count = 0;
  for (const rule of SECRET_RULES) {
    text = text.replace(rule.re, (...args) => { count += 1; return rule.replace(...args); });
  }
  return { text, count };
}

export function redactSecrets(input) {
  return redactSecretsWithCount(input).text;
}

function normSlashes(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

/**
 * 按最长前缀匹配做工作目录映射（如 /Users/binny/workspace-sdd → D:/code 或 Windows 盘符路径）。
 * 大小写只在盘符段（如 C:/）做不敏感匹配，避免误改 Linux 大小写敏感目录。
 */
export function applyCwdMap(inputPath, cwdMap = []) {
  const raw = String(inputPath || '').trim();
  if (!raw) return { path: '', matched: false, from: '', to: '' };
  const norm = normSlashes(raw);
  const rules = (Array.isArray(cwdMap) ? cwdMap : [])
    .map(r => ({ from: normSlashes(r?.from || ''), to: String(r?.to || '').trim().replace(/\\/g, '/').replace(/\/+$/, '') }))
    .filter(r => r.from && r.from !== '/' && r.to)
    .sort((a, b) => b.from.length - a.from.length);
  const isWin = /^[A-Za-z]:/.test(norm) || /^[A-Za-z]:/.test(rules[0]?.from || '');
  for (const rule of rules) {
    const a = isWin ? norm.toLowerCase() : norm;
    const b = isWin ? rule.from.toLowerCase() : rule.from;
    if (a === b || a.startsWith(b + '/')) {
      const suffix = norm.slice(rule.from.length).replace(/^\/+/, '');
      const targetSep = /^[A-Za-z]:/.test(rule.to) ? '\\' : '/';
      const toNorm = rule.to.replace(/\\/g, '/').replace(/\/+$/, '');
      const joined = suffix ? `${toNorm}/${suffix}` : toNorm;
      const finalPath = targetSep === '\\' ? joined.replace(/\//g, '\\') : joined;
      return { path: finalPath, matched: true, from: rule.from, to: rule.to };
    }
  }
  return { path: raw, matched: false, from: '', to: '' };
}
