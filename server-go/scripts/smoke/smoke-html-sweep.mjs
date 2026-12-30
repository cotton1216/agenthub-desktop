// 全量消息 HTML 渲染一致性 sweep：对同快照的 Node 参考实例与 Go 实例，
// 分页拉取全部 sessions / messages，按 seq 对齐后比较 html 字段。
//
// 分桶：
//   byteEq          逐字节相同
//   formatOnly      标签/类/属性/代码块/可见文本多重集一致，仅空白、实体写法或属性顺序不同
//   structural      存在标签/类/属性/代码/文本差异（按“标签delta|类delta”键各存一个样本）
//
// 可靠性：
//   - 两个实例各自有独立的固定窗口限流（默认 900 次/分/IP），按 base 做请求起始间隔限速；
//   - 429/5xx/网络错误指数退避重试（尊重 Retry-After），不再静默 break 漏比；
//   - 会话级拉取失败、Node/Go 条数不一致、Go 独有 seq 都单独计数，存在错误时退出码 3。
//
// 用法：
//   BASE_NODE=http://127.0.0.1:14383 BASE_GO=http://127.0.0.1:14384 \
//     [LIMIT_SESSIONS=0] [CONCURRENCY=8] [PACER_MS=80] [DUMP_DIR=/tmp] \
//     [AH_TOKEN=...] node smoke-html-sweep.mjs
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const BASE_NODE = process.env.BASE_NODE || 'http://127.0.0.1:43831';
const BASE_GO = process.env.BASE_GO || 'http://127.0.0.1:43832';
const LIMIT_SESSIONS = Number(process.env.LIMIT_SESSIONS || 0);
const CONCURRENCY = Number(process.env.CONCURRENCY || 8);
const PACER_MS = Number(process.env.PACER_MS || 80); // 每个 base 请求起始最小间隔（ms），80ms≈750/min
const DUMP_DIR = process.env.DUMP_DIR || '/tmp';
const JSONL_PATH = process.env.JSONL_PATH || '/tmp/sweep-structural.jsonl';
const SAMPLES_PER_KEY = Number(process.env.SAMPLES_PER_KEY || 1);

function resolveToken() {
  if (process.env.AH_TOKEN) return process.env.AH_TOKEN;
  try {
    return JSON.parse(readFileSync(join(homedir(), '.compere', 'cloud-sync.json'), 'utf8')).token;
  } catch {
    return '';
  }
}
const token = resolveToken();
if (!token) { console.error('缺少 token（设置 AH_TOKEN 或 ~/.compere/cloud-sync.json）'); process.exit(2); }
const H = { Authorization: 'Bearer ' + token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每个 base 一个限速器：起始间隔 + 429 冷却。
function makePacer() {
  let lastStart = 0;
  let cooldownUntil = 0;
  return {
    async acquire() {
      for (;;) {
        const now = Date.now();
        const wait = Math.max(cooldownUntil - now, lastStart + PACER_MS - now, 0);
        if (wait <= 0) { lastStart = Date.now(); return; }
        await sleep(Math.min(wait, 500));
      }
    },
    cool(ms) { cooldownUntil = Math.max(cooldownUntil, Date.now() + ms); },
  };
}
const pacers = new Map([[BASE_NODE, makePacer()], [BASE_GO, makePacer()]]);
function pacerFor(base) {
  if (!pacers.has(base)) pacers.set(base, makePacer());
  return pacers.get(base);
}

async function getJson(base, path, attempt = 0) {
  const pacer = pacerFor(base);
  await pacer.acquire();
  let r, txt;
  try {
    r = await fetch(base + path, { headers: H });
    txt = await r.text();
  } catch (e) {
    if (attempt >= 7) throw e;
    await sleep(Math.min(2000, 200 * 2 ** attempt));
    return getJson(base, path, attempt + 1);
  }
  let j = null; try { j = JSON.parse(txt); } catch {}
  if (r.status === 429 || r.status >= 500) {
    const ra = Number(r.headers.get('retry-after') || 0);
    const backoff = ra > 0 ? ra * 1000 : Math.min(8000, 800 * 2 ** attempt);
    pacer.cool(backoff + 200);
    if (attempt >= 8) return { status: r.status, j, txt, failed: true };
    await sleep(backoff + 200 + Math.random() * 300);
    return getJson(base, path, attempt + 1);
  }
  return { status: r.status, j, txt };
}

const decodeEntities = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));

