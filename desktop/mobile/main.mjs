import { renderMessageHtml, isAutomationMessage } from '../components/automation-format.mjs';
import { extractImagePaths } from '../mw/components/session-image-paths.mjs';
import { MobileTransport, httpToWsBase, defaultRelayWsFromLocation, isNativeShell } from './transport.mjs';
import { agentLogoDataUrl, BRAND_LOGO } from './brand-assets.mjs';
import { mergeDetailPayload, nextFromSeq, maxSeqOf, rubberBandDx, swipeTargetIndex, indicatorProgressForDrag } from './cache-logic.mjs';
import { cacheGet, cacheSet } from './cache.mjs';

const STORAGE_KEY = 'ah.mobile.session.v1';
const TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy', ruyi: '如意', dsh: '如意' };
const TYPE_CLASS = t => (['codex', 'doubao', 'workbuddy'].includes(t) ? t : 'other');
const typeLabel = t => TYPE_LABELS[t] || t || '未知';

const app = document.getElementById('app');

const state = {
  screen: 'sessions', // sessions | notices | me | detail
  conn: 'booting',    // booting | connecting | online | reconnecting | host-offline | auth-error
  connMsg: '',
  channel: '',        // lan | relay
  tab: 'sessions',
  list: null,
  query: '',
  agentType: 'all',
  unreadOnly: false,
  pinnedOnly: false,
  seenTypes: new Set(),
  detailId: '',
  detail: null,
  loadingDetail: false,
  notices: null,
  board: null,
  boardView: 'project',
  boardLoading: false,
  boardError: '',
  boardExpanded: new Set(),
  sendingIds: new Set(),
  syncing: false,
  toast: '',
  pairingUrlError: '',
  draft: '',
  draftById: {},
  handoffSending: false,
};

