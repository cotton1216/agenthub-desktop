// 写入面 E2E（只应在临时副本库 / 43831 staging 运行，禁止对生产库直接跑）：
// SSE 首帧 + blob 上传/下载/去重/安全头/穿越拦截/无令牌 401 + assets 实时事件。
//
// 用法：AH_TOKEN=ahcs_xxx SMOKE_BASE=http://127.0.0.1:43831 node smoke-blob-sse.mjs
import crypto from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:43831';
function resolveToken() {
  if (process.env.AH_TOKEN) return process.env.AH_TOKEN;
  try { return JSON.parse(readFileSync(join(homedir(), '.compere', 'cloud-sync.json'), 'utf8')).token; } catch { return ''; }
}
const token = resolveToken();
if (!token) { console.error('缺少 AH_TOKEN'); process.exit(2); }
const H = { Authorization: 'Bearer ' + token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.error('FAIL', name, extra); }
};

// ---- SSE 先订阅 ----
const ctrl = new AbortController();
const sse = await fetch(BASE + '/cloud/v1/events', { headers: H, signal: ctrl.signal });
ok('sse status 200', sse.status === 200, String(sse.status));
ok('sse content-type event-stream', /text\/event-stream/.test(sse.headers.get('content-type') || ''), sse.headers.get('content-type'));
const reader = sse.body.getReader();
const dec = new TextDecoder();
let buf = '', connected = false, assetsFrame = null;
(async () => {
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    if (!connected && buf.includes(': connected')) connected = true;
    if (!assetsFrame) {
      const idx = buf.indexOf('event: sync');
      if (idx >= 0) {
        const end = buf.indexOf('\n\n', idx);
        if (end > 0) assetsFrame = buf.slice(idx, end);
      }
    }
  }
})();
await sleep(500);
ok('sse initial retry+connected frame', connected && /retry: 3000/.test(buf), JSON.stringify(buf.slice(0, 80)));

// ---- 200KB payload（PNG 头 + 随机体） ----
const payload = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200 * 1024)]);
const sha = crypto.createHash('sha256').update(payload).digest('hex');

const up = await fetch(BASE + '/cloud/v1/blobs', {
  method: 'POST',
  headers: { ...H, 'Content-Type': 'image/png', 'X-Content-Sha256': sha },
  body: payload,
});
const upj = await up.json().catch(() => null);
ok('blob upload 200 ok', up.status === 200 && upj?.ok === true, JSON.stringify(upj).slice(0, 200));
ok('blob sha/size echo', upj?.sha256 === sha && upj?.size === payload.length, JSON.stringify({ got: upj?.sha256, want: sha, size: upj?.size }));

for (let i = 0; i < 60 && !assetsFrame; i++) await sleep(100);
ok('sse assets event pushed', !!assetsFrame && assetsFrame.includes('"reason":"assets"') && assetsFrame.includes(sha.slice(0, 12)), assetsFrame || 'TIMEOUT');

const dl = await fetch(BASE + '/cloud/v1/blobs/' + sha, { headers: H });
const dlbuf = Buffer.from(await dl.arrayBuffer());
ok('blob download 200 bytes identical', dl.status === 200 && dlbuf.equals(payload), `status=${dl.status} len=${dlbuf.length}`);
ok('download security headers',
  dl.headers.get('content-type') === 'image/png' &&
  /private, max-age=3600/.test(dl.headers.get('cache-control') || '') &&
  /default-src 'none'; sandbox/.test(dl.headers.get('content-security-policy') || '') &&
  dl.headers.get('x-content-type-options') === 'nosniff',
  JSON.stringify({ ct: dl.headers.get('content-type'), cc: dl.headers.get('cache-control'), csp: dl.headers.get('content-security-policy') }));

const up2 = await fetch(BASE + '/cloud/v1/blobs', {
  method: 'POST',
  headers: { ...H, 'Content-Type': 'image/png', 'X-Content-Sha256': sha },
  body: payload,
});
const up2j = await up2.json().catch(() => null);
ok('blob re-upload deduped', up2.status === 200 && up2j?.deduped === true, JSON.stringify(up2j));

const miss = await fetch(BASE + '/cloud/v1/blobs/' + 'a'.repeat(64), { headers: H });
ok('missing blob 404', miss.status === 404, String(miss.status));

const trav = await fetch(BASE + '/cloud/v1/blobs/..%2f..%2f..%2fetc%2fpasswd', { headers: H, redirect: 'manual' });
const travTxt = await trav.text().catch(() => '');
ok('traversal blocked (no /etc/passwd)', trav.status !== 200 && !/root:.*:0:0/.test(travTxt), `status=${trav.status} body=${travTxt.slice(0, 80)}`);

const noauth = await fetch(BASE + '/cloud/v1/blobs/' + sha);
ok('blob without token 401', noauth.status === 401, String(noauth.status));

ctrl.abort();
console.log(`\nRESULT pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
