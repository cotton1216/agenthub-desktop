// 双实例契约比对：对同一份云库副本，分别请求「线上原版 Node bundle」与「Go 重写」实例，
// 比对只读 JSON 接口的字段/数据一致性，以及静态资源指纹。
//
// 用法（两个实例分别用同一快照副本启动，端口不同）：
//   BASE_NODE=http://127.0.0.1:14383 BASE_GO=http://127.0.0.1:14384 \
//     node smoke-parity.mjs
// token 默认读 ~/.compere/cloud-sync.json，也可用 AH_TOKEN 覆盖（勿打印明文）。
//
// 说明：消息 html 由 markdown-it（Node）与 goldmark（Go）分别渲染。严格比对时把 html 字段
// 整体替换为常量哨兵（不参与字段 diff，避免渲染器差异被误判为数据不一致）；随后单独统计
// html 三档：字节一致 / 仅结构签名一致（空白或转义差异）/ 结构签名差异（需人工排查）。
// 其余 JSON 字段（含条数、id、时间、meta 等）必须严格相等。
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const BASE_NODE = process.env.BASE_NODE || 'http://127.0.0.1:43831';
const BASE_GO = process.env.BASE_GO || 'http://127.0.0.1:43832';
function resolveToken() {
  if (process.env.AH_TOKEN) return process.env.AH_TOKEN;
  try {
    return JSON.parse(readFileSync(join(homedir(), '.compere', 'cloud-sync.json'), 'utf8')).token;
  } catch {
    return '';
  }
}
const token = resolveToken();
if (!token) {
  console.error('缺少 token：设置 AH_TOKEN 或准备 ~/.compere/cloud-sync.json');
  process.exit(2);
}
const H = { Authorization: 'Bearer ' + token };
const md5 = (s) => createHash('md5').update(s).digest('hex');

async function req(base, path, { auth = true, raw = false } = {}) {
  const r = await fetch(base + path, { headers: auth ? H : {} });
  const txt = await r.text();
  if (raw) return { status: r.status, txt, headers: r.headers };
  let j = null;
  try { j = JSON.parse(txt); } catch {}
  return { status: r.status, j, txt, headers: r.headers };
}

// 运行时易变字段（healthz 的连接数/时间、stage 标记）不参与严格比对。
const VOLATILE_KEYS = new Set(['serverTime', 'onlineHosts', 'activeClients', 'stage']);
// 渲染产物字段：严格比对时替换为常量哨兵，html 差异另行统计。
const HTML_KEYS = new Set(['html', 'renderedHtml', 'previewHtml']);
const HTML_SENTINEL = '__HTML_FIELD__';

function htmlSignature(s) {
  if (typeof s !== 'string') return null;
  const tags = {};
  for (const m of s.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)) tags[m[1].toLowerCase()] = (tags[m[1].toLowerCase()] || 0) + 1;
  const classes = new Set();
  for (const m of s.matchAll(/class="([^"]*)"/g)) for (const c of m[1].split(/\s+/).filter(Boolean)) classes.add(c);
  return { len: s.length, tags, classes: [...classes].sort() };
}

// 递归归一化：删除易变键；html 字符串字段替换为常量哨兵（两侧都存在即视为结构一致）。
function norm(v, path = '') {
  if (Array.isArray(v)) return v.map((x, i) => norm(x, `${path}[${i}]`));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (VOLATILE_KEYS.has(k)) continue;
      if (HTML_KEYS.has(k) && typeof val === 'string') { out[k] = HTML_SENTINEL; continue; }
      out[k] = norm(val, `${path}.${k}`);
    }
    return out;
  }
  return v;
}