const imageCache = new Map(); // key -> dataUrl string | Promise
let transport = null;
let saved = loadSaved();
let pollTimer = null;
let pushTimer = null;
let liveTimer = null;
let searchTimer = null;
let toastTimer = null;
let lastListHash = '';
let lastMsgHash = '';
let bootPairCode = '';
let bootPairInput = '';
let currentWsUrl = '';
let currentChannel = '';
const detailMemCache = new Map();
const listMemCache = new Map();
const freshListKeys = new Set();
let detailFetchInFlight = false;
let detailFetchQueued = null;
let detailCacheWriteTimer = null;
let typeIndicatorAnim = null;
let lastIndicatorBox = null;
let h5ModelCatalogCache = null;
let detailNewBelow = 0;

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') || null; } catch { return null; }
}
function persistSaved() {
  try {
    if (saved?.token) localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v; // 仅内部生成结构或经 html:false 消毒后的 Markdown
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') node.value = v;
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function toast(msg) {
  state.toast = String(msg || '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = ''; drawToast(); }, 3600);
  drawToast();
}

// ---------------- 移动端 @ 智能体交接 ----------------
const handoffDrafts = new Map(); // sessionId -> { targets: [{kind, ref, sessionId?, label, agentType}] }
function handoffDraftOf(sessionId) {
  if (!handoffDrafts.has(sessionId)) handoffDrafts.set(sessionId, { targets: [] });
  return handoffDrafts.get(sessionId);
}
function handoffTargetGroup(t) {
  if (t.kind === 'a2a') return 'a2a:' + String(t.ref || t.url || '').trim().toLowerCase();
  const type = String(t.agentType || (t.kind === 'new' ? String(t.ref || '').replace(/^new:/, '') : 'codex')).trim();
  return type ? 'type:' + type : '';
}
function toggleHandoffTarget(sessionId, target) {
  const draft = handoffDraftOf(sessionId);
  const key = handoffTargetGroup(target);
  const idx = key ? draft.targets.findIndex(t => handoffTargetGroup(t) === key) : -1;
  if (idx >= 0) {
    if (draft.targets[idx].kind === target.kind && draft.targets[idx].ref === target.ref) draft.targets.splice(idx, 1);
    else draft.targets.splice(idx, 1, target);
  } else if (draft.targets.length >= 5) {
    toast('单次最多同时交接给 5 个不同智能体');
    return;
  } else {
    draft.targets.push(target);
  }
  drawComposer();
}

function openHandoffSheet(sessionId) {
  const mask = el('div', { class: 'm-sheet-mask', onClick: e => { if (e.target === e.currentTarget) mask.remove(); } });
  const statusEl = el('p', { class: 'm-sheet-status', text: '正在加载交接目标…' });
  const searchEl = el('input', { class: 'm-sheet-input m-handoff-search', type: 'search', placeholder: '搜索会话标题或智能体…', value: '' });
  const chipsHost = el('div', { class: 'm-handoff-chips' });
  const listHost = el('div', { class: 'm-handoff-list' });
  const closeBtn = el('button', { type: 'button', class: 'm-btn-small', text: '完成', onClick: () => mask.remove() });
  const card = el('div', { class: 'm-sheet-card m-handoff-sheet', onClick: e => e.stopPropagation() }, [
    el('div', { class: 'm-sheet-head' }, [el('strong', { text: '＠ 交接给智能体' }), closeBtn]),
    el('p', { class: 'm-handoff-tip', text: '选择要交接的目标（同一智能体一次选一个，最多 5 个），回输入框写任务后点「派发交接」。' }),
    searchEl,
    statusEl,
    chipsHost,
    null,
  ]);
  mask.append(card);
  document.body.append(mask);
  let data = { sessions: [], newOptions: [], a2aAgents: [] };
  let searchTimer = null;
  let activeType = 'all';
  const agentCol = el('div', { class: 'm-handoff-agent-col' });
  const sessionTitle = el('div', { class: 'm-handoff-sec-title m-handoff-session-col-title' });
  const sessionCol = el('div', { class: 'm-handoff-session-col' }, [sessionTitle, listHost]);
  const splitRow = el('div', { class: 'm-handoff-split' }, [agentCol, sessionCol]);
  card.replaceChild(splitRow, card.children[card.children.length - 1]);

  const typeOf = t => (t.kind === 'a2a' ? 'a2a' : String(t.agentType || (String(t.ref || '').startsWith('new:') ? String(t.ref).slice(4) : '')));
  const agentTypeLabel = type => type === 'all' ? '全部' : (type === 'a2a' ? 'A2A' : (type === 'doubao' ? '豆包' : type === 'ruyi' ? '如意' : type === 'workbuddy' ? 'WorkBuddy' : type === 'codex' ? 'Codex' : type));

  const renderAgents = () => {
    const draft = handoffDraftOf(sessionId);
    const groups = new Map();
    const allItems = [...(data.newOptions || []), ...(data.sessions || []), ...(data.a2aAgents || [])];
    for (const t of allItems) {
      const k = typeOf(t);
      if (!k) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    const keys = ['codex', 'doubao', 'ruyi', 'workbuddy', ...[...groups.keys()].filter(k => !['codex', 'doubao', 'ruyi', 'workbuddy', 'a2a'].includes(k))];
    if (groups.has('a2a')) keys.push('a2a');
    const items = [{ key: 'all', label: '全部', count: allItems.length, hasSel: draft.targets.length > 0 }]
      .concat(keys.filter(k => groups.has(k)).map(k => ({
        key: k, label: agentTypeLabel(k), count: groups.get(k).length,
        hasSel: draft.targets.some(t => typeOf(t) === k),
      })));
    agentCol.replaceChildren(...items.map(it => el('button', {
      type: 'button',
      class: 'm-handoff-agent-item' + (activeType === it.key ? ' is-active' : ''),
      'aria-pressed': activeType === it.key ? 'true' : 'false',
      onClick: () => { activeType = it.key; renderAgents(); renderList(); },
    }, [
      el('span', { class: 'm-handoff-agent-name', text: it.label }),
      el('span', { class: 'm-handoff-agent-meta' }, [
        it.hasSel ? el('span', { class: 'm-handoff-agent-dot', text: '' }) : null,
        el('span', { class: 'm-handoff-agent-count', text: String(it.count) }),
      ]),
    ])));
  };

  const renderChips = () => {
    const draft = handoffDraftOf(sessionId);
    chipsHost.replaceChildren(...(draft.targets.length ? draft.targets.map(t => el('span', { class: 'm-handoff-chip' }, [
      document.createTextNode(t.label || t.ref || '目标'),
      el('span', { class: 'm-handoff-chip-x', text: '×', onClick: () => { toggleHandoffTarget(sessionId, t); renderChips(); renderAgents(); renderList(); } }),
    ])) : [el('span', { class: 'm-muted-small', text: '尚未选择目标' })]));
  };
  const renderList = () => {
    const draft = handoffDraftOf(sessionId);
    const isSel = t => draft.targets.some(x => x.kind === t.kind && x.ref === t.ref);
    const rows = [];
    const addSection = (title, items) => {
      if (!items.length) return;
      if (title) rows.push(el('div', { class: 'm-handoff-sec-title', text: title }));
      for (const t of items) {
        rows.push(el('button', {
          type: 'button',
          class: 'm-handoff-option' + (isSel(t) ? ' is-sel' : ''),
          'aria-pressed': isSel(t) ? 'true' : 'false',
          onClick: () => { toggleHandoffTarget(sessionId, t); renderChips(); renderAgents(); renderList(); },
        }, [
          el('span', { class: 'm-handoff-option-main' }, [
            el('span', { class: 'm-handoff-option-title' }, [
              el('span', { html: t.agentType && t.kind !== 'a2a' ? pillHtml(t.agentType) : '<span class="m-pill is-handoff">A2A</span>' }),
              el('span', { text: t.label || t.ref || '' }),
            ]),
            t.subtitle ? el('span', { class: 'm-handoff-option-sub', text: t.subtitle }) : null,
          ]),
          el('span', { class: 'm-handoff-option-check', text: isSel(t) ? '✓' : '' }),
        ]));
      }
    };
    const byType = t => activeType === 'all' || typeOf(t) === activeType;
    if (activeType === 'all') {
      addSection('新建会话', (data.newOptions || []).filter(byType));
      addSection('本机会话', (data.sessions || []).filter(byType));
      addSection('外部 A2A 智能体', (data.a2aAgents || []).filter(byType));
      sessionTitle.textContent = '全部会话';
    } else {
      sessionTitle.textContent = `${agentTypeLabel(activeType)} · 会话与新建项`;
      addSection('', [...(data.newOptions || []), ...(data.sessions || [])].filter(byType));
      if (activeType === 'a2a') addSection('', (data.a2aAgents || []).filter(byType));
    }
    listHost.replaceChildren(...(rows.length ? rows : [el('p', { class: 'm-sheet-status', text: '该智能体下暂无匹配的会话，可切换左侧「全部」' })]));
  };
  const load = async () => {
    statusEl.textContent = '正在加载交接目标…';
    try {
      const q = searchEl.value.trim();
      data = await transport.call('mwAgentHandoffTargets', { sourceSessionId: sessionId, query: q });
      statusEl.textContent = '';
      renderList();
    } catch (err) {
      statusEl.textContent = err?.message || '加载交接目标失败';
    }
  };
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, 220);
  });
  renderChips();
  renderAgents();
  load();

}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtFullTime(ts) {
  const d = new Date(Number(ts || Date.now()));
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function shortCwd(cwd) {
  if (!cwd) return '未记录目录';
  const parts = String(cwd).split('/').filter(Boolean);
  return parts.length ? parts.slice(-2).join('/') : cwd;
}

function pillHtml(type) {
  return `<span class="m-pill is-${TYPE_CLASS(type)}">${escapeHtml(typeLabel(type))}</span>`;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function hashText(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ---------------- 连接与启动 ----------------

function parsePairFromText(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  try {
    const u = new URL(text);
    const pair = u.searchParams.get('pair');
    if (pair) {
      const hostWs = u.searchParams.get('hostWs') || '';
      const isRelay = Boolean(hostWs) || u.protocol === 'https:';
      return {
        pair,
        deviceId: u.searchParams.get('deviceId') || '',
        channel: isRelay ? 'relay' : 'lan',
        wsUrl: isRelay ? (hostWs || `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}/ws/mobile`) : httpToWsBase(u.origin),
      };
    }
  } catch {}
  // 纯配对码：从当前页面 origin 推导通道（原生壳 origin 为 localhost 且公网配对还需 deviceId，故只接受完整链接）
  if (/^[A-Za-z0-9_-]{24,80}$/.test(text)) {
    if (isNativeShell()) return null;
    const httpsPage = location.protocol === 'https:';
    return {
      pair: text,
      deviceId: new URLSearchParams(location.search).get('deviceId') || '',
      channel: httpsPage ? 'relay' : 'lan',
      wsUrl: httpsPage ? defaultRelayWsFromLocation() : httpToWsBase(location.origin),
    };
  }
  return null;
}

function bootConnection() {
  const qs = new URLSearchParams(location.search);
  const urlPair = qs.get('pair') || '';
  if (urlPair) {
    const cfg = {
      channel: qs.get('hostWs') || location.protocol === 'https:' ? 'relay' : 'lan',
      wsUrl: qs.get('hostWs') || (location.protocol === 'https:' ? defaultRelayWsFromLocation() : httpToWsBase(location.origin)),
      deviceId: qs.get('deviceId') || '',
    };
    currentWsUrl = cfg.wsUrl;
    currentChannel = cfg.channel;
    state.channel = cfg.channel;
    transport = createTransport();
    transport.configure(cfg);
    transport.connect({ pairCode: urlPair }).catch(err => {
      // 配对失败（如二维码被扫过）时退回手动配对界面
      bootPairInput = urlPair;
      state.pairingUrlError = err.message || '配对失败，请重新在电脑端生成二维码';
      renderAuthScreen();
    });
    return;
  }

  if (!saved?.token) {
    renderAuthScreen();
    return;
  }
  currentChannel = saved.channel || (location.protocol === 'https:' ? 'relay' : 'lan');
  currentWsUrl = saved.wsUrl || (currentChannel === 'relay' ? defaultRelayWsFromLocation() : httpToWsBase(location.origin));
  state.channel = currentChannel;
  transport = createTransport();
  transport.configure({ channel: currentChannel, wsUrl: currentWsUrl, deviceId: saved.deviceId || '' }, { token: saved.token, lastSeq: null });
  transport.connect({ token: saved.token }).catch(() => {});
}

function createTransport() {
  const t = new MobileTransport({
    onState(info) {
      const prev = state.conn;
      if (info.state === 'paired') {
        saved = {
          token: info.token,
          deviceId: info.deviceId,
          mobileDeviceId: info.mobileDeviceId,
          deviceName: info.deviceName || info.name || '手机',
          channel: info.channel || currentChannel,
          wsUrl: currentWsUrl,
        };
        state.channel = saved.channel;
        persistSaved();
        try { history.replaceState({}, '', location.pathname); } catch {}
        return;
      }
      if (info.state === 'online') {
        state.conn = 'online';
        state.connMsg = '';
        state.channel = info.channel || currentChannel;
        draw();
        if (prev !== 'online' && state.list !== null) reloadAll();
        else if (prev !== 'online') bootData();
        return;
      }
      if (info.state === 'auth-error') {
        state.conn = 'auth-error';
        state.connMsg = info.error || '认证失败';
        saved = null;
        persistSaved();
        state.list = null;
        state.detail = null;
        renderAuthScreen(info.error || '手机授权已失效，请重新扫码配对');
        return;
      }
      if (info.state === 'host-offline') {
        state.conn = 'host-offline';
        state.connMsg = info.error || '桌面端不在线';
      } else if (info.state === 'reconnecting') {
        state.conn = 'reconnecting';
        state.connMsg = '与桌面端的连接已断开，正在自动重连…';
      } else if (info.state === 'connecting') {
        state.conn = 'connecting';
        state.connMsg = '正在连接桌面端…';
      }
      drawBanner();
    },
    onEvent() {
      if (pushTimer) return;
      pushTimer = setTimeout(() => {
        pushTimer = null;
        if (state.conn !== 'online') return;
        refreshListQuiet();
        if (state.screen === 'detail' && state.detailId) refreshDetailQuiet();
        if (state.tab === 'notices' || state.screen === 'notices') refreshNoticesQuiet();
      }, 180);
    },
    onResync() {
      lastListHash = '';
      lastMsgHash = '';
      reloadAll();
    },
  });
  return t;
}

async function bootData() {
  if (!state.list) applyCachedListAsync({ redraw: true });
  if (state.conn !== 'online' || !transport?.connected) return;
  try {
    await refreshList();
    state.notices = await transport.call('mwNoticeSummary');
    if (state.screen === 'detail' && state.detailId) await openDetail(state.detailId);
    else draw();
  } catch (err) {
    toast(err.message || '加载失败');
    draw();
  }
}

function reloadAll() {
  if (state.conn !== 'online') return;
  refreshListQuiet();
  if (state.screen === 'detail' && state.detailId) refreshDetailQuiet();
  if (state.tab === 'notices') refreshNoticesQuiet();
}

function startLoops() {
  clearInterval(pollTimer);
  clearInterval(liveTimer);
  pollTimer = setInterval(() => {
    if (state.conn !== 'online' || document.hidden) return;
    refreshListQuiet();
    if (state.screen === 'detail') refreshDetailQuiet();
    if (state.tab === 'notices') refreshNoticesQuiet();
  }, 4000);
  liveTimer = setInterval(() => {
    if (state.conn !== 'online' || document.hidden || state.screen !== 'detail') return;
    const running = isTurnRunning();
    if (running || state.sendingIds.has(state.detailId)) refreshDetailQuiet();
  }, 1200);
}

// ---------------- 数据加载 ----------------

function listFilterKey() {
  return `${state.agentType}|${state.query}|${state.unreadOnly}|${state.pinnedOnly}`;
}

function noteSeenTypes(res) {
  for (const s of res?.sessions || []) state.seenTypes.add(s.agent_type || 'codex');
}

async function refreshList() {
  const key = listFilterKey();
  const params = {
    query: state.query,
    agentType: state.agentType,
    pinnedOnly: state.pinnedOnly,
    unreadOnly: state.unreadOnly,
  };
  const res = await transport.call('mwAgentSessions', params);
  noteSeenTypes(res);
  listMemCache.set(key, res);
  if (listMemCache.size > 24) listMemCache.delete(listMemCache.keys().next().value);
  cacheSet(`list:${key}`, { sessions: res.sessions || [], unreadSummary: res.unreadSummary || {}, enabled: res.enabled !== false }, { debounceMs: 400 });
  freshListKeys.add(key);
  if (listFilterKey() === key) {
    state.list = res;
    state.listFilterKey = key;
  }
  return res;
}

function applyCachedListSync() {
  const key = listFilterKey();
  const mem = listMemCache.get(key);
  if (mem) {
    state.list = mem;
    state.listFilterKey = key;
    noteSeenTypes(mem);
    return true;
  }
  return false;
}

function applyCachedListAsync({ redraw = false } = {}) {
  const key = listFilterKey();
  if (freshListKeys.has(key)) return;
  cacheGet(`list:${key}`).then(cached => {
    if (!cached || !Array.isArray(cached.sessions)) return;
    if (listFilterKey() !== key || freshListKeys.has(key) || listMemCache.has(key)) return;
    listMemCache.set(key, cached);
    state.list = cached;
    state.listFilterKey = key;
    noteSeenTypes(cached);
    if (redraw && state.screen !== 'detail' && state.tab === 'sessions' && !document.querySelector('.m-search-input:focus')) draw();
  }).catch(() => {});
}

async function refreshListQuiet() {
  try {
    const before = JSON.stringify(state.list);
    await refreshList();
    if (JSON.stringify(state.list) !== before) draw();
  } catch {}
}

function scheduleDetailCachePersist(detail) {
  if (!detail?.session) return;
  detailMemCache.set(detail.session.id, detail);
  clearTimeout(detailCacheWriteTimer);
  detailCacheWriteTimer = setTimeout(() => {
    cacheSet(`detail:${detail.session.id}`, { session: detail.session, messages: detail.messages }, { debounceMs: 100 });
  }, 380);
}

async function fetchDetailIncremental({ forceFull = false, scrollBottom = false } = {}) {
  const id = state.detailId;
  if (!id) return null;
  const cur = state.detail?.session?.id === id ? state.detail : detailMemCache.get(id);
  const fromSeq = forceFull ? 0 : nextFromSeq(cur?.messages || []);
  const params = fromSeq > 0 ? { id, fromSeq } : { id };
  const res = await transport.call('mwAgentSession', params);
  if (state.detailId !== id || state.screen !== 'detail') return null;
  let merged = mergeDetailPayload(cur, res, fromSeq);
  state.detail = merged.detail;
  scheduleDetailCachePersist(state.detail);
  if (merged.needsFullReload && fromSeq > 0) {
    // 合并后与全量区间不一致时兜底全量一次，保证无空洞
    try {
      const fullRes = await transport.call('mwAgentSession', { id });
      if (state.detailId !== id || state.screen !== 'detail') return null;
      merged = mergeDetailPayload(state.detail, fullRes, 0);
      state.detail = merged.detail;
      scheduleDetailCachePersist(state.detail);
    } catch {}
  }
  const prevBody = '';
  drawDetailMessages(true, scrollBottom);
  drawDetailHead();
  updateBackBottomBtn();
  return state.detail;
}

async function refreshDetailQuiet() {
  if (!state.detailId || state.loadingDetail || detailFetchInFlight || document.hidden) return;
  const id = state.detailId;
  detailFetchInFlight = true;
  try {
    const prevSig = lastMsgHash;
    const prevBodies = state.detail?.messages?.map(m => `${m.seq}:${m.body}`).join('|') || '';
    await fetchDetailIncremental();
    const nextBodies = state.detail?.messages?.map(m => `${m.seq}:${m.body}`).join('|') || '';
    if (prevBodies === nextBodies && prevSig === lastMsgHash) return;
  } catch {} finally {
    detailFetchInFlight = false;
    if (detailFetchQueued) {
      const q = detailFetchQueued;
      detailFetchQueued = null;
      setTimeout(() => refreshDetailQuiet().catch(() => {}), 0);
      void q;
    }
  }
}

async function refreshNoticesQuiet() {
  try {
    state.notices = await transport.call('mwNotices', { limit: 50 });
    draw();
  } catch {}
}

function isTurnRunning() {
  return Boolean(state.detail?.messages?.some(m => m.kind === 'progress' && m.meta?.status === 'running'));
}

async function openDetail(id) {
  state.screen = 'detail';
  state.detailId = id;
  state.detail = null;
  detailNewBelow = 0;
  state.draft = state.draftById[id] || '';
  lastMsgHash = '';
  draw();

  // 1. 先读内存/IndexedDB 本地缓存秒开，随后从 maxSeq-49 增量拉新（不整屏重拉）
  let cached = detailMemCache.get(id) || null;
  if (!cached) cached = await cacheGet(`detail:${id}`).catch(() => null);
  const hasCache = Boolean(cached?.messages?.length && state.detailId === id && state.screen === 'detail');
  if (hasCache && state.detailId === id) {
    state.detail = { ...cached, messages: cached.messages.slice() };
    draw();
    toastQuietStatus('已显示本地缓存，同步最新中…');
  }

  const reqFromSeq = hasCache && state.detail ? nextFromSeq(state.detail.messages) : 0;
  try {
    let data = await transport.call('mwAgentSession', reqFromSeq > 0 ? { id, fromSeq: reqFromSeq } : { id });
    if (state.detailId !== id || state.screen !== 'detail') return;
    if (hasCache && state.detail) {
      const m = mergeDetailPayload(state.detail, data, reqFromSeq);
      data = m.detail;
      if (m.needsFullReload) {
        try { data = await transport.call('mwAgentSession', { id }); } catch {}
      }
    }
    if (data?.session?.agent_type === 'doubao' && (data.messages || []).length === 0 && !hasCache) {
      try { data = await transport.call('mwAgentSessionOpen', { id }); } catch {}
    }
    if (state.detailId !== id || state.screen !== 'detail') return;
    state.detail = data;
    scheduleDetailCachePersist(data);
    try { await transport.call('mwAgentSessionMarkRead', { id }); } catch {}
    draw();
    refreshListQuiet();
  } catch (err) {
    if (hasCache && state.detailId === id && state.screen === 'detail') {
      toastQuietStatus('网络暂不可用 · 正在展示本地缓存');
      return;
    }
    toast(err.message || '打开会话失败');
    state.screen = 'sessions';
    state.detailId = '';
    draw();
  }
}

function toastQuietStatus(text) {
  if (!voiceStatusAllowed()) return;
  const bar = document.querySelector('.m-model-bar-hint');
  if (bar) bar.textContent = text;
}

function voiceStatusAllowed() { return true; }

// ---------------- 页面渲染 ----------------

function renderAuthScreen(errorMsg = '') {
  clearInterval(pollTimer);
  clearInterval(liveTimer);
  app.replaceChildren(
    el('div', { class: 'm-auth-page' }, [
      el('div', { class: 'm-auth-card' }, [
        el('div', { class: 'm-auth-logo', text: 'C' }),
        el('h1', { text: '连接你的 Compere' }),
        el('p', { class: 'm-muted', text: '扫码或在电脑端「手机接入」弹窗复制配对链接粘贴到这里。' }),
        errorMsg ? el('p', { class: 'm-error-box', text: errorMsg, role: 'alert' }) : null,
        el('input', {
          id: 'mPairInput',
          class: 'm-input',
          type: 'text',
          placeholder: isNativeShell() ? '粘贴完整配对链接（https://… 或 http://…）' : '粘贴配对链接或配对码',
          value: bootPairInput,
          autocapitalize: 'off',
          autocomplete: 'off',
        }),
        el('button', {
          class: 'm-btn-primary m-btn-block',
          type: 'button',
          text: '配对并连接',
          onClick: () => {
            const input = document.getElementById('mPairInput').value;
            bootPairInput = input;
            const cfg = parsePairFromText(input);
            if (!cfg) {
              state.pairingUrlError = isNativeShell()
                ? '原生 App 内请粘贴完整配对链接（电脑端「手机接入」弹窗可一键复制公网或局域网链接）'
                : '请输入有效的配对链接或配对码';
              renderAuthScreen(state.pairingUrlError);
              return;
            }
            currentWsUrl = cfg.wsUrl;
            currentChannel = cfg.channel;
            state.channel = cfg.channel;
            transport?.disconnect();
            transport = createTransport();
            transport.configure(cfg, { deviceId: cfg.deviceId });
            transport.connect({ pairCode: cfg.pair }).catch(err => {
              renderAuthScreen(err.message || '配对失败');
            });
          },
        }),
        el('p', {
          class: 'm-hint',
          text: isNativeShell()
            ? '提示：推荐粘贴公网配对链接（可在不同 Wi-Fi / 4G / 5G 下连接）；与电脑同一局域网时也可粘贴局域网链接。'
            : '提示：用手机系统相机直接扫桌面端二维码即可自动打开并配对。',
        }),
      ]),
    ]),
  );
}

function drawBanner() {
  const banner = document.getElementById('mBanner');
  if (!banner) return;
  banner.hidden = state.conn === 'online' || state.conn === 'booting';
  if (!banner.hidden) {
    banner.querySelector('.m-banner-text').textContent = state.connMsg || '正在重连桌面端…';
  }
}

const svgWrap = inner => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const TAB_ICONS = {
  sessions: svgWrap('<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.8-.3-4-.9L3 20.5l1.4-5.5A8.5 8.5 0 1 1 21 11.5z"/>'),
  notices: svgWrap('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
  me: svgWrap('<circle cx="12" cy="8" r="4"/><path d="M5 21a7 7 0 0 1 14 0"/>'),
  board: svgWrap('<rect x="3" y="4" width="5" height="16" rx="1.4"/><rect x="9.5" y="4" width="5" height="10" rx="1.4"/><rect x="16" y="4" width="5" height="6" rx="1.4"/>'),
};
const PIN_ICON_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3.5h6l-1.2 6.5 3.7 2.5H6.5l3.7-2.5L9 3.5z"/></svg>';

function topbar({ title, back = false, actions = [] }) {
  const dotClass = state.conn === 'online' ? 'is-online' : (state.conn === 'connecting' || state.conn === 'reconnecting' ? 'is-busy' : 'is-offline');
  // 详情页的会话名支持双击或长按改名（与桌面端、原生 App 同一套双向覆盖规则）
  const titleEl = el('h1', { class: 'm-topbar-title', text: title });
  if (back) {
    let pressTimer = null;
    const begin = event => {
      event?.preventDefault?.();
      beginRenameSession();
    };
    titleEl.addEventListener('dblclick', begin);
    titleEl.addEventListener('touchstart', () => {
      pressTimer = setTimeout(() => { pressTimer = null; begin(); }, 520);
    }, { passive: true });
    const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
    titleEl.addEventListener('touchend', cancelPress);
    titleEl.addEventListener('touchmove', cancelPress);
    titleEl.addEventListener('touchcancel', cancelPress);
    titleEl.title = '双击或长按可重命名会话';
  }
  return el('header', { class: 'm-topbar' }, [
    back ? el('button', { class: 'm-back-btn', type: 'button', 'aria-label': '返回会话列表', text: '‹', onClick: backToList }) : null,
    el('div', { class: 'm-topbar-title-wrap' }, [
      !back ? el('img', { class: 'm-brand-logo', src: BRAND_LOGO, alt: '' }) : null,
      el('span', { class: 'm-status-dot ' + dotClass, title: state.conn === 'online' ? '已连接' : '未连接' }),
      titleEl,
    ]),
    el('div', { class: 'm-topbar-actions' }, actions),
  ]);
}

function tabbar() {
  const unread = state.list?.unreadSummary?.unreadMessages || 0;
  const noticeUnread = Number(state.notices?.unread) || 0;
  const badge = n => (n > 0 ? el('span', { class: 'm-tab-badge', text: n > 99 ? '99+' : String(n) }) : null);
  const item = (key, icon, label, b) => el('button', {
    type: 'button',
    class: 'm-tab-item' + (state.tab === key && state.screen !== 'detail' ? ' is-active' : ''),
    onClick: () => {
      state.tab = key;
      state.screen = key;
      state.detailId = '';
      state.detail = null;
      if (key === 'notices' && !state.notices?.rows) refreshNoticesQuiet(); else draw();
      if (key === 'notices') refreshNoticesQuiet();
      if (key === 'board' && !state.board) loadBoard();
    },
  }, [el('span', { class: 'm-tab-icon', html: TAB_ICONS[icon] || '' }), el('span', { text: label }), b]);

  return el('nav', { class: 'm-tabbar', 'aria-label': '移动端主导航' }, [
    item('sessions', 'sessions', '会话', badge(unread)),
    item('notices', 'notices', '通知', badge(noticeUnread)),
    item('board', 'board', '进展', null),
    item('me', 'me', '我的', null),
  ]);
}

function drawToast() {
  let node = document.getElementById('mToast');
  if (!state.toast) { node?.remove(); return; }
  if (!node) {
    node = el('div', { id: 'mToast', class: 'm-toast', role: 'status' });
    document.body.append(node);
  }
  node.textContent = state.toast;
}

function draw() {
  drawToast();
  if (state.conn === 'online' && !state.list && state.screen !== 'notices' && state.screen !== 'me') {
    app.replaceChildren(el('div', { class: 'm-loading', text: '正在加载会话…' }));
    bootData();
    return;
  }
  if (state.screen === 'detail') { drawDetail(); return; }
  if (state.tab === 'notices' || state.screen === 'notices') { drawNotices(); return; }
  if (state.tab === 'board' || state.screen === 'board') { drawBoard(); return; }
  if (state.tab === 'me' || state.screen === 'me') { drawMe(); return; }
  drawSessions();
}


function openNewSessionDialog() {
  const overlay = el('div', { class: 'm-modal-mask', style: 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px' });
  const typeSel = el('select', { style: 'width:100%;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:10px;font-size:14px' }, [
    el('option', { value: 'codex', text: 'Codex' }),
    el('option', { value: 'doubao', text: '豆包' }),
    el('option', { value: 'ruyi', text: '如意' }),
  ]);
  const titleInput = el('input', { type: 'text', placeholder: '会话名称（可选）', style: 'width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:10px;font-size:14px' });
  const cwdInput = el('input', { type: 'text', placeholder: '工作目录（可填电脑目录路径，新路径会自动创建）', style: 'width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:8px;font-size:14px' });
  const cwdRecentSel = el('select', { style: 'width:100%;padding:7px 9px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:12px;font-size:12.5px;display:none' }, [el('option', { value: '', text: '点选最近使用的电脑目录…' })]);
  cwdRecentSel.onchange = () => { if (cwdRecentSel.value) cwdInput.value = cwdRecentSel.value; };
  transport.call('mwAgentBrowseWorkdir', {}).then(info => {
    if (info?.defaultDir && !cwdInput.value) cwdInput.value = info.defaultDir;
    for (const dir of (info?.recents || [])) {
      cwdRecentSel.appendChild(el('option', { value: dir, text: '常用：' + dir }));
    }
    if ((info?.recents || []).length) cwdRecentSel.style.display = 'block';
  }).catch(() => {});
  const createBtn = el('button', { class: 'm-btn-primary', type: 'button', text: '创建并进入' });
  const cancelBtn = el('button', { class: 'm-btn-small', type: 'button', text: '取消', onClick: () => overlay.remove() });
  createBtn.onclick = async () => {
    createBtn.disabled = true;
    createBtn.textContent = '创建中…';
    try {
      const res = await transport.call('mwAgentSessionCreate', { agentType: typeSel.value, title: titleInput.value.trim(), workdir: cwdInput.value.trim() });
      const sess = res?.session;
      if (!sess?.id) throw new Error('创建失败：未返回会话');
      overlay.remove();
      await refreshList().catch(() => {});
      await openDetail(sess.id);
      toast('会话已创建，发送第一条消息开始对话');
    } catch (err) {
      createBtn.disabled = false;
      createBtn.textContent = '创建并进入';
      toast(err?.message || '创建失败');
    }
  };
  overlay.appendChild(el('div', { style: 'background:#fff;color:#0f172a;border-radius:14px;padding:18px;width:100%;max-width:360px' }, [
    el('h3', { text: '新建智能体会话', style: 'margin:0 0 14px;font-size:16px' }),
    typeSel, titleInput, cwdInput, cwdRecentSel,
    el('p', { text: 'WorkBuddy 暂不支持新建直聊，仅支持同步查看历史。', style: 'font-size:12px;color:#64748b;margin:0 0 12px' }),
    el('div', { style: 'display:flex;justify-content:flex-end;gap:10px' }, [cancelBtn, createBtn]),
  ]));
  document.body.appendChild(overlay);
}

function drawSessions() {
  const s = state.list || { sessions: [], unreadSummary: {}, enabled: false };
  const types = ['all', 'codex', 'doubao', 'workbuddy', 'ruyi', ...[...state.seenTypes].filter(t => !['codex', 'doubao', 'workbuddy', 'ruyi'].includes(t))];
  const syncActions = [
    el('button', {
      class: 'm-btn-small',
      type: 'button',
      text: '＋ 新建',
      onClick: openNewSessionDialog,
    }),
    el('button', {
      class: 'm-btn-small',
      type: 'button',
      disabled: state.syncing,
      text: state.syncing ? '同步中…' : '立即同步',
      onClick: doSyncNow,
    }),
  ];
  const searchInput = el('input', {
    class: 'm-search-input',
    type: 'search',
    placeholder: '搜索标题、目录或消息…',
    value: state.query,
    oninput: e => {
      state.query = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const pos = e.target.value.length;
        try { await refreshList(); drawSessionsKeepFocus(searchInput, pos); } catch (err) { toast(err.message); }
      }, 250);
    },
  });

  const showAllList = !!String(state.query || '').trim() || !!state.unreadOnly;
  const listLimit = state.listLimit || 30;
  const visibleSessions = (showAllList || listLimit >= s.sessions.length) ? s.sessions : s.sessions.slice(0, listLimit);
  const hiddenCount = s.sessions.length - visibleSessions.length;
  const loadMoreBtn = hiddenCount > 0 ? el('button', { type: 'button', class: 'm-btn-secondary m-load-more-btn', style: 'margin:10px 14px;width:calc(100% - 28px);', text: `加载更早会话（还有 ${hiddenCount} 个已缓存本地，再显示 30 个）`,
    onClick: (ev) => {
      const next = s.sessions.slice(state.listLimit || 30, (state.listLimit || 30) + 30);
      state.listLimit = (state.listLimit || 30) + 30;
      for (const item of next) listWrap.appendChild(sessionRow(item));
      const left = s.sessions.length - (state.listLimit || 30);
      if (left > 0) ev.currentTarget.textContent = `加载更早会话（还有 ${left} 个已缓存本地，再显示 30 个）`;
      else ev.currentTarget.remove();
    } }) : null;
  const listWrap = el('div', { id: 'mSessionList', class: 'm-session-list' }, s.sessions.length ? [...visibleSessions.map(sessionRow), ...(loadMoreBtn ? [loadMoreBtn] : [])] : [
    el('div', { class: 'm-empty' }, [
      el('p', { text: s.enabled ? '没有匹配的会话' : 'Codex 会话同步尚未开启' }),
      !s.enabled ? el('button', { class: 'm-btn-primary', type: 'button', text: '开启同步', onClick: async () => {
        try { await transport.call('mwAgentSessionsToggle', { enabled: true }); await doSyncNow(); } catch (err) { toast(err.message); }
      } }) : null,
    ]),
  ]);



  const page = el('div', { class: 'm-page' }, [
    topbar({ title: '会话', actions: syncActions }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [
      el('span', { class: 'm-banner-text' }), el('button', { type: 'button', text: '重连', onClick: reconnectNow }),
    ]),
    el('div', { class: 'm-filter-head' }, [
      el('div', { class: 'm-type-tabs', id: 'mTypeTabs', role: 'tablist' }, [
        el('div', { class: 'm-type-indicator', id: 'mTypeIndicator', 'aria-hidden': 'true' }),
        ...types.map(t => el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(state.agentType === t),
          class: 'm-type-tab' + (state.agentType === t ? ' is-active' : ''),
          text: t === 'all' ? '全部' : typeLabel(t),
          onClick: () => {
            const curIdx = Math.max(0, types.indexOf(state.agentType));
            const nextIdx = types.indexOf(t);
            changeTypeTab(t, nextIdx > curIdx ? 1 : nextIdx < curIdx ? -1 : 0, types);
          },
        })),
      ]),
      el('div', { class: 'm-filter-row' }, [searchInput,
        el('label', { class: 'm-check-label' }, [
          el('input', { type: 'checkbox', checked: state.unreadOnly, onchange: async e => { state.unreadOnly = e.target.checked; try { await refreshList(); draw(); } catch {} } }),
          '未读',
        ]),
        el('label', { class: 'm-check-label' }, [
          el('input', { type: 'checkbox', checked: state.pinnedOnly, onchange: async e => { state.pinnedOnly = e.target.checked; try { await refreshList(); draw(); } catch {} } }),
          '置顶',
        ]),
      ]),
      el('div', { class: 'm-filter-meta' }, [
        el('span', { class: 'm-muted-small', text: `会话 ${s.sessions?.length ?? 0} · 未读 ${s.unreadSummary?.unreadMessages || 0}` }),
        (s.unreadSummary?.unreadMessages > 0) ? el('button', { class: 'm-link-btn', type: 'button', text: '全部已读', onClick: async () => {
          try { await transport.call('mwAgentSessionMarkRead', { all: true }); await refreshList(); draw(); } catch (err) { toast(err.message); }
        } }) : null,
      ]),
    ]),
    (() => {
      let sx = 0, sy = 0, tracking = false, horiz = false, lastX = 0, lastT = 0, vx = 0, startIndicator = null;
      const resetPanel = (node, back = true) => {
        node.style.transition = 'transform 210ms cubic-bezier(.2,0,0,1), opacity 210ms cubic-bezier(.2,0,0,1)';
        node.style.transform = 'translate3d(0,0,0)';
        node.style.opacity = '1';
        setTimeout(() => { node.style.transition = ''; }, 230);
        if (back) positionIndicatorAtFraction(Math.max(0, types.indexOf(state.agentType)));
      };
      return el('main', {
        class: 'm-scroll-body m-sessions-scroll',
        ontouchstart: e => {
          const t = e.touches[0];
          if (!t || e.touches.length > 1) { tracking = false; return; }
          sx = lastX = t.clientX; sy = t.clientY; tracking = true; horiz = false;
          lastT = Date.now(); vx = 0;
          startIndicator = readIndicatorBox();
          positionIndicatorAtFraction(Math.max(0, types.indexOf(state.agentType)));
        },
        ontouchmove: e => {
          if (!tracking) return;
          const t = e.touches[0];
          if (!t) return;
          const dx = t.clientX - sx, dy = t.clientY - sy;
          if (!horiz) {
            if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { tracking = false; return; }
            if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) horiz = true;
            else return;
          }
          const now = Date.now();
          const dt = Math.max(1, now - lastT);
          vx = (t.clientX - lastX) / dt * 1000;
          lastX = t.clientX; lastT = now;
          const w = e.currentTarget.clientWidth || 360;
          const cur = Math.max(0, types.indexOf(state.agentType));
          const damped = rubberBandDx(dx, w, cur === 0, cur === types.length - 1);
          e.currentTarget.style.transition = 'none';
          e.currentTarget.style.transform = `translate3d(${damped.toFixed(1)}px,0,0)`;
          e.currentTarget.style.opacity = String(1 - 0.16 * Math.min(1, Math.abs(damped) / w));
          positionIndicatorAtFraction(indicatorProgressForDrag(cur, types.length, dx, w), true);
        },
        ontouchend: e => {
          if (!tracking) return;
          tracking = false;
          const node = e.currentTarget;
          const t = e.changedTouches[0];
          const dx = (t?.clientX ?? lastX) - sx;
          const w = node.clientWidth || 360;
          const cur = Math.max(0, types.indexOf(state.agentType));
          const target = horiz ? swipeTargetIndex(cur, types.length, dx, vx, w) : cur;
          horiz = false;
          if (target !== cur) {
            const dir = target > cur ? 1 : -1;
            node.style.transition = 'transform 110ms cubic-bezier(.4,0,1,1), opacity 110ms';
            node.style.transform = `translate3d(${-dir * w * 0.2}px,0,0)`;
            node.style.opacity = '0.4';
            setTimeout(() => changeTypeTab(types[target], dir, types), 105);
          } else {
            resetPanel(node, true);
          }
        },
        ontouchcancel: e => { tracking = false; horiz = false; resetPanel(e.currentTarget, true); },
      }, [listWrap]);
    })(),
    tabbar(),
  ]);
  app.replaceChildren(page);
  placeTypeIndicatorAfterDraw();
  drawBanner();
}

function drawSessionsKeepFocus(inputEl, cursorPos) {
  drawSessions();
  const next = document.querySelector('.m-search-input');
  if (next) {
    next.focus();
    try { next.setSelectionRange(cursorPos, cursorPos); } catch {}
  }
}

function sessionRow(sess) {
  const lastBody = sess.snippet || shortCwd(sess.cwd);
  const logoUrl = agentLogoDataUrl(sess.agent_type);
  return el('button', {
    type: 'button',
    class: 'm-session-row' + (state.detailId === sess.id ? ' is-current' : ''),
    onClick: () => openDetail(sess.id),
  }, [
    el('span', { class: 'm-row-avatar', 'aria-hidden': 'true' }, [
      logoUrl ? el('img', { class: 'm-row-logo', src: logoUrl, alt: '' }) : el('span', { class: 'm-row-logo-letter', text: typeLabel(sess.agent_type).slice(0, 1) }),
    ]),
    el('div', { class: 'm-row-body' }, [
      el('div', { class: 'm-session-row-top' }, [
        el('span', { class: 'm-session-title', text: sess.title || '未命名会话' }),
        sess.pinned ? el('span', { class: 'm-pin-mark', html: PIN_ICON_SVG, title: '已置顶' }) : null,
        sess.unread > 0 ? el('span', { class: 'm-unread-badge', text: sess.unread > 99 ? '99+' : String(sess.unread) }) : null,
      ]),
      el('div', { class: 'm-session-row-sub', text: lastBody }),
      el('div', { class: 'm-session-row-meta', text: `${sess.message_count || 0} 条 · ${fmtTime(sess.updated_at)}` }),
    ]),
  ]);
}

async function doSyncNow() {
  if (state.syncing) return;
  state.syncing = true;
  draw();
  try {
    await transport.call('mwAgentSessionsSync');
    await refreshList();
    toast('会话列表已同步');
  } catch (err) {
    toast(err.message || '同步失败');
  } finally {
    state.syncing = false;
    draw();
  }
}

function reconnectNow() {
  if (!transport) return bootConnection();
  transport.manualClose = false;
  transport.connect({ token: transport.token || saved?.token || '' }).catch(() => {});
}

// ---------------- 会话详情 ----------------

function backToList() {
  state.screen = 'sessions';
  state.tab = 'sessions';
  state.detailId = '';
  state.detail = null;
  lastMsgHash = '';
  draw();
  refreshListQuiet();
}

function drawDetail() {
  const sess = state.detail?.session;
  const actions = [];
  if (sess) {
    actions.push(el('button', {
      type: 'button',
      class: 'm-btn-small' + (sess.pinned ? ' is-on' : ''),
      text: sess.pinned ? '已置顶' : '置顶',
      onClick: async () => {
        try {
          await transport.call('mwAgentSessionPin', { id: sess.id, pinned: !sess.pinned });
          await fetchDetailIncremental({ forceFull: false });
          drawDetail();
          refreshListQuiet();
        } catch (err) { toast(err.message); }
      },
    }));
    if (sess.agent_type === 'doubao') {
      actions.push(el('button', {
        type: 'button',
        class: 'm-btn-small',
        text: '刷新历史',
        onClick: async () => {
          try {
            state.detail = await transport.call('mwAgentSessionOpen', { id: sess.id, refresh: true });
            lastMsgHash = '';
            drawDetail();
          } catch (err) { toast(err.message); }
        },
      }));
    }
  }

  const composerWrap = el('div', { id: 'mComposerWrap', class: 'm-composer-wrap' });
  const msgWrap = el('main', { id: 'mMsgScroll', class: 'm-msg-scroll' }, [
    el('div', { id: 'mMsgList', class: 'm-msg-list' }, state.detail ? [] : [el('p', { class: 'm-muted m-center-pad', text: '加载消息中…' })]),
  ]);
  const backBottom = el('button', {
    type: 'button',
    id: 'mBackBottomBtn',
    class: 'm-back-bottom',
    text: detailNewBelow > 0 ? `↓ ${detailNewBelow} 条新消息` : '↓ 回到底部',
    onClick: () => scrollDetailToBottom(),
  });
  backBottom.hidden = true;
  const msgStage = el('div', { class: 'm-msg-stage' }, [msgWrap, backBottom]);
  const page = el('div', { class: 'm-page m-detail-page' }, [
    topbar({ title: sess?.title || '会话详情', back: true, actions }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [
      el('span', { class: 'm-banner-text' }), el('button', { type: 'button', text: '重连', onClick: reconnectNow }),
    ]),
    el('div', { id: 'mModelBar', class: 'm-model-bar', hidden: !sess || sess.agent_type !== 'codex' }),
    msgStage,
    composerWrap,
  ]);
  msgWrap.addEventListener('scroll', updateBackBottomBtn, { passive: true });
  app.replaceChildren(page);
  renderModelBar();
  drawBanner();
  if (state.detail) {
    drawDetailMessages(true, true);
    drawComposer();
    requestAnimationFrame(updateBackBottomBtn);
  } else if (sess === undefined) {
    drawDetailHead();
  }
}

function drawDetailHead() {
  const h1 = document.querySelector('.m-topbar-title');
  if (h1 && state.detail?.session) h1.textContent = state.detail.session.title || '会话详情';
  renderModelBar();
}

let renamingSession = false;
function beginRenameSession() {
  openRenameSheet();
}

// 页内改名弹层：与桌面就地编辑、原生 App 长按菜单共用同一套双向覆盖规则，替代系统 prompt（移动端不可控且无科技感）
function openRenameSheet() {
  const sess = state.detail?.session;
  if (!sess || renamingSession) return;
  document.getElementById('mRenameMask')?.remove();
  const mask = el('div', {
    id: 'mRenameMask', class: 'm-sheet-mask',
    onClick: event => { if (event.target === event.currentTarget) mask.remove(); },
  });
  const input = el('input', {
    class: 'm-sheet-input', type: 'text', value: sess.title || '',
    placeholder: '输入会话名称', maxlength: '120', autocomplete: 'off',
  });
  const save = el('button', { type: 'button', class: 'm-btn-primary m-sheet-apply', text: '保存' });
  const performSave = async () => {
    const title = String(input.value || '').trim().slice(0, 120);
    if (!title) { toast('会话名不能为空'); return; }
    if (title === sess.title) { mask.remove(); return; }
    renamingSession = true;
    save.disabled = true;
    save.textContent = '保存中…';
    try {
      const res = await transport.call('mwAgentSessionRename', { id: sess.id, title });
      const nextTitle = res?.renamed?.title || title;
      if (state.detail?.session?.id === sess.id) {
        state.detail.session = { ...state.detail.session, title: nextTitle, title_manual: 1 };
        scheduleDetailCachePersist(state.detail);
      }
      if (res?.sessions) state.list = res;
      drawDetailHead();
      mask.remove();
      toast('已改名');
    } catch (error) {
      toast(String(error?.message || error));
      save.disabled = false;
      save.textContent = '保存';
    } finally {
      renamingSession = false;
    }
  };
  save.addEventListener('click', performSave);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); performSave(); }
  });
  const card = el('div', { class: 'm-sheet-card', onClick: event => event.stopPropagation() }, [
    el('div', { class: 'm-sheet-head' }, [
      el('strong', { text: '重命名会话' }),
      el('button', { type: 'button', class: 'm-link-btn', text: '关闭', onClick: () => mask.remove() }),
    ]),
    el('p', { class: 'm-sheet-status', text: '三端双向覆盖：谁最后改谁生效，上游改名会覆盖本机名。' }),
    input,
    save,
  ]);
  mask.append(card);
  document.body.append(mask);
  setTimeout(() => { try { input.focus(); input.select(); } catch {} }, 30);
}

