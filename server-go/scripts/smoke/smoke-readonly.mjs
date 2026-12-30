// 只读冒烟：healthz / me / stats / sessions / messages html / artifacts / 静态资源 / 401。
// 只发 GET（除无令牌探测外不写数据），可对生产库只读副本或 43831 staging 运行。
//
// 用法：
//   AH_TOKEN=ahcs_xxx SMOKE_BASE=http://127.0.0.1:43831 node smoke-readonly.mjs
// 不传 AH_TOKEN 时尝试读 ~/.compere/cloud-sync.json 的 token（仅本机副本验证用，勿打印明文）。
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:43831';
function resolveToken() {
  if (process.env.AH_TOKEN) return process.env.AH_TOKEN;
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.compere', 'cloud-sync.json'), 'utf8'));
    return cfg.token;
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
const get = async (p, headers = H) => {
  const r = await fetch(BASE + p, { headers });
  const txt = await r.text();
  let j = null;
  try { j = JSON.parse(txt); } catch {}
  return { status: r.status, j, txt, headers: r.headers };
};
let failures = 0;
const check = (name, cond, extra = '') => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra));
  if (!cond) failures++;
};

const hz = await (await fetch(BASE + '/healthz')).json();
console.log('healthz', JSON.stringify(hz));
check('healthz ok/cloudSync', hz.ok === true && hz.cloudSync === true);

const me = await get('/cloud/v1/me');
check('me 200 且有 accountId/role', me.status === 200 && !!me.j?.accountId && !!me.j?.role, JSON.stringify(me.j).slice(0, 200));
console.log('me', me.status, JSON.stringify({ accountId: me.j?.accountId, role: me.j?.role, label: me.j?.label }));

const stats = await get('/cloud/v1/stats');
check('stats 200', stats.status === 200 && !!stats.j?.stats, stats.status);
console.log('stats', stats.status, JSON.stringify(stats.j?.stats));

const sess = await get('/cloud/v1/sessions?limit=3');
check('sessions 列表', sess.status === 200 && Array.isArray(sess.j?.sessions) && sess.j.sessions.length > 0, sess.status);
const s0 = sess.j.sessions[0];
console.log('session0', s0?.id ?? '(无 id 字段，用 deviceId+originId)', s0?.deviceId, s0?.originId, JSON.stringify(s0?.title));

const q = new URLSearchParams({ deviceId: s0.deviceId || '', originId: s0.originId || s0.id || '' });
const msg = await get('/cloud/v1/messages?' + q.toString());
const msgs = msg.j?.messages || [];
let withHtml = 0, scriptBad = 0, emptyHtml = 0;
for (const m of msgs) {
  if (typeof m.html === 'string') withHtml++;
  if (m.html && /<script/i.test(m.html)) scriptBad++;
  if ((m.body || '').trim() && !m.html) emptyHtml++;
}
check('messages 200 且非空', msg.status === 200 && msgs.length > 0, msg.status);
check('每条消息都有 html 且无 script', withHtml === msgs.length && scriptBad === 0, `n=${msgs.length} withHtml=${withHtml} script=${scriptBad}`);
check('非空 body 不缺 html', emptyHtml === 0, `missing=${emptyHtml}`);
console.log(`messages n=${msgs.length} withHtml=${withHtml} scriptBad=${scriptBad} emptyHtml=${emptyHtml}`);

const art = await get('/cloud/v1/artifacts?limit=3');
check('artifacts 200', art.status === 200, art.status);
console.log('artifacts total=', art.j?.total ?? art.j?.artifacts?.length);

const consoleRes = await fetch(BASE + '/cloud/');
check('/cloud/ 200 text/html 且 CSP 含 script-src self',
  consoleRes.status === 200 && /text\/html/.test(consoleRes.headers.get('content-type') || '') &&
  /script-src 'self'/.test(consoleRes.headers.get('content-security-policy') || ''),
  consoleRes.status);

// 真正的无令牌探测：不带 Authorization（旧脚本曾误用带 token 的 get，这里修正）。
const noauth = await get('/cloud/v1/me', {});
check('无令牌 /me -> 401', noauth.status === 401, String(noauth.status));

console.log(failures === 0 ? 'READONLY_ALL_PASS' : `READONLY_FAILED x${failures}`);
process.exit(failures ? 1 : 0);