// 统计两个等长消息数组的 html 差异分档。
function htmlStats(nm, gm) {
  const stats = { total: 0, byteEq: 0, sigEqOnly: 0, sigDiff: 0, samples: [] };
  const min = Math.min(nm.length, gm.length);
  for (let i = 0; i < min; i++) {
    const a = nm[i]?.html, b = gm[i]?.html;
    if (typeof a !== 'string' || typeof b !== 'string') continue;
    stats.total++;
    if (a === b) { stats.byteEq++; continue; }
    if (JSON.stringify(htmlSignature(a)) === JSON.stringify(htmlSignature(b))) {
      stats.sigEqOnly++;
      continue;
    }
    stats.sigDiff++;
    if (stats.samples.length < 6) {
      stats.samples.push({
        i,
        nodeLen: a.length,
        goLen: b.length,
        role: nm[i]?.role || '',
        kind: nm[i]?.kind || '',
        nodeSig: htmlSignature(a),
        goSig: htmlSignature(b),
      });
    }
  }
  return stats;
}

function diffPaths(a, b, path = '', out = [], limit = 12) {
  if (out.length >= limit) return out;
  const ta = Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
  const tb = Array.isArray(b) ? 'array' : b === null ? 'null' : typeof b;
  if (ta !== tb) { out.push(`${path}: type ${ta} !== ${tb} (${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)})`); return out; }
  if (ta === 'array') {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} !== ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diffPaths(a[i], b[i], `${path}[${i}]`, out, limit);
    return out;
  }
  if (ta === 'object') {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of keys) {
      if (!(k in a)) out.push(`${path}.${k}: only in NODE (${JSON.stringify(b[k])?.slice(0, 80)})`);
      else if (!(k in b)) out.push(`${path}.${k}: only in GO (${JSON.stringify(a[k])?.slice(0, 80)})`);
      else diffPaths(a[k], b[k], `${path}.${k}`, out, limit);
    }
    return out;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 100)} !== ${JSON.stringify(b)?.slice(0, 100)}`);
  return out;
}

let failures = 0;
let warnings = 0;
const ok = (name, cond, extra = '') => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra));
  if (!cond) failures++;
};
const warn = (name, extra = '') => { console.log('WARN ' + name + '  ' + extra); warnings++; };

async function compareJson(name, path) {
  const [n, g] = await Promise.all([req(BASE_NODE, path), req(BASE_GO, path)]);
  if (n.status !== g.status) { ok(`${name} status`, false, `node=${n.status} go=${g.status} ${path}`); return null; }
  if (!n.j || !g.j) { ok(`${name} JSON`, false, `node=${n.status}/${n.txt.slice(0, 60)} go=${g.status}/${g.txt.slice(0, 60)}`); return null; }
  const a = norm(n.j), b = norm(g.j);
  const diffs = diffPaths(a, b);
  ok(`${name} 结构/数据一致 (${path})`, diffs.length === 0, '\n      ' + diffs.join('\n      '));
  return { n: n.j, g: g.j };
}

console.log(`NODE=${BASE_NODE}  GO=${BASE_GO}`);
const hz = await compareJson('healthz', '/healthz');
await compareJson('me', '/cloud/v1/me');
await compareJson('stats', '/cloud/v1/stats');
const sess = await compareJson('sessions', '/cloud/v1/sessions?limit=200');
const art = await compareJson('artifacts', '/cloud/v1/artifacts?limit=1000');

// 消息：取 Node 侧前 6 个会话 + 固定 PhoneRename 会话，逐会话比对（html 走签名）。
const sessions = sess?.n?.sessions || [];
const pick = sessions.slice(0, 6);
const phone = sessions.find((s) => s.originId === 'doubao:38461933238443010' || /PhoneRename/.test(s.title || ''));
if (phone && !pick.includes(phone)) pick.push(phone);
console.log(`\n-- 消息比对 ${pick.length} 个会话 --`);
for (const s of pick) {
  const q = new URLSearchParams({ deviceId: s.deviceId || '', originId: s.originId || s.id || '' });
  const path = '/cloud/v1/messages?' + q.toString();
  const [n, g] = await Promise.all([req(BASE_NODE, path), req(BASE_GO, path)]);
  const nm = n.j?.messages || [], gm = g.j?.messages || [];
  const label = `${s.originId || s.id} ${(s.title || '').slice(0, 18)}`;
  if (n.status !== 200 || g.status !== 200) { ok(`messages[${label}]`, false, `node=${n.status} go=${g.status}`); continue; }
  ok(`messages[${label}] 条数 ${nm.length}==${gm.length}`, nm.length === gm.length);
  const diffs = diffPaths(norm(nm), norm(gm), 'messages');
  ok(`messages[${label}] 非html字段一致`, diffs.length === 0, '\n      ' + diffs.slice(0, 8).join('\n      '));
  const hs = htmlStats(nm, gm);
  const tag = (s.originId || s.id || 's').replace(/[^a-z0-9]+/gi, '_').slice(0, 28);
  if (hs.sigDiff > 0) {
    warn(`messages[${label}] html 结构签名差异 ${hs.sigDiff}/${hs.total}（字节一致 ${hs.byteEq}，仅签名一致 ${hs.sigEqOnly}）`);
    for (const smp of hs.samples.slice(0, 4)) {
      const allTags = new Set([...Object.keys(smp.nodeSig.tags), ...Object.keys(smp.goSig.tags)]);
      const tagDelta = [...allTags]
        .filter((t) => (smp.nodeSig.tags[t] || 0) !== (smp.goSig.tags[t] || 0))
        .map((t) => `${t}:${smp.nodeSig.tags[t] || 0}→${smp.goSig.tags[t] || 0}`)
        .join(' ');
      console.log(`        #${smp.i} ${smp.role}/${smp.kind} len ${smp.nodeLen}→${smp.goLen} 标签差[${tagDelta || '无'}]`);
      if (process.env.DUMP_HTML) {
        writeFileSync(`/tmp/parity-${tag}-${smp.i}.node.html`, nm[smp.i]?.html || '');
        writeFileSync(`/tmp/parity-${tag}-${smp.i}.go.html`, gm[smp.i]?.html || '');
      }
    }
  } else if (hs.sigEqOnly > 0) {
    console.log(`      html 结构一致 ${hs.total}/${hs.total}（字节一致 ${hs.byteEq}，仅空白/转义差异 ${hs.sigEqOnly}）`);
  } else {
    console.log(`      html 字节完全一致 ${hs.byteEq}/${hs.total}`);
  }
}