const EFFORT_TEXT = { '': '默认强度', none: '无', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
const effortText = e => EFFORT_TEXT[e] || e || '默认强度';

function renderModelBar() {
  const bar = document.getElementById('mModelBar');
  if (!bar) return;
  const sess = state.detail?.session;
  if (!sess || sess.agent_type !== 'codex') { bar.hidden = true; return; }
  bar.hidden = false;
  const modelLabel = sess.model ? sess.model : '默认模型';
  bar.replaceChildren(
    el('button', { type: 'button', class: 'm-model-chip is-model', text: `${modelLabel} ⌄`, onClick: () => openModelSheet(sess.id) }),
    el('button', { type: 'button', class: 'm-model-chip', text: `推理：${effortText(sess.effort)}`, onClick: () => openModelSheet(sess.id) }),
    el('span', { class: 'm-model-bar-hint', text: '切换模型/强度' }),
  );
}

function openModelSheet(sessionId) {
  document.getElementById('mModelSheetMask')?.remove();
  let selectedModel = state.detail?.session?.model || '';
  let selectedEffort = state.detail?.session?.effort || '';
  const mask = el('div', { id: 'mModelSheetMask', class: 'm-sheet-mask', onClick: e => { if (e.target === e.currentTarget) mask.remove(); } });
  const modelListEl = el('div', { class: 'm-sheet-models' });
  const effortListEl = el('div', { class: 'm-sheet-efforts' });
  const statusEl = el('p', { class: 'm-sheet-status', text: '正在加载模型目录…' });
  const inputEl = el('input', { class: 'm-sheet-input', type: 'text', placeholder: '也可手动输入模型 ID（如 deepseek-v4-pro）', value: '' });

  const DEFAULT_EFFORTS = [
    { value: '', label: '默认' }, { value: 'low', label: '低' }, { value: 'medium', label: '中' },
    { value: 'high', label: '高' }, { value: 'xhigh', label: '极高' }, { value: 'max', label: '最高' },
  ];

  function renderOpts(models) {
    const all = [{ id: '', name: '默认模型（跟随 Codex 配置）', description: '使用账号默认模型与强度', defaultEffort: '', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, ...models];
    modelListEl.replaceChildren(...all.map(m => {
      const sel = m.id === selectedModel;
      return el('button', {
        type: 'button', class: 'm-sheet-model-row' + (sel ? ' is-sel' : ''),
        onClick: () => {
          selectedModel = m.id;
          const allowed = (m.efforts || []);
          if (selectedEffort && !allowed.includes(selectedEffort)) selectedEffort = m.defaultEffort || 'medium';
          renderOpts(models);
        },
      }, [
        el('div', { class: 'm-sheet-model-text' }, [
          el('div', { class: 'm-sheet-model-name', text: m.name || m.id }),
          m.description ? el('div', { class: 'm-sheet-model-desc', text: m.description }) : null,
        ]),
        sel ? el('span', { class: 'm-sheet-check', text: '✓' }) : null,
      ]);
    }));
    const found = all.find(m => m.id === selectedModel) || all[0];
    const effs = (found.efforts && found.efforts.length) ? found.efforts : ['low', 'medium', 'high', 'xhigh', 'max'];
    const chips = [{ value: '', label: '默认' }, ...effs.map(v => ({ value: v, label: EFFORT_TEXT[v] || v }))];
    effortListEl.replaceChildren(...chips.map(e => el('button', {
      type: 'button', class: 'm-effort-chip' + (e.value === selectedEffort ? ' is-sel' : ''), text: e.label,
      onClick: () => { selectedEffort = e.value; renderOpts(models); },
    })));
  }

  const applyBtn = el('button', {
    type: 'button', class: 'm-btn-primary m-sheet-apply', text: '应用',
    onClick: async () => {
      const manual = inputEl.value.trim();
      const mId = manual || selectedModel;
      applyBtn.disabled = true;
      applyBtn.textContent = '应用中…';
      try {
        await transport.call('mwAgentSessionSetModel', { id: sessionId, model: mId, effort: selectedEffort });
        if (state.detail?.session?.id === sessionId) {
          state.detail.session = { ...state.detail.session, model: mId, effort: selectedEffort };
          scheduleDetailCachePersist(state.detail);
          renderModelBar();
        }
        mask.remove();
        toast('已切换模型与推理强度，下条消息生效');
      } catch (err) {
        toast(err.message || '保存失败');
        applyBtn.disabled = false;
        applyBtn.textContent = '应用';
      }
    },
  });

  renderOpts(h5ModelCatalogCache || []);
  const card = el('div', { class: 'm-sheet-card', onClick: e => e.stopPropagation() }, [
    el('div', { class: 'm-sheet-head' }, [
      el('strong', { text: '切换模型与推理强度' }),
      el('button', { type: 'button', class: 'm-link-btn', text: '关闭', onClick: () => mask.remove() }),
    ]),
    statusEl,
    el('div', { class: 'm-sheet-scroll' }, [
      el('div', { class: 'm-sheet-label', text: '模型' }),
      modelListEl,
      el('div', { class: 'm-sheet-label', text: '推理强度' }),
      effortListEl,
      el('div', { class: 'm-sheet-label', text: '自定义模型标识（可选）' }),
      inputEl,
    ]),
    applyBtn,
  ]);
  mask.append(card);
  document.body.append(mask);

  transport.call('mwAgentSessionModels', { refresh: false }).then(res => {
    const models = Array.isArray(res?.models) ? res.models : [];
    if (models.length) h5ModelCatalogCache = models;
    if (!mask.isConnected) return;
    statusEl.textContent = models.length
      ? (res.stale ? '在线目录暂不可达，使用缓存模型列表' : `已加载 ${models.length} 个 Codex 模型`)
      : '目录为空，可在下方手动输入模型标识';
    renderOpts(models);
  }).catch(err => {
    if (mask.isConnected) statusEl.textContent = `${err?.message || '获取模型目录失败'}，可手动输入模型标识`;
  });
}

function updateBackBottomBtn() {
  const scroller = document.getElementById('mMsgScroll');
  const btn = document.getElementById('mBackBottomBtn');
  if (!scroller || !btn) return;
  const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (dist < 80 && detailNewBelow) detailNewBelow = 0;
  const show = dist > 280 || (detailNewBelow > 0 && dist > 100);
  btn.hidden = !show;
  if (show) btn.textContent = detailNewBelow > 0 ? `↓ ${detailNewBelow} 条新消息` : '↓ 回到底部';
}

function scrollDetailToBottom() {
  const scroller = document.getElementById('mMsgScroll');
  if (!scroller) return;
  detailNewBelow = 0;
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
  setTimeout(updateBackBottomBtn, 350);
}

// ---------- 平滑 Tab 切换与连续下划线 ----------
async function changeTypeTab(nextType, direction = 0, types = null) {
  if (state.agentType === nextType) return;
  state.agentType = nextType;
  applyCachedListSync();
  if (!state.list) state.list = { sessions: [], unreadSummary: {}, enabled: true };
  draw();
  if (direction !== 0) {
    const sc = document.querySelector('.m-sessions-scroll');
    if (sc) sc.classList.add(direction > 0 ? 'm-swipe-in-left' : 'm-swipe-in-right');
  }
  try {
    await refreshList();
    if (state.screen !== 'detail' && state.tab === 'sessions') draw();
  } catch (err) {
    if (!applyCachedListSync()) toast(err.message || '加载会话失败');
  }
}

function readIndicatorBox() {
  const ind = document.getElementById('mTypeIndicator');
  if (!ind) return null;
  const tf = ind.style.transform || '';
  const m = tf.match(/translateX\(([-\d.]+)px\)/);
  const w = parseFloat(ind.style.width);
  if (!m || !Number.isFinite(w)) return lastIndicatorBox;
  return { left: parseFloat(m[1]) || 0, width: w };
}

function positionIndicatorAtFraction(frac, live = false) {
  const bar = document.getElementById('mTypeTabs');
  const ind = document.getElementById('mTypeIndicator');
  if (!bar || !ind) return;
  const pills = [...bar.querySelectorAll('.m-type-tab')];
  if (!pills.length) return;
  const f = Math.max(0, Math.min(pills.length - 1, frac));
  const i0 = Math.floor(f), i1 = Math.ceil(f), t = f - i0;
  const b0 = pills[i0], b1 = pills[i1];
  const left = b0.offsetLeft * (1 - t) + b1.offsetLeft * t;
  const width = b0.offsetWidth * (1 - t) + b1.offsetWidth * t;
  ind.style.transition = live ? 'none' : 'transform 220ms cubic-bezier(.2,0,0,1), width 220ms cubic-bezier(.2,0,0,1)';
  ind.style.width = `${width.toFixed(1)}px`;
  ind.style.transform = `translateX(${left.toFixed(1)}px)`;
  lastIndicatorBox = { left, width };
}

function placeTypeIndicatorAfterDraw() {
  const bar = document.getElementById('mTypeTabs');
  if (!bar) return;
  const active = bar.querySelector('.m-type-tab.is-active') || bar.querySelector('.m-type-tab');
  const ind = document.getElementById('mTypeIndicator');
  if (!active || !ind) return;
  const targetLeft = active.offsetLeft, targetWidth = active.offsetWidth;
  ind.style.width = `${targetWidth}px`;
  ind.style.transform = `translateX(${targetLeft}px)`;
  const from = lastIndicatorBox;
  lastIndicatorBox = { left: targetLeft, width: targetWidth };
  if (from && (Math.abs(from.left - targetLeft) > 1 || Math.abs(from.width - targetWidth) > 1)) {
    typeIndicatorAnim?.cancel?.();
    try {
      typeIndicatorAnim = ind.animate([
        { transform: `translateX(${from.left}px)`, width: `${from.width}px` },
        { transform: `translateX(${targetLeft}px)`, width: `${targetWidth}px` },
      ], { duration: 240, easing: 'cubic-bezier(.2,0,0,1)' });
    } catch {}
  }
}

function drawDetailMessages(force = false, scrollBottom = false) {
  const container = document.getElementById('mMsgList');
  const scroller = document.getElementById('mMsgScroll');
  if (!container || !scroller || !state.detail) return;
  const msgs = state.detail.messages || [];
  const sig = hashText(msgs.map(m => `${m.seq}:${m.kind}:${m.meta?.status || ''}:${m.body || ''}`).join('|'));
  if (!force && sig === lastMsgHash) {
    if (scrollBottom) scroller.scrollTop = scroller.scrollHeight;
    return;
  }
  const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const prevTop = scroller.scrollTop;
  lastMsgHash = sig;
  container.replaceChildren(...msgs.map(m => messageNode(m)));
  hydrateImagesIn(container);
  const curMax = maxSeqOf(msgs);
  if (scrollBottom) detailNewBelow = 0;
  if (nearBottom || scrollBottom) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  else {
    scroller.scrollTop = prevTop;
    if (curMax > 0) detailNewBelow = Math.min(99, detailNewBelow + 1);
  }
  drawComposer();
  requestAnimationFrame(updateBackBottomBtn);
}

function messageNode(m) {
  const isUser = m.role === 'user';
  const kind = m.kind || 'chat';
  const rolePill = kind === 'handoff-in'
    ? '<span class="m-pill is-handoff">交接</span>'
    : isUser
      ? '<span class="m-pill is-user">用户</span>'
      : kind === 'handoff' ? '<span class="m-pill is-handoff">交接</span>'
        : kind === 'receipt' ? '<span class="m-pill is-receipt">回执</span>'
          : pillHtml(state.detail?.session?.agent_type || 'codex');

  const cls = [
    'm-msg',
    isUser ? 'is-user' : 'is-assistant',
    kind !== 'chat' ? `is-kind-${kind}` : '',
    kind === 'progress' && m.meta?.status === 'running' ? 'is-running' : '',
  ].filter(Boolean).join(' ');

  const forkTag = m.meta?.forked ? '<span class="m-fork-pill" title="原会话正被 Codex 桌面写锁占用，已在带完整上下文的临时分支代执行并回写">分支代执行</span>' : '';
  const head = el('div', { class: 'm-msg-head' }, [
    el('span', { html: rolePill + forkTag }),
    el('time', { class: 'm-msg-time', text: m.meta?.timeApprox ? '' : fmtFullTime(m.at) }),
  ]);
  const body = el('div', { class: 'm-msg-body m-md' + (isAutomationMessage(m.body) ? ' is-automation' : ''), html: renderMessageHtml(m.body || '') });
  const originInfo = kind === 'handoff-in'
    ? { type: m.meta?.fromAgentType || 'codex', text: `交接自「${m.meta?.fromLabel || '来源会话'}」` }
    : kind === 'handoff'
      ? { type: '', text: `发送至「${m.meta?.targetLabel || '目标智能体'}」` }
      : kind === 'receipt'
        ? { type: '', text: `来自「${m.meta?.targetLabel || '交接回执'}」` }
        : null;
  const origin = originInfo
    ? el('div', { class: 'm-msg-origin' }, [
        ...(originInfo.type ? [el('span', { html: pillHtml(originInfo.type) })] : []),
        el('span', { class: 'm-msg-origin-title', text: originInfo.text }),
      ])
    : null;
  const node = el('article', { class: cls }, [head, ...(origin ? [origin] : []), body]);

  // meta.images 图片画廊：data: 直接显示；本机路径（如手机上传到 mobile-uploads）走 mwAgentSessionImage 水合，失败可点击重试
  const metaImages = Array.isArray(m.meta?.images)
    ? m.meta.images.map(x => (typeof x === 'string' ? { src: x } : x)).filter(x => x && x.src)
    : [];
  if (metaImages.length) {
    const g = el('div', { class: 'm-img-gallery' });
    const sid = state.detail?.session?.id || '';
    metaImages.slice(0, 9).forEach(item => {
      const src = String(item.src || '');
      const name = item.name || '会话图片';
      if (/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(src)) {
        g.append(el('img', { src, alt: name, class: 'm-msg-img', onClick: () => openLightbox(src) }));
        return;
      }
      const slot = el('div', { class: 'm-img-loading', text: '图片加载中…' });
      g.append(slot);
      const render = url => {
        if (!slot.isConnected) return;
        if (url) {
          slot.replaceWith(el('img', { src: url, alt: name, class: 'm-msg-img', onClick: () => openLightbox(url) }));
        } else {
          slot.className = 'm-img-retry';
          slot.textContent = '图片暂不可用，点击重试';
          slot.addEventListener('click', function retry() {
            slot.removeEventListener('click', retry);
            slot.className = 'm-img-loading';
            slot.textContent = '图片加载中…';
            loadRemoteImage(src, sid).then(render);
          });
        }
      };
      loadRemoteImage(src, sid).then(render);
    });
    node.append(g);
  }

  // 正文里路径图片槽（提取图片路径，最多 4 个）
  if (m.role === 'assistant' && m.body && kind === 'chat') {
    const paths = extractImagePaths(m.body).slice(0, 4);
    if (paths.length) {
      const pg = el('div', { class: 'm-img-gallery', dataset: { pathsFor: String(m.seq) } });
      node.append(pg);
      for (const src of paths) loadRemoteImage(src, state.detail.session.id).then(url => {
        if (!url || !pg.isConnected) return;
        const dup = [...pg.querySelectorAll('img')].some(im => im.src === url);
        if (!dup) pg.append(el('img', { src: url, alt: '图片', class: 'm-msg-img', onClick: () => openLightbox(url) }));
      });
    }
  }
  return node;
}

function loadRemoteImage(src, sessionId) {
  const key = `${sessionId}:${src}`;
  const cached = imageCache.get(key);
  if (typeof cached === 'string') return Promise.resolve(cached); // 仅缓存成功 dataUrl；失败删除以便点击重试
  if (cached instanceof Promise) return cached;                 // 同 key 在途请求去重
  const p = transport.call('mwAgentSessionImage', { src, sessionId })
    .then(r => {
      const url = r?.dataUrl || '';
      if (url) imageCache.set(key, url); else imageCache.delete(key);
      return url;
    })
    .catch(() => { imageCache.delete(key); return ''; });
  imageCache.set(key, p);
  return p;
}

function hydrateImagesIn(container) {
  const sid = state.detail?.session?.id || '';
  for (const slot of container.querySelectorAll('.mw-md-image-slot')) {
    if (slot.dataset.hydrated === '1') continue;
    slot.dataset.hydrated = '1';
    const src = slot.dataset.imageSrc || '';
    if (src.startsWith('data:image/')) {
      const img = el('img', { src, class: 'm-msg-img', alt: '图片', onClick: () => openLightbox(src) });
      slot.replaceWith(img);
      continue;
    }
    loadRemoteImage(src, sid).then(url => {
      if (!slot.isConnected) return;
      if (url) slot.replaceWith(el('img', { src: url, class: 'm-msg-img', alt: '图片', onClick: () => openLightbox(url) }));
      else slot.textContent = '图片暂时无法显示';
    });
  }
}

function openLightbox(src) {
  const overlay = el('div', { class: 'm-lightbox', onClick: () => overlay.remove() }, [
    el('img', { src, class: 'm-lightbox-img', alt: '大图预览' }),
    el('div', { class: 'm-lightbox-tip', text: '点击任意处关闭' }),
  ]);
  document.body.append(overlay);
}

function drawComposer() {
  const wrap = document.getElementById('mComposerWrap');
  if (!wrap || !state.detail) return;
  const sess = state.detail.session;
  const supported = ['codex', 'doubao', 'ruyi'].includes(sess?.agent_type);
  const running = isTurnRunning() || state.sendingIds.has(sess.id);
  const existingInput = document.getElementById('mComposerInput');
  if (existingInput && state.draft !== existingInput.value) state.draft = existingInput.value;

  if (!supported) {
    wrap.replaceChildren(el('p', { class: 'm-composer-tip', text: '该智能体类型暂不支持直接对话（支持 Codex / 豆包 / 如意）。' }));
    return;
  }
  const draft = handoffDraftOf(sess.id);
  const handoffBar = el('div', { class: 'm-handoff-bar' }, [
    el('button', {
      type: 'button',
      class: 'm-handoff-entry' + (draft.targets.length ? ' is-active' : ''),
      text: '＠ 智能体交接' + (draft.targets.length ? `（${draft.targets.length}）` : ''),
      onClick: () => openHandoffSheet(sess.id),
    }),
    ...(draft.targets.length ? draft.targets.map(t => el('span', { class: 'm-handoff-chip' }, [
      document.createTextNode(t.label || t.ref || '目标'),
      el('span', { class: 'm-handoff-chip-x', text: '×', onClick: () => toggleHandoffTarget(sess.id, t) }),
    ])) : []),
  ]);
  const ta = el('textarea', {
    id: 'mComposerInput',
    class: 'm-composer-input',
    rows: 1,
    placeholder: running ? '正在执行，可在上方打断…' : (draft.targets.length ? '输入要交接给所选智能体的任务内容…' : `给这个 ${typeLabel(sess.agent_type)} 会话发消息…`),
    value: state.draft,
    disabled: running,
    oninput: e => {
      state.draftById[sess.id] = e.target.value;
      state.draft = e.target.value;
      e.target.style.height = 'auto';
      e.target.style.height = Math.min(120, e.target.scrollHeight) + 'px';
    },
    onkeydown: e => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !running) {
        e.preventDefault();
        if (draft.targets.length) dispatchHandoff();
        else sendMessage();
      }
    },
  });

  const controls = el('div', { class: 'm-composer-bar' }, [
    el('span', { class: 'm-muted-small', text: running ? '执行中，回复实时同步…' : 'Ctrl/⌘+Enter 发送' }),
    running
      ? el('button', {
        type: 'button', class: 'm-btn-interrupt', text: '打断',
        onClick: async () => {
          try { await transport.call('mwAgentSessionInterrupt', { id: sess.id }); toast('已发送打断指令'); }
          catch (err) { toast(err.message); }
          setTimeout(() => refreshDetailQuiet(), 500);
        },
      })
      : el('button', {
        type: 'button',
        class: 'm-btn-send' + (draft.targets.length ? ' is-handoff' : ''),
        text: state.handoffSending ? '派发中…' : (draft.targets.length ? '派发交接' : '发送'),
        onClick: () => { if (draft.targets.length) dispatchHandoff(); else sendMessage(); },
      }),
  ]);
  wrap.replaceChildren(handoffBar, ta, controls);
}

