// 全量消息 HTML 渲染一致性 sweep：对同快照的 Node 参考实例与 Go 实例，
// 分页拉取全部 sessions / messages，按 seq 对齐后比较 html 字段。
//
// 分桶：
//   byteEq          逐字节相同
//   formatOnly      标签/类/属性/代码块/可见文本多重集一致，仅空白、实体写法或属性顺序不同
//   structural      存在标签/类/属性/代码/文本差异（按“标签delta|类delta”键各存一个样本）
//
// 用法：
//   BASE_NODE=http://127.0.0.1:14383 BASE_GO=http://127.0.0.1:14384 \
//     [LIMIT_SESSIONS=0] [CONCURRENCY=8] [DUMP_DIR=/tmp] node smoke-html-sweep.mjs
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const BASE_NODE = process.env.BASE_NODE || 'http://127.0.0.1:43831';
const BASE_GO = process.env.BASE_GO || 'http://127.0.0.1:43832';
const LIMIT_SESSIONS = Number(process.env.LIMIT_SESSIONS || 0);
const CONCURRENCY = Number(process.env.CONCURRENCY || 10);
const DUMP_DIR = process.env.DUMP_DIR || '/tmp';

function resolveToken() {
  if (process.env.AH_TOKEN) return process.env.AH_TOKEN;
  try {
    return JSON.parse(readFileSync(join(homedir(), '.compere', 'cloud-sync.json'), 'utf8')).token;
  } catch {
    return '';
  }
}
const token = resolveToken();
if (!token) { console.error('缺少 token'); process.exit(2); }
const H = { Authorization: 'Bearer ' + token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(base, path, attempt = 0) {
  try {
    const r = await fetch(base + path, { headers: H });
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch {}
    return { status: r.status, j, txt };
  } catch (e) {
    if (attempt >= 3) throw e;
    await sleep(150 * (attempt + 1));
    return getJson(base, path, attempt + 1);
  }
}

const decodeEntities = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));

const BLOCK = new Set(['address','article','aside','blockquote','details','dialog','dd','div','dl','dt','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','header','hgroup','hr','li','main','nav','ol','p','pre','section','table','tbody','td','tfoot','th','thead','tr','ul']);

function tagCounts(html) {
  const m = {};
  for (const x of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)/g)) m[x[1].toLowerCase()] = (m[x[1].toLowerCase()] || 0) + 1;
  return m;
}
function classSet(html) {
  const s = new Set();
  for (const m of html.matchAll(/class="([^"]*)"/g)) for (const c of m[1].split(/\s+/).filter(Boolean)) s.add(c);
  return [...s].sort();
}
function attrValues(html, names) {
  const out = [];
  for (const m of html.matchAll(/<([a-zA-Z][^>]*?)>/g)) {
    for (const name of names) {
      const am = m[1].match(new RegExp(name + '\\s*=\\s*"([^"]*)"', 'i'));
      if (am) out.push(name + '=' + decodeEntities(am[1]));
    }
  }
  return out.sort();
}
// 去掉块级标签相邻的纯空白文本节点，再去标签、解码、折叠空白，得到“渲染可见文本”。
function canonText(html) {
  const toks = html.match(/<[^>]+>|[^<]+/g) || [];
  const isBlock = (t) => { const m = /^<\/?([a-zA-Z0-9]+)/.exec(t); return !!m && BLOCK.has(m[1].toLowerCase()); };
  let out = '';
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.startsWith('<')) { out += t; continue; }
    if (/^\s+$/.test(t)) {
      const prev = toks[i - 1], next = toks[i + 1];
      if (prev && next && prev.startsWith('<') && next.startsWith('<') && (isBlock(prev) || isBlock(next))) continue;
    }
    out += t;
  }
  return decodeEntities(out.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}
function codeBlocks(html) {
  const blocks = [];
  for (const m of html.matchAll(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g)) {
    blocks.push(decodeEntities(m[1].replace(/<[^>]+>/g, '')));
  }
  return blocks;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const bucket = { byteEq: 0, formatOnly: 0, structural: 0, noHtml: 0 };
const tagDeltaHist = new Map();
const classDeltaHist = new Map();
const keySamples = new Map();
let sessionsSwept = 0, messagesCompared = 0, messagesMissing = 0;

function deltaKey(na, nb) {
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]);
  const d = [];
  for (const t of keys) { const x = (nb[t] || 0) - (na[t] || 0); if (x) d.push(`${t}${x > 0 ? '+' : ''}${x}`); }
  return d.join(' ') || '(none)';
}
function classDeltaKey(ca, cb) {
  const sa = new Set(ca), sb = new Set(cb), d = [];
  for (const c of sa) if (!sb.has(c)) d.push(`-${c}`);
  for (const c of sb) if (!sa.has(c)) d.push(`+${c}`);
  return d.sort().join(' ') || '(none)';
}