// 静态资源指纹
console.log('\n-- 静态资源 --');
const statics = [
  ['/cloud/', 'cloud-index.html', true],
  ['/cloud/styles.css', 'cloud-styles.css', true],
  ['/cloud/app.js', 'cloud-app.js', false], // 已知 esbuild 内联压缩差异，仅报告
  ['/app.js', 'mobile-app.js', true],
  ['/styles.css', 'mobile-styles.css', true],
  ['/manifest.webmanifest', 'mobile-manifest', true],
];
for (const [path, name, strict] of statics) {
  const [n, g] = await Promise.all([req(BASE_NODE, path, { raw: true }), req(BASE_GO, path, { raw: true })]);
  const eq = n.txt === g.txt;
  const line = `${name}: node=${md5(n.txt).slice(0, 8)}(${n.txt.length}B) go=${md5(g.txt).slice(0, 8)}(${g.txt.length}B) ${eq ? 'IDENTICAL' : 'DIFF'}`;
  if (eq) console.log('PASS ' + line);
  else if (strict) ok(name + ' 字节一致', false, line);
  else warn(name + ' 已知构建差异', line);
}

// 401 行为
const [na, ga] = await Promise.all([req(BASE_NODE, '/cloud/v1/me', { auth: false }), req(BASE_GO, '/cloud/v1/me', { auth: false })]);
ok('无令牌 /me 均 401', na.status === 401 && ga.status === 401, `node=${na.status} go=${ga.status}`);

console.log(`\n===== PARITY ${failures === 0 ? 'PASS' : 'FAIL'} (fail=${failures} warn=${warnings}) =====`);
process.exit(failures ? 1 : 0);