async function dispatchHandoff() {
  const input = document.getElementById('mComposerInput');
  const text = (input ? input.value : state.draft).trim();
  const sess = state.detail?.session;
  if (!sess || !state.detailId) return;
  const draft = handoffDraftOf(sess.id);
  if (!draft.targets.length) { toast('请先通过「＠ 智能体交接」选择目标'); return; }
  if (!text) { toast('请输入要交接的任务内容'); return; }
  if (state.handoffSending) return;
  state.handoffSending = true;
  drawComposer();
  const clientMsgId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2));
  try {
    await transport.call('mwAgentHandoffStart', {
      sourceSessionId: sess.id,
      body: text,
      targets: draft.targets.map(t => ({ kind: t.kind, ref: t.ref, sessionId: t.sessionId || undefined, label: t.label, agentType: t.agentType || undefined })),
      clientMsgId,
    });
    draft.targets = [];
    state.draft = '';
    state.draftById[sess.id] = '';
    if (input) input.value = '';
    toast('已派发交接，完成后回执会写回当前会话');
  } catch (err) {
    toast(err?.message || '交接失败');
  } finally {
    state.handoffSending = false;
    if (state.screen === 'detail' && state.detailId === sess.id && transport?.connected) {
      try { await fetchDetailIncremental({ scrollBottom: true }); drawDetailHead(); } catch {}
      refreshListQuiet();
    }
    if (state.screen === 'detail') drawComposer();
  }
}