async function listAllSessions() {
  const all = []; let offset = 0;
  for (;;) {
    const r = await getJson(BASE_NODE, `/cloud/v1/sessions?limit=200&offset=${offset}`);
    if (r.status !== 200 || !r.j?.sessions) throw new Error('sessions failed ' + r.status + ' ' + r.txt.slice(0, 120));
    const batch = r.j.sessions; all.push(...batch);
    const total = Number(r.j.total || 0); offset += batch.length;
    if (!batch.length || (total && offset >= total) || batch.length < 200) break;
  }
  return all;
}
async function listAllMessages(base, s) {
  const q = new URLSearchParams({ deviceId: s.deviceId || '', originId: s.originId || s.id || '' });
  const all = []; let from = 0;
  for (;;) {
    const r = await getJson(base, `/cloud/v1/messages?${q.toString()}&fromSeq=${from}&limit=1000`);
    if (r.status !== 200 || !r.j?.messages) break;
    const batch = r.j.messages; all.push(...batch);
    if (batch.length < 1000) break;
    const lastSeq = Number(batch[batch.length - 1].seq || 0);
    if (lastSeq <= from) break;
    from = lastSeq + 1;
  }
  return all;
}
async function pool(items, worker) {
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (idx < items.length) { const cur = items[idx++]; await worker(cur); }
  }));
}

const sessions = (await listAllSessions()).slice(0, LIMIT_SESSIONS || undefined);
console.log(`待 sweep 会话 ${sessions.length} 个（NODE=${BASE_NODE} GO=${BASE_GO}）`);

await pool(sessions, async (s) => {
  const [nm, gm] = await Promise.all([listAllMessages(BASE_NODE, s), listAllMessages(BASE_GO, s)]);
  sessionsSwept++;
  const gmap = new Map();
  for (const m of gm) gmap.set(m.seq ?? m.id, m);
  for (const a of nm) {
    const b = gmap.get(a.seq ?? a.id);
    if (!b) { messagesMissing++; continue; }
    const ha = typeof a.html === 'string' ? a.html : '';
    const hb = typeof b.html === 'string' ? b.html : '';
    if (!ha && !hb) { bucket.noHtml++; continue; }
    messagesCompared++;
    if (ha === hb) { bucket.byteEq++; continue; }

    const ta = tagCounts(ha), tb = tagCounts(hb);
    const ca = classSet(ha), cb = classSet(hb);
    const aa = attrValues(ha, ['href', 'src', 'data-blob-sha']);
    const ab = attrValues(hb, ['href', 'src', 'data-blob-sha']);
    const codeEq = same(codeBlocks(ha), codeBlocks(hb));
    const textEq = canonText(ha) === canonText(hb);
    const tagKey = deltaKey(ta, tb), clsKey = classDeltaKey(ca, cb);
    const tagEq = tagKey === '(none)', clsEq = clsKey === '(none)', attrEq = same(aa, ab);

    if (tagEq && clsEq && attrEq && codeEq && textEq) { bucket.formatOnly++; continue; }

    bucket.structural++;
    tagDeltaHist.set(tagKey, (tagDeltaHist.get(tagKey) || 0) + 1);
    if (!clsEq) classDeltaHist.set(clsKey, (classDeltaHist.get(clsKey) || 0) + 1);
    const key = `${tagKey} || ${clsKey}`;
    if (!keySamples.has(key)) {
      const tag = String(s.originId || s.id || 's').replace(/[^a-z0-9]+/gi, '_').slice(0, 24);
      const base = `${DUMP_DIR}/key-${keySamples.size}-${tag}-${a.seq ?? a.id}`.replace(/[^a-zA-Z0-9._\-| ]/g, '_').replace(/\s+/g, '_');
      writeFileSync(base + '.node.html', ha);
      writeFileSync(base + '.go.html', hb);
      keySamples.set(key, { base, tagKey, clsKey, textEq, codeEq, attrEq });
    }
  }
});

console.log('\n===== HTML SWEEP 汇总 =====');
console.log('sessionsSwept =', sessionsSwept, ' messagesCompared =', messagesCompared, ' missingOnGo =', messagesMissing);
console.log(bucket);
console.log('\n-- 标签差异直方图（Go 相对 Node，Top 25）--');
[...tagDeltaHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([k, v]) => console.log(String(v).padStart(4), k));
if (classDeltaHist.size) {
  console.log('\n-- class 差异直方图（Top 15）--');
  [...classDeltaHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log(String(v).padStart(4), k));
}
console.log('\n-- 每个结构差异键的样本文件 --');
for (const [k, v] of keySamples) console.log(`[${k}] textEq=${v.textEq} codeEq=${v.codeEq} attrEq=${v.attrEq}\n   ${v.base}.{node,go}.html`);
console.log(`\n===== SWEEP ${bucket.structural === 0 ? 'PASS（仅字节/格式差异）' : 'STRUCTURAL=' + bucket.structural}; formatOnly=${bucket.formatOnly} =====`);
process.exit(bucket.structural === 0 ? 0 : 1);