const BLOCK = new Set(['address','article','aside','blockquote','details','dialog','dd','div','dl','dt','fieldset','figcaption','figure','footer','form','h1','h2','h3','h4','h5','h6','header','hgroup','hr','li','main','nav','ol','p','pre','section','table','tbody','td','tfoot','th','thead','tr','ul']);
const BLOCK_RE = new RegExp(`<\\/?(?:${[...BLOCK].join('|')})\\b[^>]*>`, 'gi');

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
// 可见文本：块级标签边界统一替换为空格，消除“文本↔块标签”间换行/缩进差异。
// 块标签本身的增删仍由 tagCounts 直方图捕获，不会被这里掩盖。
function canonText(html) {
  return decodeEntities(
    html.replace(BLOCK_RE, ' ').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ').trim();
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
const keySampleCount = new Map();
const structuralRecords = [];
let sessionsSwept = 0, messagesCompared = 0, messagesMissing = 0, messagesGoOnly = 0;
const sessionErrors = [];
const countMismatch = [];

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
    if (r.failed || r.status !== 200 || !r.j?.sessions) throw new Error('sessions failed ' + r.status + ' ' + r.txt.slice(0, 120));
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
    if (r.failed || r.status !== 200 || !r.j?.messages) {
      const e = new Error('messages failed ' + r.status + ' ' + r.txt.slice(0, 120));
      e.detail = { status: r.status, from };
      throw e;
    }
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
console.log(`待 sweep 会话 ${sessions.length} 个（NODE=${BASE_NODE} GO=${BASE_GO}，PACER_MS=${PACER_MS}）`);

await pool(sessions, async (s) => {
  const sid = String(s.originId || s.id || 's');
  let nm, gm;
  try {
    [nm, gm] = await Promise.all([listAllMessages(BASE_NODE, s), listAllMessages(BASE_GO, s)]);
  } catch (e) {
    sessionErrors.push({ id: sid, error: e.message });
    return;
  }
  sessionsSwept++;
  if (nm.length !== gm.length) countMismatch.push({ id: sid, node: nm.length, go: gm.length });
  const gmap = new Map();
  for (const m of gm) gmap.set(m.seq ?? m.id, m);
  const nset = new Set(nm.map((m) => m.seq ?? m.id));
  for (const m of gm) if (!nset.has(m.seq ?? m.id)) messagesGoOnly++;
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
    const nth = keySampleCount.get(key) || 0;
    keySampleCount.set(key, nth + 1);
    structuralRecords.push({
      sid, seq: a.seq ?? a.id, key,
      textEq, codeEq, attrEq, tagEq, clsEq,
      hrefNode: aa, hrefGo: ab,
      textNode: canonText(ha).slice(0, 400),
      textGo: canonText(hb).slice(0, 400),
    });
    if (nth < SAMPLES_PER_KEY) {
      const tag = sid.replace(/[^a-z0-9]+/gi, '_').slice(0, 24);
      const base = `${DUMP_DIR}/key-${keySamples.size}-${nth}-${tag}-${a.seq ?? a.id}`.replace(/[^a-zA-Z0-9._\-| ]/g, '_').replace(/\s+/g, '_');
      writeFileSync(base + '.node.html', ha);
      writeFileSync(base + '.go.html', hb);
      if (!keySamples.has(key)) keySamples.set(key, { base, tagKey, clsKey, textEq, codeEq, attrEq });
    }
  }
});

writeFileSync(JSONL_PATH, structuralRecords.map((r) => JSON.stringify(r)).join('\n') + '\n');

console.log('\n===== HTML SWEEP 汇总 =====');
console.log('sessionsSwept =', sessionsSwept, ' messagesCompared =', messagesCompared,
  ' missingOnGo =', messagesMissing, ' goOnly =', messagesGoOnly,
  ' countMismatchSessions =', countMismatch.length, ' sessionErrors =', sessionErrors.length);
console.log(bucket);
if (countMismatch.length) {
  console.log('\n-- 条数不一致会话（前 20）--');
  for (const m of countMismatch.slice(0, 20)) console.log(JSON.stringify(m));
}
if (sessionErrors.length) {
  console.log('\n-- 拉取失败会话（前 20）--');
  for (const e of sessionErrors.slice(0, 20)) console.log(JSON.stringify(e));
}
console.log('\n-- 标签差异直方图（Go 相对 Node，Top 25）--');
[...tagDeltaHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([k, v]) => console.log(String(v).padStart(4), k));
if (classDeltaHist.size) {
  console.log('\n-- class 差异直方图（Top 15）--');
  [...classDeltaHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log(String(v).padStart(4), k));
}
console.log('\n-- 每个结构差异键的样本文件 --');
for (const [k, v] of keySamples) console.log(`[${k}] textEq=${v.textEq} codeEq=${v.codeEq} attrEq=${v.attrEq}\n   ${v.base}.{node,go}.html`);
console.log(`\nstructural JSONL（${structuralRecords.length} 条）：${JSONL_PATH}`);
const trust = sessionErrors.length === 0 && countMismatch.length === 0 && messagesMissing === 0 && messagesGoOnly === 0;
console.log(`\n===== SWEEP ${trust ? (bucket.structural === 0 ? 'PASS（仅字节/格式差异）' : 'STRUCTURAL=' + bucket.structural) : 'INCOMPLETE（存在拉取/条数错误，结果不可信）'}; formatOnly=${bucket.formatOnly} =====`);
process.exit(trust ? (bucket.structural === 0 ? 0 : 1) : 3);