async function sendMessage() {
  const input = document.getElementById('mComposerInput');
  const text = (input ? input.value : state.draft).trim();
  if (!text || !state.detailId) return;
  const sessionId = state.detailId;
  state.draftById[sessionId] = '';
  state.draft = '';
  if (input) input.value = '';
  state.sendingIds.add(sessionId);

  const clientMsgId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2));
  // 乐观插入一条本地用户消息，真实落库后立即以服务端为准
  const localMsg = { seq: -Date.now(), role: 'user', body: text, at: Date.now(), kind: 'chat', localOptimistic: true };
  state.detail = { ...state.detail, messages: [...(state.detail?.messages || []), localMsg] };
  drawDetailMessages(true, true);
  drawComposer();

  try {
    await transport.call('mwAgentSessionSend', { id: sessionId, body: text, clientMsgId });
  } catch (err) {
    toast(err.message || '发送失败');
  } finally {
    state.sendingIds.delete(sessionId);
    if (state.screen === 'detail' && state.detailId === sessionId && transport?.connected) {
      try {
        await fetchDetailIncremental({ scrollBottom: true });
        drawDetailHead();
      } catch {}
      refreshListQuiet();
    }
  }
}

// ---------------- 通知与我的 ----------------

// ---------- 项目进展（只读看板，数据源为桌面端 git 探针） ----------
const BOARD_STAGES = ['doing', 'review', 'done', 'stuck'];
const BOARD_STAGE_TITLES = { doing: '在做', review: '待合并', done: '已完成', stuck: '停滞' };
const BOARD_STAGE_HINTS = { doing: '手上还在改，没提交', review: '改完了，等合并进主干', done: '已并入 main/dev', stuck: '久未推进，可收尾' };
const BOARD_KIND_TITLES = { feat: '需求', fix: '缺陷' };
const BOARD_ROW_PREVIEW = 24;

