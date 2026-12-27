import { renderMessageHtml, isAutomationMessage } from '../components/automation-format.mjs';
import { extractImagePaths } from '../mw/components/session-image-paths.mjs';
import { MobileTransport, httpToWsBase, defaultRelayWsFromLocation, isNativeShell } from './transport.mjs';
import { agentLogoDataUrl, BRAND_LOGO } from './brand-assets.mjs';

const STORAGE_KEY = 'ah.mobile.session.v1';
const TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy', ruyi: '如意', dsh: '如意' };
const TYPE_CLASS = t => (['codex', 'doubao', 'workbuddy'].includes(t) ? t : (t === 'ruyi' || t === 'dsh' ? 'ruyi' : 'other'));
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
  sendingIds: new Set(),
  syncing: false,
  toast: '',
  pairingUrlError: '',
  draft: '',
  draftById: {},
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

async function refreshList() {
  const res = await transport.call('mwAgentSessions', {
    query: state.query,
    agentType: state.agentType,
    pinnedOnly: state.pinnedOnly,
    unreadOnly: state.unreadOnly,
  });
  for (const s of res.sessions || []) state.seenTypes.add(s.agent_type || 'codex');
  state.list = res;
  return res;
}

async function refreshListQuiet() {
  try {
    const before = JSON.stringify(state.list);
    await refreshList();
    if (JSON.stringify(state.list) !== before) draw();
  } catch {}
}