function boardCleanSubject(text) {
  return String(text || '').replace(/^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\([^)]*\))?[:：]\s*/i, '').trim();
}

function boardHeadline(item) {
  const subjects = (item.subjects || []).map(boardCleanSubject).filter(Boolean);
  const preferred = (item.subjects || []).map(boardCleanSubject)
    .find((text, i) => text && /^(feat|fix)/i.test(String((item.subjects || [])[i] || '')));
  const text = preferred || subjects[0] || item.title || item.feature || item.repo || '未命名事项';
  return text.length > 64 ? `${text.slice(0, 64)}…` : text;
}

/** 有没有真正干过活：有改动、有自有提交，或读得到非占位的提交记录 */
function boardHasWork(item) {
  if (Number(item.dirty || 0) > 0 || Number(item.own || 0) > 0) return true;
  return (item.subjects || []).some(text => !/^(initial commit|orphan|root commit)$/i.test(String(text || '').trim()));
}

function boardRelative(ts) {
  let n = Number(ts);
  if (!n) return '';
  if (n < 1e12) n *= 1000; // 桌面端 lastCommit 可能是秒级时间戳
  const diff = Math.max(0, Date.now() - n);
  if (diff < 60_000) return '刚刚';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 45) return `${days} 天前`;
  return `${Math.round(days / 30)} 个月前`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  area.remove();
  return ok;
}

async function loadBoard(force = false) {
  if (!transport?.connected) { state.boardError = '桌面端未连接'; draw(); return; }
  state.boardLoading = true;
  state.boardError = '';
  draw();
  try {
    state.board = await transport.call('mwWorktreeBoard', force ? { force: true } : {});
  } catch (err) {
    state.boardError = err?.message || '读取失败';
  } finally {
    state.boardLoading = false;
    if ((state.tab === 'board' || state.screen === 'board') && state.screen !== 'detail') draw();
  }
}

function boardCard(item, opts = {}) {
  const kindText = BOARD_KIND_TITLES[item.kind];
  const reason = item.stage === 'review'
    ? (Number(item.ahead) > 0 ? '还没推到远端' : '等合并进主干')
    : item.stage === 'doing' ? '有改动没提交' : '';
  return el('button', {
    type: 'button',
    class: `m-board-card is-${item.stage}`,
    onClick: async () => {
      const ok = await copyText(item.path || '');
      toast(ok ? `已复制路径：${item.path}` : (item.path || '没有路径'));
    },
  }, [
    el('div', { class: 'm-board-card-top' }, [
      opts.hideStage ? null : el('span', { class: `m-board-stage is-${item.stage}`, text: BOARD_STAGE_TITLES[item.stage] || '事项' }),
      kindText ? el('span', { class: `m-board-kind is-${item.kind}`, text: kindText }) : null,
      opts.hideStage ? el('span', { class: 'm-board-repo', text: boardTreeLabel(item) }) : (item.repoShort ? el('span', { class: 'm-board-repo', text: item.repoShort }) : null),
    ]),
    el('b', { class: 'm-board-card-title', text: boardHeadline(item) }),
    el('div', { class: 'm-board-card-meta' }, [
      el('span', { class: 'm-board-time', text: boardRelative(item.lastCommit) }),
      Number(item.weekCommits) > 0 ? el('span', { class: 'm-board-chip', text: `本周 ${item.weekCommits} 次提交` }) : null,
      reason ? el('span', { class: 'm-board-reason', text: reason }) : null,
    ]),
  ]);
}