async function refreshDetailQuiet() {
  if (!state.detailId || state.loadingDetail || document.hidden) return;
  state.loadingDetail = true;
  try {
    const prevBody = state.detail?.messages?.map(m => m.body).join('') || '';
    const next = await transport.call('mwAgentSession', { id: state.detailId });
    state.detail = next;
    drawDetailMessages(prevBody !== next.messages.map(m => m.body).join(''));
    drawDetailHead();
  } catch {} finally {
    state.loadingDetail = false;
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
  state.draft = state.draftById[id] || '';
  lastMsgHash = '';
  draw();
  try {
    let data = await transport.call('mwAgentSession', { id });
    if (data?.session?.agent_type === 'doubao' && (data.messages || []).length === 0) {
      // 豆包本地无缓存时首次打开触发一次导出（与桌面端一致）
      try { data = await transport.call('mwAgentSessionOpen', { id }); } catch {}
    }
    state.detail = data;
    try { await transport.call('mwAgentSessionMarkRead', { id }); } catch {}
    draw();
    refreshListQuiet();
  } catch (err) {
    toast(err.message || '打开会话失败');
    state.screen = 'sessions';
    state.detailId = '';
    draw();
  }
}

// ---------------- 页面渲染 ----------------

function renderAuthScreen(errorMsg = '') {
  clearInterval(pollTimer);
  clearInterval(liveTimer);
  app.replaceChildren(
    el('div', { class: 'm-auth-page' }, [
      el('div', { class: 'm-auth-card' }, [
        el('div', { class: 'm-auth-logo', text: 'AH' }),
        el('h1', { text: '连接你的 AgentHub' }),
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
};
const PIN_ICON_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3.5h6l-1.2 6.5 3.7 2.5H6.5l3.7-2.5L9 3.5z"/></svg>';

function topbar({ title, back = false, actions = [] }) {
  const dotClass = state.conn === 'online' ? 'is-online' : (state.conn === 'connecting' || state.conn === 'reconnecting' ? 'is-busy' : 'is-offline');
  return el('header', { class: 'm-topbar' }, [
    back ? el('button', { class: 'm-back-btn', type: 'button', 'aria-label': '返回会话列表', text: '‹', onClick: backToList }) : null,
    el('div', { class: 'm-topbar-title-wrap' }, [
      !back ? el('img', { class: 'm-brand-logo', src: BRAND_LOGO, alt: '' }) : null,
      el('span', { class: 'm-status-dot ' + dotClass, title: state.conn === 'online' ? '已连接' : '未连接' }),
      el('h1', { class: 'm-topbar-title', text: title }),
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
    },
  }, [el('span', { class: 'm-tab-icon', html: TAB_ICONS[icon] || '' }), el('span', { text: label }), b]);

  return el('nav', { class: 'm-tabbar', 'aria-label': '移动端主导航' }, [
    item('sessions', 'sessions', '会话', badge(unread)),
    item('notices', 'notices', '通知', badge(noticeUnread)),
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
  if (state.tab === 'me' || state.screen === 'me') { drawMe(); return; }
  drawSessions();
}

function drawSessions() {
  const s = state.list || { sessions: [], unreadSummary: {}, enabled: false };
  const types = ['all', 'codex', 'doubao', 'workbuddy', 'ruyi', ...[...state.seenTypes].filter(t => !['codex', 'doubao', 'workbuddy', 'ruyi'].includes(t))];
  const syncActions = [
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

  const listWrap = el('div', { id: 'mSessionList', class: 'm-session-list' }, s.sessions.length ? s.sessions.map(sessionRow) : [
    el('div', { class: 'm-empty' }, [
      el('p', { text: s.enabled ? '没有匹配的会话' : 'Codex 会话同步尚未开启' }),
      !s.enabled ? el('button', { class: 'm-btn-primary', type: 'button', text: '开启同步', onClick: async () => {
        try { await transport.call('mwAgentSessionsToggle', { enabled: true }); await doSyncNow(); } catch (err) { toast(err.message); }
      } }) : null,
    ]),
  ]);

  const selectTypeTab = async nextType => {
    if (state.agentType === nextType) return;
    state.agentType = nextType;
    try { await refreshList(); draw(); } catch (err) { toast(err.message); }
  };

  const page = el('div', { class: 'm-page' }, [
    topbar({ title: '会话', actions: syncActions }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [
      el('span', { class: 'm-banner-text' }), el('button', { type: 'button', text: '重连', onClick: reconnectNow }),
    ]),
    el('div', { class: 'm-filter-head' }, [
      el('div', { class: 'm-type-tabs', role: 'tablist' }, types.map(t => el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.agentType === t),
        class: 'm-type-tab' + (state.agentType === t ? ' is-active' : ''),
        text: t === 'all' ? '全部' : typeLabel(t),
        onClick: () => selectTypeTab(t),
      }))),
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
      let sx = 0, sy = 0;
      return el('main', {
        class: 'm-scroll-body m-sessions-scroll',
        ontouchstart: e => { const t = e.touches[0]; if (t) { sx = t.clientX; sy = t.clientY; } },
        ontouchend: e => {
          const t = e.changedTouches[0];
          if (!t) return;
          const dx = t.clientX - sx, dy = t.clientY - sy;
          if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
          const cur = Math.max(0, types.indexOf(state.agentType));
          const next = Math.max(0, Math.min(types.length - 1, cur + (dx < 0 ? 1 : -1)));
          if (next !== cur) selectTypeTab(types[next]);
        },
      }, [listWrap]);
    })(),
    tabbar(),
  ]);
  app.replaceChildren(page);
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
          state.detail = await transport.call('mwAgentSession', { id: sess.id });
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
  const page = el('div', { class: 'm-page m-detail-page' }, [
    topbar({ title: sess?.title || '会话详情', back: true, actions }),
    el('div', { id: 'mBanner', class: 'm-banner', hidden: state.conn === 'online' }, [
      el('span', { class: 'm-banner-text' }), el('button', { type: 'button', text: '重连', onClick: reconnectNow }),
    ]),
    msgWrap,
    composerWrap,
  ]);
  app.replaceChildren(page);
  drawBanner();
  if (state.detail) {
    drawDetailMessages(true, true);
    drawComposer();
  } else if (sess === undefined) {
    drawDetailHead();
  }
}

function drawDetailHead() {
  const h1 = document.querySelector('.m-topbar-title');
  if (h1 && state.detail?.session) h1.textContent = state.detail.session.title || '会话详情';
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
  if (nearBottom || scrollBottom) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  else scroller.scrollTop = prevTop;
  drawComposer();
}

function messageNode(m) {
  const isUser = m.role === 'user';
  const kind = m.kind || 'chat';
  const rolePill = isUser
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
    el('time', { class: 'm-msg-time', text: fmtFullTime(m.at) }),
  ]);
  const body = el('div', { class: 'm-msg-body m-md' + (isAutomationMessage(m.body) ? ' is-automation' : ''), html: renderMessageHtml(m.body || '') });
  const node = el('article', { class: cls }, [head, body]);

  // meta.images 内联图片画廊
  const gallery = Array.isArray(m.meta?.images) ? m.meta.images.filter(x => /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(x?.src || '')) : [];
  if (gallery.length) {
    const g = el('div', { class: 'm-img-gallery' });
    for (const item of gallery.slice(0, 4)) {
      g.append(el('img', { src: item.src, alt: '会话图片', class: 'm-msg-img', onClick: () => openLightbox(item.src) }));
    }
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

async function loadRemoteImage(src, sessionId) {
  const key = `${sessionId}:${src}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const p = transport.call('mwAgentSessionImage', { src, sessionId })
    .then(r => { imageCache.set(key, r?.dataUrl || ''); return r?.dataUrl || ''; })
    .catch(() => { imageCache.set(key, ''); return ''; });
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
    wrap.replaceChildren(el('p', { class: 'm-composer-tip', text: '该智能体类型暂不支持直接对话（当前支持 Codex / 豆包 / 如意；WorkBuddy 可在桌面端通过 @ 交接）。' }));
    return;
  }
  const ta = el('textarea', {
    id: 'mComposerInput',
    class: 'm-composer-input',
    rows: 1,
    placeholder: running ? '正在执行，可在上方打断…' : `给这个 ${typeLabel(sess.agent_type)} 会话发消息…`,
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
        sendMessage();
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
      : el('button', { type: 'button', class: 'm-btn-send', text: '发送', onClick: sendMessage }),
  ]);
  wrap.replaceChildren(ta, controls);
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
        state.detail = await transport.call('mwAgentSession', { id: sessionId });
        drawDetailMessages(true, true);
        drawDetailHead();
      } catch {}
      refreshListQuiet();
    }
  }
}

// ---------------- 通知与我的 ----------------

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