function boardTreeLabel(item) {
  const raw = String(item.feature || item.repoShort || '');
  return raw.length > 18 ? `${raw.slice(0, 18)}…` : raw;
}

function boardRowTrack(repo, stage, list) {
  const expandedKey = `board-row:${repo}:${stage}`;
  const isExpanded = state.boardExpanded.has(expandedKey);
  const visible = isExpanded ? list : list.slice(0, BOARD_ROW_PREVIEW);
  const track = el('div', { class: 'm-board-track' }, visible.map(item => boardCard(item, { hideStage: true })));
  if (list.length > visible.length) {
    track.append(el('button', {
      type: 'button',
      class: 'm-board-track-more',
      text: `＋ ${list.length - visible.length}`,
      onClick: () => { state.boardExpanded.add(expandedKey); draw(); },
    }));
  } else if (isExpanded) {
    track.append(el('button', {
      type: 'button',
      class: 'm-board-track-more',
      text: '收起',
      onClick: () => { state.boardExpanded.delete(expandedKey); draw(); },
    }));
  }
  return track;
}

function boardMatrixView(items) {
  const byRepo = new Map();
  for (const item of items) {
    const key = item.repo || '其它';
    if (!byRepo.has(key)) byRepo.set(key, []);
    byRepo.get(key).push(item);
  }
  const groups = [...byRepo.entries()].map(([repo, list]) => {
    list.sort((a, b) => (Number(b.weekCommits) - Number(a.weekCommits)) || (Number(b.lastCommit) - Number(a.lastCommit)));
    const week = list.reduce((sum, item) => sum + Number(item.weekCommits || 0), 0);
    const counts = {};
    BOARD_STAGES.forEach(stage => { counts[stage] = list.filter(it => it.stage === stage).length; });
    return { repo, list, week, counts, lastCommit: Math.max(...list.map(item => Number(item.lastCommit) || 0)) };
  }).sort((a, b) => (b.week - a.week) || (b.lastCommit - a.lastCommit));

  return groups.map(group => {
    const collapsed = state.boardCollapsed?.has(group.repo);
    const toggle = () => {
      if (!state.boardCollapsed) state.boardCollapsed = new Set();
      if (state.boardCollapsed.has(group.repo)) state.boardCollapsed.delete(group.repo);
      else state.boardCollapsed.add(group.repo);
      draw();
    };
    return el('section', { class: 'm-board-project' + (collapsed ? ' is-collapsed' : '') }, [
    el('div', { class: 'm-board-project-head', role: 'button', 'aria-expanded': collapsed ? 'false' : 'true', onClick: toggle }, [
      el('div', { class: 'm-board-project-name' }, [
        el('span', { class: 'm-board-caret', text: collapsed ? '▸' : '▾' }),
        el('b', { text: group.repo }),
        el('span', { class: 'm-board-group-summary', text: `本周 ${group.week} 次提交 · 共 ${group.list.length} 项` }),
      ]),
      el('div', { class: 'm-board-pbadges' }, BOARD_STAGES.map(stage => el('span', {
        class: `m-board-pbadge is-${stage}` + (group.counts[stage] ? '' : ' is-zero'),
        text: `${BOARD_STAGE_TITLES[stage]} ${group.counts[stage]}`,
      }))),
    ]),
    ...(collapsed ? [] : BOARD_STAGES.map(stage => {
      const list = group.list.filter(item => item.stage === stage);
      return el('div', { class: `m-board-row is-${stage}` + (list.length ? '' : ' is-empty') }, [
        el('div', { class: 'm-board-row-label' }, [
          el('i', { class: `m-board-dot is-${stage}` }),
          el('span', { text: BOARD_STAGE_TITLES[stage] }),
          el('em', { text: String(list.length) }),
        ]),
        list.length ? boardRowTrack(group.repo, stage, list) : el('span', { class: 'm-board-row-none', text: '暂无' }),
      ]);
    })),
  ]);
  });
}


function drawBoard() {
  const board = state.board;
  const stats = board?.stats || {};
  const items = board
    ? BOARD_STAGES.flatMap(stage => board.stages?.[stage] || []).filter(boardHasWork)
    : [];

  // 统计与进度视角列数保持一致：只算真正有事项的工作树，避免出现“停滞 60”但列里只有 2 项
  const counts = {};
  BOARD_STAGES.forEach(stage => { counts[stage] = items.filter(it => it.stage === stage).length; });

  const headParts = [];
  if (board) {
    headParts.push(el('div', { class: 'm-board-sub', text: `${items.length} 项在办 · 共 ${board.total} 个工作树 · 本周 ${stats.weekCommits || 0} 次提交` }));
    headParts.push(el('div', { class: 'm-board-statline' }, [
      el('span', { class: 'm-board-stat is-doing', text: `在做 ${counts.doing || 0}` }),
      el('span', { class: 'm-board-stat is-review', text: `待合并 ${counts.review || 0}` }),
      el('span', { class: 'm-board-stat is-done', text: `已完成 ${counts.done || 0}` }),
      el('span', { class: 'm-board-stat is-stuck', text: `停滞 ${counts.stuck || 0}` }),
    ]));
  }

  let content;
  if (state.boardError) {
    content = [el('div', { class: 'm-empty', text: `读取失败：${state.boardError}` })];
  } else if (!board) {
    content = [el('div', { class: 'm-loading', text: state.boardLoading ? '正在统计本机工作树…' : '点右上角刷新读取进展' })];
  } else if (!items.length) {
    content = [el('div', { class: 'm-empty', text: '还没有可展示的事项' })];
  } else {
    content = boardMatrixView(items);
  }

  const page = el('div', { class: 'm-page' }, [
    topbar({
      title: '项目进展',
      actions: [el('button', {
        type: 'button',
        class: 'm-btn-small',
        text: state.boardLoading ? '统计中…' : '刷新',
        disabled: state.boardLoading,
        onClick: () => loadBoard(true),
      })],
    }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [el('span', { class: 'm-banner-text' })]),
    el('div', { class: 'm-board-toolbar' }, headParts),
    el('main', { class: 'm-scroll-body m-board-body' }, content),
    tabbar(),
  ]);
  app.replaceChildren(page);
  drawBanner();
}

function drawNotices() {
  const data = state.notices?.rows ? state.notices : { rows: [], unread: 0 };
  const page = el('div', { class: 'm-page' }, [
    topbar({
      title: '通知与同步记录',
      actions: [data.unread > 0 ? el('button', { type: 'button', class: 'm-btn-small', text: '全部已读', onClick: async () => {
        try { await transport.call('mwNoticeRead', { all: true }); await refreshNoticesQuiet(); } catch (err) { toast(err.message); }
      } }) : null],
    }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [el('span', { class: 'm-banner-text' })]),
    el('main', { class: 'm-scroll-body' }, [
      el('div', { class: 'm-notice-list' }, data.rows.length ? data.rows.map(n => el('div', {
        class: 'm-notice-card' + (!n.read_at ? ' is-unread' : ''),
        onClick: async () => {
          if (!n.read_at) {
            try { await transport.call('mwNoticeRead', { ids: [n.id] }); await refreshNoticesQuiet(); } catch {}
          }
        },
      }, [
        el('div', { class: 'm-notice-top' }, [
          el('span', { class: 'm-notice-title', text: (n.read_at ? '' : '● ') + (n.title || '') }),
          el('time', { class: 'm-muted-small', text: fmtTime(n.created_at) }),
        ]),
        el('p', { class: 'm-notice-body', text: n.body || '' }),
      ])) : [el('div', { class: 'm-empty', text: '暂无通知' })]),
    ]),
    tabbar(),
  ]);
  app.replaceChildren(page);
  drawBanner();
}

function drawMe() {
  const channelText = state.channel === 'relay' ? '公网中继' : '局域网直连';
  const page = el('div', { class: 'm-page' }, [
    topbar({ title: '连接与设备' }),
    el('main', { class: 'm-scroll-body' }, [
      el('div', { class: 'm-me-card' }, [
        el('div', { class: 'm-me-row' }, [el('span', { class: 'm-muted', text: '连接状态' }), el('span', { text: state.conn === 'online' ? '已连接桌面端' : '未连接' })]),
        el('div', { class: 'm-me-row' }, [el('span', { class: 'm-muted', text: '当前通道' }), el('span', { text: channelText })]),
        el('div', { class: 'm-me-row' }, [el('span', { class: 'm-muted', text: '设备名称' }), el('span', { text: saved?.deviceName || '本机手机浏览器' })]),
        el('div', { class: 'm-me-row' }, [el('span', { class: 'm-muted', text: '连接地址' }), el('span', { class: 'm-ellipsis', text: currentWsUrl || '-' })]),
        el('p', { class: 'm-hint', text: '同一 Wi-Fi 下可使用桌面端二维码左侧的「局域网直连」地址，延迟更低；出门在外使用右侧「公网中继」二维码即可远程指挥电脑。' }),
        el('button', { type: 'button', class: 'm-btn-secondary m-btn-block', text: '重新连接', onClick: reconnectNow }),
        el('button', { type: 'button', class: 'm-btn-danger m-btn-block', text: '解除本机绑定', onClick: () => {
          transport?.disconnect();
          saved = null;
          persistSaved();
          state.list = null;
          state.detail = null;
          renderAuthScreen('已解除本机绑定，桌面端可同时在「已配对手机」中移除记录。');
        } }),
      ]),
    ]),
    tabbar(),
  ]);
  app.replaceChildren(page);
  drawBanner();
}

bootConnection();
