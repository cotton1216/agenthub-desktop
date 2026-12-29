import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';

const TYPE_LABEL = { codex: 'Codex', doubao: '豆包', ruyi: '如意', workbuddy: 'WorkBuddy', all: '全部' };
const TARGETS = [
  { key: 'codex', label: 'Codex', desc: '新建 Codex 线程并携带上下文续接' },
  { key: 'ruyi', label: '如意', desc: '新建如意会话并注入交接上下文' },
  { key: 'doubao', label: '豆包', desc: '新建豆包会话并注入交接上下文' },
];

function fmtDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtFull(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false });
}

function iconSpan(svgPath, cls = '') {
  const span = make('span', '', `csm-icon ${cls}`.trim());
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgPath}</svg>`;
  return span;
}

export function openCloudSyncModal({ initialKey = '', onOpenLocalSession = null } = {}) {
  if (document.querySelector('.csm-overlay')) return document.querySelector('.csm-overlay');

  const overlay = make('div', '', 'csm-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '云端同步与跨机恢复');

  const modal = make('div', '', 'csm-modal');
  const state = {
    tab: 'library', // library | resume | settings
    cfg: null,
    sessions: [],
    total: 0,
    offset: 0,
    limit: 40,
    query: '',
    agentType: 'all',
    source: 'cloud',
    selectedKey: initialKey || '',
    detail: null,
    loadingList: false,
    loadingDetail: false,
    resumeForm: {
      targetAdapter: '',
      workdir: '',
      cwdMapText: '',
      recentRounds: 8,
      initialPrompt: '',
      mode: 'auto', // auto：同平台优先 raw 回放，失败回退 canonical 恢复包；raw：强制原始回放；canonical：仅上下文包
    },
    resumePreview: null,
    resumeResult: null,
    busyAction: '',
    banner: null, // { kind: 'ok'|'warn'|'err', text }
    showToken: false,
    settingsDraft: null,
  };

  let autoRefreshTimer = null;
  const closeModal = () => {
    if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = e => {
    if (e.key === 'Escape' && !state.busyAction) closeModal();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay && !state.busyAction) closeModal(); });
  overlay.append(modal);
  document.body.append(overlay);
  // 弹窗停留期间定时刷新自动同步状态（设置编辑页除外，避免输入打断），直观体现「自动在跑」
  autoRefreshTimer = setInterval(() => {
    if (!document.body.contains(overlay)) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; return; }
    if (state.tab !== 'settings' && !state.busyAction) loadConfig().then(() => { if (state.tab !== 'settings' && !state.busyAction) draw(); }).catch(() => {});
  }, 15000);
  autoRefreshTimer.unref?.();

  function parseCwdMap(text) {
    return String(text || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(line => {
      const idx = line.indexOf('=>');
      if (idx < 0) return null;
      const from = line.slice(0, idx).trim();
      const to = line.slice(idx + 2).trim();
      return from && to ? { from, to } : null;
    }).filter(Boolean);
  }

  async function loadConfig() {
    state.cfg = await call('cloudSyncGetConfig', {});
    if (!state.settingsDraft) {
      state.settingsDraft = {
        serverUrl: state.cfg.serverUrl, token: '', deviceName: state.cfg.deviceName,
        enabled: state.cfg.enabled, autoPush: state.cfg.autoPush, autoPull: state.cfg.autoPull,
        redactSecrets: state.cfg.redactSecrets, rawSyncEnabled: state.cfg.rawSyncEnabled === true,
        intervalSec: state.cfg.intervalSec,
      };
    }
  }

  async function loadSessions({ resetPage = false } = {}) {
    if (resetPage) state.offset = 0;
    state.loadingList = true;
    draw();
    try {
      const res = await call('cloudSyncSearchSessions', {
        query: state.query, agentType: state.agentType, source: state.source,
        limit: state.limit, offset: state.offset,
      });
      state.sessions = res.sessions || [];
      state.total = Number(res.total) || 0;
      if (res.source !== state.source) state.effectiveSource = res.source; else state.effectiveSource = '';
      state.sourceWarning = res.warning || '';
      if (!state.selectedKey && state.sessions.length) state.selectedKey = state.sessions[0].key;
    } catch (err) {
      state.banner = { kind: 'warn', text: err.message || String(err) };
      state.sessions = [];
      state.total = 0;
    } finally {
      state.loadingList = false;
      draw();
    }
  }

  async function loadDetail(key, { refresh = true } = {}) {
    if (!key) { state.detail = null; return; }
    state.loadingDetail = true;
    draw();
    try {
      state.detail = await call('cloudSyncGetMessages', { key, refresh });
    } catch (err) {
      state.banner = { kind: 'err', text: `读取会话失败：${err.message}` };
      state.detail = null;
    } finally {
      state.loadingDetail = false;
      draw();
    }
  }

  async function doSync(direction) {
    state.busyAction = direction;
    state.banner = { kind: 'ok', text: '正在与云端同步会话数据…' };
    draw();
    try {
      const r = await call('cloudSyncNow', { direction });
      await loadConfig();
      const rawText = r.rawPush ? `；raw 上传 ${r.rawPush.pushedSources ?? 0} 源 / ${r.rawPush.pushedEvents ?? 0} 事件` : '';
      state.banner = r.ok
        ? { kind: 'ok', text: `同步完成：推送变更 ${r.push?.changedOnServer ?? 0} 个会话（本机候选 ${r.push?.pushedSessionsCount ?? 0} 个）；拉取更新 ${r.pull?.pulledSessions ?? 0} 个会话${rawText}` }
        : { kind: 'err', text: `同步未完成：${r.error || '请检查配置'}` };
      await loadSessions({ resetPage: direction === 'push' ? false : true });
      if (state.selectedKey) await loadDetail(state.selectedKey, { refresh: true });
    } catch (err) {
      state.banner = { kind: 'err', text: err.message || String(err) };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  async function openWebConsole() {
    state.busyAction = 'web';
    draw();
    try {
      const r = await call('cloudSyncOpenWebConsole');
      state.banner = {
        kind: 'ok',
        text: r?.tokenCopied
          ? '已在默认浏览器打开网页控制台，并将登录令牌复制到剪贴板：在网页「账号访问令牌」处粘贴登录即可（云端服务地址留空）。'
          : `已打开网页控制台：${r?.url || ''}（请粘贴你的账号访问令牌登录）`,
      };
    } catch (err) {
      state.banner = { kind: 'err', text: err.message || '打开网页控制台失败' };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  async function saveSettings() {
    state.busyAction = 'settings';
    state.banner = null;
    draw();
    try {
      const draft = { ...state.settingsDraft };
      if (!draft.token) delete draft.token; // 留空表示不修改已保存令牌
      state.cfg = await call('cloudSyncSaveConfig', draft);
      state.settingsDraft.token = '';
      state.settingsDraft = { ...state.settingsDraft, token: '' };
      state.banner = { kind: 'ok', text: `配置已保存并通过令牌校验（账号：${state.cfg.accountId || '已识别'}），配置文件权限 0600` };
      state.tab = 'library';
      await loadSessions({ resetPage: true });
    } catch (err) {
      state.banner = { kind: 'err', text: `保存失败：${err.message}` };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  function selectSession(s) {
    state.selectedKey = s.key;
    if (s.agentType && !state.resumeForm.targetAdapter) state.resumeForm.targetAdapter = s.agentType === 'workbuddy' ? 'codex' : s.agentType;
    if (!state.resumeForm.workdir && s.cwd) state.resumeForm.workdir = s.cwd;
    state.resumePreview = null;
    state.resumeResult = null;
    loadDetail(s.key);
  }

  async function refreshResumePreview() {
    const cur = state.detail?.session || state.sessions.find(s => s.key === state.selectedKey);
    if (!cur) {
      state.banner = { kind: 'warn', text: '请先在「云端会话库」里选中一个要恢复的会话' };
      draw();
      return;
    }
    state.busyAction = 'preview';
    state.banner = null;
    draw();
    try {
      const adapter = state.resumeForm.targetAdapter || (cur.agentType === 'workbuddy' ? 'codex' : cur.agentType);
      state.resumePreview = await call('cloudSyncPreviewResume', {
        key: cur.key, targetAdapter: adapter, workdir: state.resumeForm.workdir || cur.cwd || '',
        cwdMap: parseCwdMap(state.resumeForm.cwdMapText), recentRounds: Number(state.resumeForm.recentRounds) || 8,
      });
    } catch (err) {
      state.banner = { kind: 'err', text: `生成预览失败：${err.message}` };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  async function runResume() {
    const cur = state.detail?.session || state.sessions.find(s => s.key === state.selectedKey);
    if (!cur) return;
    state.busyAction = 'resume';
    state.banner = { kind: 'ok', text: '正在目标适配器新建独立会话并发送上下文恢复包，请稍候（首次推理可能需要十几秒）…' };
    state.resumeResult = null;
    draw();
    try {
      const adapter = state.resumeForm.targetAdapter || (cur.agentType === 'workbuddy' ? 'codex' : cur.agentType);
      const r = await call('cloudSyncExecuteResume', {
        key: cur.key, targetAdapter: adapter, workdir: state.resumeForm.workdir || cur.cwd || '',
        cwdMap: parseCwdMap(state.resumeForm.cwdMapText), recentRounds: Number(state.resumeForm.recentRounds) || 8,
        initialPrompt: state.resumeForm.initialPrompt || '', mode: state.resumeForm.mode || 'auto',
      });
      state.resumeResult = r;
      if (r.ok && r.sent && r.mode === 'raw') {
        state.banner = { kind: 'ok', text: `原始事件流回放成功（raw）：已在本机重建 Codex rollout 并经官方通道续接会话 ${r.sessionId}，完整历史可继续使用。${r.warnings?.length ? ' 注意：' + r.warnings.join('；') : ''}` };
      } else if (r.ok && r.sent) {
        state.banner = { kind: 'ok', text: `恢复成功！已在本机新建 ${TYPE_LABEL[adapter]} 独立会话并发送上下文与首条指令（新会话 ID 与源机完全独立）。` };
      } else {
        state.banner = { kind: 'warn', text: `恢复会话已在本机创建（${r.sessionId}），但首次上下文发送未成功：${r.error}。系统已保留恢复包，您打开该会话后再发任意消息会自动携带完整上下文重试。` };
      }
    } catch (err) {
      state.banner = { kind: 'err', text: `恢复失败：${err.message}` };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  function drawHeader() {
    const head = make('div', '', 'csm-head');
    const brand = make('div', '', 'csm-brand');
    brand.append(iconSpan('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'));
    const titles = make('div');
    titles.append(make('h2', '云端同步与跨机恢复'), make('p', '历史消息库上云：任何终端登录同一账号即可查看与检索；跨机恢复会在本机新建独立会话并注入上下文。'));
    brand.append(titles);
    const closeBtn = btn('✕', () => closeModal());
    closeBtn.className = 'csm-close';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.disabled = Boolean(state.busyAction);
    head.append(brand, closeBtn);
    return head;
  }

  function drawStatusBar() {
    const bar = make('div', '', 'csm-statusbar');
    const cfg = state.cfg;
    const left = make('div', '', 'csm-status-left');
    const autoOn = Boolean(cfg?.configured && cfg.enabled !== false && (cfg.autoPush !== false || cfg.autoPull !== false));
    const dot = make('span', '', `csm-dot ${autoOn ? 'is-ok' : 'is-idle'}`);
    const lastAt = Math.max(Number(cfg?.lastPushAt || 0), Number(cfg?.lastPullAt || 0));
    const statusText = !cfg?.configured
      ? '尚未配置云端令牌 · 配置后即可自动同步与跨机恢复'
      : autoOn
        ? `自动同步中（每 ${cfg.intervalSec || 60} 秒双向增量同步） · 账号 ${cfg.accountId || '已认证'} · 最近同步 ${lastAt ? fmtDateTime(lastAt) : '排队中'}`
        : `后台自动同步已暂停 · 账号 ${cfg.accountId || '已认证'}`;
    const statusEl = make('span', statusText);
    statusEl.title = cfg?.configured
      ? `设备：${cfg.deviceName || ''}（${cfg.deviceId || ''}）\n自动推送：${cfg.autoPush !== false ? '开' : '关'} · 自动拉取：${cfg.autoPull !== false ? '开' : '关'}\n最近推送：${fmtFull(cfg.lastPushAt)}\n最近拉取：${fmtFull(cfg.lastPullAt)}${cfg.lastError ? '\n上次错误：' + cfg.lastError : ''}`
      : '';
    left.append(dot, statusEl);
    if (cfg?.localMirror) left.append(make('span', `本地镜像 ${cfg.localMirror.sessions} 个会话`, 'csm-muted-pill'));
    bar.append(left);

    const right = make('div', '', 'csm-status-actions');
    right.append(btn('同步设置', () => { state.tab = state.tab === 'settings' ? 'library' : 'settings'; draw(); }));
    right.lastElementChild.className = state.tab === 'settings' ? 'csm-btn csm-btn-soft is-active' : 'csm-btn csm-btn-soft';
    if (cfg?.configured) {
      const nowBtn = btn(state.busyAction === 'both' ? '同步中…' : '立即同步', () => doSync('both'));
      nowBtn.className = 'csm-btn csm-btn-soft csm-sync-now-btn';
      nowBtn.title = '手动立即触发一次双向同步（日常无需点击，后台已自动每 60 秒同步）';
      nowBtn.disabled = Boolean(state.busyAction);
      right.append(nowBtn);
    }
    const webBtn = btn('网页查看 ↗', openWebConsole);
    webBtn.className = 'csm-btn csm-btn-primary csm-web-btn';
    webBtn.title = '在默认浏览器打开云端 Web 控制台并自动复制本机登录令牌，粘贴即可登录';
    webBtn.disabled = Boolean(state.busyAction);
    right.append(webBtn);
    bar.append(right);
    return bar;
  }

  function drawTabs() {
    const nav = make('div', '', 'csm-tabs');
    nav.setAttribute('role', 'tablist');
    const items = [['library', '云端会话库'], ['resume', '跨机恢复向导']];
    for (const [key, label] of items) {
      const b = btn(label, () => { state.tab = key; draw(); if (key === 'resume' && !state.resumePreview) refreshResumePreview(); });
      b.className = `csm-tab${state.tab === key ? ' is-active' : ''}`;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(state.tab === key));
      nav.append(b);
    }
    return nav;
  }

  function drawBanner() {
    if (!state.banner) return null;
    const el = make('div', '', `csm-banner is-${state.banner.kind}`);
    el.setAttribute('role', 'status');
    el.textContent = state.banner.text;
    return el;
  }

  function drawSettingsPanel() {
    const wrap = make('div', '', 'csm-settings');
    const card = make('div', '', 'csm-card');
    card.append(make('h3', '云端连接与同步策略'));
    card.append(make('p', '令牌保存在本机 <COMPERE_HOME>/cloud-sync.json（权限 0600），绝不上传或写入日志。没有令牌时可在云服务器本机运行 node scripts/cloud-token.mjs issue --account <账号ID> --dir /var/lib/agenthub-cloud 签发。', 'csm-help'));

    const formGrid = make('div', '', 'csm-form-grid');
    const d = state.settingsDraft || (state.settingsDraft = {
      serverUrl: state.cfg?.serverUrl || '', token: '', deviceName: state.cfg?.deviceName || '',
      enabled: true, autoPush: true, autoPull: true, redactSecrets: true, rawSyncEnabled: false, intervalSec: 60,
    });

    const addField = (label, control, hint = '', span2 = false) => {
      const box = make('label', '', `csm-field${span2 ? ' span2' : ''}`);
      box.append(make('span', label, 'csm-field-label'), control);
      if (hint) box.append(make('small', hint, 'csm-hint'));
      formGrid.append(box);
    };

    const urlInput = make('input');
    urlInput.value = d.serverUrl || '';
    urlInput.placeholder = 'https://ah-relay.kfxh.work';
    urlInput.oninput = e => { d.serverUrl = e.target.value; };
    addField('云端服务器地址', urlInput, '', true);

    const tokenRow = make('div', '', 'csm-inline');
    const tokenInput = make('input');
    tokenInput.type = state.showToken ? 'text' : 'password';
    tokenInput.placeholder = state.cfg?.configured ? `已保存（${state.cfg.tokenHint}），留空则保持不变` : 'ahcs_ 开头的访问令牌';
    tokenInput.value = d.token || '';
    tokenInput.oninput = e => { d.token = e.target.value; };
    const eyeBtn = btn(state.showToken ? '隐藏' : '显示', () => { state.showToken = !state.showToken; draw(); });
    eyeBtn.className = 'csm-btn csm-btn-ghost';
    tokenRow.append(tokenInput, eyeBtn);
    addField('账号访问令牌（Bearer Token）', tokenRow, '不同电脑填同一个令牌即属于同一账号；不同令牌彼此完全隔离。', true);

    const nameInput = make('input');
    nameInput.value = d.deviceName || '';
    nameInput.oninput = e => { d.deviceName = e.target.value; };
    addField('本机显示名称（云端列表里展示）', nameInput, '例如「小徐的Mac」或「公司Windows台式机」');

    const secInput = make('input');
    secInput.type = 'number';
    secInput.min = '15'; secInput.max = '600';
    secInput.value = d.intervalSec || 60;
    secInput.oninput = e => { d.intervalSec = Number(e.target.value) || 60; };
    addField('自动同步间隔（秒，最小 15）', secInput);

    card.append(formGrid);

    const toggles = make('div', '', 'csm-toggles');
    const toggleDefs = [
      ['enabled', '启用后台自动同步'], ['autoPush', '自动推送本机会话到云端'],
      ['autoPull', '自动拉取其他设备变更'], ['redactSecrets', '同步前脱敏密钥/令牌（强烈建议开启）'],
      ['rawSyncEnabled', '上传原始事件流 raw（用于同平台精确回放恢复；体积较大，默认关闭，上传前仍会脱敏）'],
    ];
    for (const [k, label] of toggleDefs) {
      const lb = make('label', '', 'csm-check');
      const cb = make('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(d[k]);
      cb.onchange = e => { d[k] = e.target.checked; };
      lb.append(cb, document.createTextNode(label));
      toggles.append(lb);
    }
    card.append(toggles);

    // M3b 原始层手动管理：立即上传一次（不受自动开关影响），展示本轮统计
    const rawBox = make('div', '', 'csm-raw-box');
    rawBox.append(make('strong', '原始层 raw 手动同步（高级）'));
    rawBox.append(make('p', 'raw 保存各智能体的原始事件流/导出全文，仅用于同平台精确回放与跨平台恢复包编译；不进入网页消息库，也不会下发到手机。云端按账号隔离并设独立容量配额。', 'csm-help'));
    const rawActions = make('div', '', 'csm-actions-right');
    const rawPushBtn = btn(state.busyAction === 'rawPush' ? '正在上传原始层…' : '立即上传 raw（本轮最多 20 个源 / 32MB）', async () => {
      state.busyAction = 'rawPush';
      state.banner = { kind: 'ok', text: '正在分批上传本机 raw 原始事件…' };
      draw();
      try {
        const r = await call('cloudSyncRawPush', {});
        state.banner = r.quotaExceeded
          ? { kind: 'warn', text: `raw 云端配额已满，已暂停：上传 ${r.pushedSources} 个源 / ${r.pushedEvents} 条事件；可在服务端清理后重试。` }
          : { kind: 'ok', text: `raw 上传完成：新传 ${r.pushedSources} 个源、${r.pushedEvents} 条事件（约 ${(r.pushedBytes / 1024 / 1024).toFixed(1)}MB），跳过未变 ${r.skippedClean} 个，待续传 ${r.queuedNextRun} 个。` };
      } catch (err) {
        state.banner = { kind: 'err', text: `raw 上传失败：${err.message}` };
      } finally {
        state.busyAction = '';
        draw();
      }
    });
    rawPushBtn.className = 'csm-btn csm-btn-ghost';
    rawPushBtn.disabled = Boolean(state.busyAction) || !state.cfg?.configured;
    rawActions.append(rawPushBtn);
    rawBox.append(rawActions);
    card.append(rawBox);

    const actions = make('div', '', 'csm-actions-right');
    if (state.cfg?.configured) {
      const pushOnly = btn('仅推送一次', () => doSync('push'));
      pushOnly.className = 'csm-btn csm-btn-ghost';
      pushOnly.disabled = Boolean(state.busyAction);
      const pullOnly = btn('仅拉取一次', () => doSync('pull'));
      pullOnly.className = 'csm-btn csm-btn-ghost';
      pullOnly.disabled = Boolean(state.busyAction);
      actions.append(pushOnly, pullOnly);
    }
    if (state.cfg?.configured && state.cfg.token) {
      // 不在界面暴露明文令牌字符串，提供“复制令牌”仅限显式点击
      const copyBtn = btn('复制本机已存令牌', async () => {
        try {
          const full = await call('cloudSyncGetConfig', { revealToken: true });
          if (full.token) await navigator.clipboard.writeText(full.token);
          state.banner = { kind: 'ok', text: '令牌已复制到剪贴板，请粘贴到新终端的令牌输入框（不要发给他人）' };
          draw();
        } catch (err) {
          state.banner = { kind: 'err', text: err.message };
          draw();
        }
      });
      copyBtn.className = 'csm-btn csm-btn-ghost';
      actions.append(copyBtn);
    }
    const saveBtn = btn(state.busyAction === 'settings' ? '正在验证并保存…' : '保存并验证连接', saveSettings);
    saveBtn.className = 'csm-btn csm-btn-primary';
    saveBtn.disabled = Boolean(state.busyAction);
    actions.append(saveBtn);
    card.append(actions);

    if (state.cfg?.lastPushAt || state.cfg?.lastPullAt) {
      card.append(make('p', `最近推送：${fmtFull(state.cfg.lastPushAt)} ｜ 最近拉取：${fmtFull(state.cfg.lastPullAt)}${state.cfg.lastError ? ' ｜ 上次错误：' + state.cfg.lastError : ''}`, 'csm-help'));
    }
    wrap.append(card);

    const loginCard = make('div', '', 'csm-card csm-login-card');
    loginCard.append(make('h3', '账号密码登录与多用户隔离'));
    loginCard.append(make('p', '使用管理员分配的「用户名 + 密码」登录（密码只用于服务端 scrypt 校验，本机仅保存返回的令牌）。网页控制台可用「账号管理」为不同成员创建独立账号；不同账号的会话、产物与发送任务严格隔离。', 'csm-help'));
    state.loginDraft = state.loginDraft || { username: '', password: '' };
    const lg = make('div', '', 'csm-form-grid');
    const uIn = make('input');
    uIn.placeholder = '用户名，例如 xubinbin';
    uIn.value = state.loginDraft.username;
    uIn.oninput = e => { state.loginDraft.username = e.target.value; };
    const pIn = make('input');
    pIn.type = 'password';
    pIn.placeholder = '至少 8 位密码';
    pIn.value = state.loginDraft.password;
    pIn.oninput = e => { state.loginDraft.password = e.target.value; };
    const ul = make('label', '', 'csm-field');
    ul.append(make('span', '登录用户名', 'csm-field-label'), uIn);
    const pl = make('label', '', 'csm-field');
    pl.append(make('span', '登录密码', 'csm-field-label'), pIn);
    lg.append(ul, pl);
    loginCard.append(lg);
    const lActions = make('div', '', 'csm-actions-right');
    const lBtn = btn(state.busyAction === 'loginPwd' ? '正在登录…' : '用账号密码登录并启用同步', async () => {
      if (!state.loginDraft.username.trim() || !state.loginDraft.password) {
        state.banner = { kind: 'warn', text: '请填写登录用户名和密码' };
        draw();
        return;
      }
      state.busyAction = 'loginPwd';
      state.banner = null;
      draw();
      try {
        const pwd = state.loginDraft.password;
        state.loginDraft.password = '';
        state.cfg = await call('cloudSyncLoginPassword', { username: state.loginDraft.username.trim(), password: pwd, serverUrl: state.cfg?.serverUrl });
        state.settingsDraft = null;
        state.banner = { kind: 'ok', text: `已登录数据账号 ${state.cfg.accountId || '当前账号'}，令牌已保存在本机（0600），网页发来的消息将由本机自动接收执行` };
        state.tab = 'library';
        await loadSessions({ resetPage: true });
      } catch (err) {
        state.banner = { kind: 'err', text: `登录失败：${err.message || err}` };
      } finally {
        state.busyAction = '';
        draw();
      }
    });
    lBtn.className = 'csm-btn csm-btn-primary';
    lBtn.disabled = Boolean(state.busyAction);
    lActions.append(lBtn);
    loginCard.append(lActions);
    wrap.append(loginCard);
    return wrap;
  }

  function drawLibrary() {
    const wrap = make('div', '', 'csm-library');

    // 左侧列表
    const left = make('div', '', 'csm-left');
    const searchRow = make('div', '', 'csm-search-row');
    const searchInput = make('input');
    searchInput.placeholder = '搜索会话标题、目录或消息正文…';
    searchInput.value = state.query;
    let searchTimer = null;
    searchInput.oninput = e => {
      state.query = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadSessions({ resetPage: true }), 280);
    };
    searchRow.append(searchInput);
    left.append(searchRow);

    const chips = make('div', '', 'csm-chips');
    for (const k of ['all', 'codex', 'doubao', 'ruyi', 'workbuddy']) {
      const c = btn(TYPE_LABEL[k], () => { state.agentType = k; loadSessions({ resetPage: true }); });
      c.className = `csm-chip${state.agentType === k ? ' is-active' : ''}`;
      chips.append(c);
    }
    left.append(chips);

    const metaRow = make('div', '', 'csm-list-meta');
    metaRow.append(make('span', `${state.loadingList ? '加载中…' : `共 ${state.total} 个`}${state.effectiveSource === 'local-cache' ? '（本地缓存）' : ''}`, 'csm-muted'));
    const srcBtn = btn(state.source === 'cloud' ? '云端实时 ▾' : '本地缓存 ▾', () => {
      state.source = state.source === 'cloud' ? 'local' : 'cloud';
      loadSessions({ resetPage: true });
    });
    srcBtn.className = 'csm-link-btn';
    srcBtn.title = '点击切换「云端实时查询」或「本地缓存（离线可看）」';
    metaRow.append(srcBtn);
    left.append(metaRow);

    if (state.sourceWarning) left.append(make('p', state.sourceWarning, 'csm-inline-warn'));

    const list = make('div', '', 'csm-session-list');
    if (!state.loadingList && !state.sessions.length) {
      const empty = make('div', '', 'csm-empty');
      empty.append(make('div', state.cfg?.configured ? '云端暂无匹配会话' : '尚未连接云端'), make('p', state.cfg?.configured ? '云端自动同步已开启，每 60 秒自动推送本机新会话，无需手动上传；也可调整搜索条件。' : '点击顶部「同步设置」填入云端服务器地址与令牌，或稍候片刻后重试。', 'csm-muted'));
      list.append(empty);
    }
    for (const s of state.sessions) {
      const item = make('button');
      item.type = 'button';
      item.className = `csm-session-item${s.key === state.selectedKey ? ' is-active' : ''}`;
      const top = make('div', '', 'csm-item-top');
      top.append(make('span', s.title || '未命名会话', 'csm-item-title'));
      top.append(make('span', fmtDateTime(s.updatedAt), 'csm-item-time'));
      const mid = make('div', '', 'csm-item-meta');
      mid.append(make('span', TYPE_LABEL[s.agentType] || s.agentType, `csm-pill is-${s.agentType}`));
      mid.append(make('span', s.deviceName || s.deviceId || '未知设备', 'csm-device-tag'));
      mid.append(make('span', `${s.messageCount} 条`, 'csm-muted'));
      const prev = make('div', s.preview || '（暂无摘要）', 'csm-item-preview');
      item.append(top, mid, prev);
      item.onclick = () => selectSession(s);
      list.append(item);
    }
    left.append(list);

    const pager = make('div', '', 'csm-pager');
    const prevB = btn('上一页', () => { state.offset = Math.max(0, state.offset - state.limit); loadSessions(); });
    prevB.className = 'csm-btn csm-btn-ghost';
    prevB.disabled = state.offset <= 0 || state.loadingList;
    const nextB = btn('下一页', () => { state.offset += state.limit; loadSessions(); });
    nextB.className = 'csm-btn csm-btn-ghost';
    nextB.disabled = state.offset + state.limit >= state.total || state.loadingList;
    pager.append(prevB, make('span', `${state.total ? state.offset + 1 : 0}-${Math.min(state.total, state.offset + state.sessions.length)}`, 'csm-muted'), nextB);
    left.append(pager);

    // 右侧详情
    const right = make('div', '', 'csm-right');
    const curSession = state.detail?.session || state.sessions.find(s => s.key === state.selectedKey);
    if (curSession) {
      const rHead = make('div', '', 'csm-detail-head');
      const info = make('div', '', 'csm-detail-info');
      info.append(make('h3', curSession.title || '未命名会话'));
      const meta = make('div', '', 'csm-detail-sub');
      meta.textContent = `${TYPE_LABEL[curSession.agentType] || curSession.agentType} · 来自「${curSession.deviceName}」 · ${fmtFull(curSession.updatedAt)} · ${curSession.messageCount} 条消息`;
      if (curSession.cwd) meta.append(make('div', `目录：${curSession.cwd}`, 'csm-cwd-line'));
      info.append(meta);
      rHead.append(info);
      const ops = make('div', '', 'csm-detail-ops');
      const copyMd = btn('复制 Markdown', async () => {
        const lines = (state.detail?.messages || []).map(m => `**${m.role === 'user' ? '用户' : '助手'}**（${fmtDateTime(m.at)}）：\n\n${m.body}`).join('\n\n---\n\n');
        const md = `# ${curSession.title}\n\n> 来源：${curSession.deviceName} · 同步自 Compere 云端\n\n${lines}`;
        try { await navigator.clipboard.writeText(md); state.banner = { kind: 'ok', text: '已复制该会话的 Markdown 副本到剪贴板' }; } catch { state.banner = { kind: 'warn', text: '剪贴板不可用，可全选下方文本复制' }; }
        draw();
      });
      copyMd.className = 'csm-btn csm-btn-soft';
      const resumeBtn = btn('在此设备恢复…', () => {
        state.tab = 'resume';
        if (!state.resumeForm.workdir && curSession.cwd) state.resumeForm.workdir = curSession.cwd;
        state.resumeForm.targetAdapter = curSession.agentType === 'workbuddy' ? 'codex' : (curSession.agentType || 'codex');
        state.resumeForm.cwdMapText = curSession.cwd ? `${curSession.cwd} => ` : '';
        state.resumePreview = null;
        refreshResumePreview();
      });
      resumeBtn.className = 'csm-btn csm-btn-primary';
      ops.append(copyMd, resumeBtn);
      rHead.append(ops);
      right.append(rHead);

      if (state.detail?.offline && state.detail?.warning) right.append(make('div', state.detail.warning, 'csm-banner is-warn'));

      const msgBox = make('div', '', 'csm-messages');
      if (state.loadingDetail && !state.detail) msgBox.append(make('p', '正在从云端读取会话消息…', 'csm-muted csm-center'));
      else if (state.detail?.messages?.length) {
        for (const m of state.detail.messages) {
          const bubbleRow = make('div', '', `csm-bubble-row is-${m.role}`);
          const bubble = make('div', '', 'csm-bubble');
          const bHead = make('div', '', 'csm-bubble-head');
          bHead.append(make('strong', m.role === 'user' ? '用户' : (TYPE_LABEL[curSession.agentType] || '智能体')), make('span', m.meta?.timeApprox ? `${fmtDateTime(m.at)}（时间近似）` : fmtFull(m.at), 'csm-muted'));
          bubble.append(bHead);
          bubble.append(make('div', m.body, 'csm-bubble-text'));
          if (Array.isArray(m.meta?.images)) {
            for (const img of m.meta.images) {
              if (/^https:\/\//i.test(img?.src || '')) {
                const im = make('img', '', 'csm-bubble-img');
                im.src = img.src;
                im.loading = 'lazy';
                bubble.append(im);
              }
            }
          }
          bubbleRow.append(bubble);
          msgBox.append(bubbleRow);
        }
      } else {
        msgBox.append(make('p', '暂无消息正文（后台每 60 秒自动拉取；也可点右上角「立即同步」或重新选择该会话）', 'csm-muted csm-center'));
      }
      right.append(msgBox);
    } else {
      const emptyR = make('div', '', 'csm-detail-empty');
      emptyR.append(iconSpan('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 'csm-empty-icon'), make('p', '在左侧选择一个会话查看云端历史消息'), make('small', '在这里看到的历史来自云端或本地缓存镜像，无需源电脑在线；点击「在此设备恢复…」可在本机继续工作。', 'csm-muted'));
      right.append(emptyR);
    }

    wrap.append(left, right);
    return wrap;
  }

  function drawResumeWizard() {
    const wrap = make('div', '', 'csm-resume');
    const curSession = state.detail?.session || state.sessions.find(s => s.key === state.selectedKey);
    const left = make('div', '', 'csm-resume-config');

    const card = make('div', '', 'csm-card');
    card.append(make('h3', '1. 选择来源与恢复目标'));
    if (curSession) {
      const srcBox = make('div', '', 'csm-source-box');
      srcBox.append(make('strong', curSession.title));
      srcBox.append(make('div', `来源：${TYPE_LABEL[curSession.agentType] || curSession.agentType} · 设备「${curSession.deviceName}」 · 原目录 ${curSession.cwd || '未记录'}`, 'csm-help'));
      card.append(srcBox);
    } else {
      card.append(make('p', '尚未选中云端会话——请回到「云端会话库」点击一个会话，或在下方输入本地会话 ID 继续。', 'csm-help'));
    }
    const localRow = make('div', '', 'csm-local-pick');
    const localInput = make('input');
    localInput.placeholder = '可选：直接输入本机会话 ID（如 codex:xxx）做本机跨智能体交接';
    localInput.value = state.resumeForm.localSessionId || '';
    localInput.oninput = e => { state.resumeForm.localSessionId = e.target.value; };
    localRow.append(localInput);
    card.append(localRow);

    const targetGrid = make('div', '', 'csm-target-grid');
    const activeTarget = state.resumeForm.targetAdapter || curSession?.agentType || 'codex';
    for (const t of TARGETS) {
      const cardBtn = make('button');
      cardBtn.type = 'button';
      cardBtn.className = `csm-target-card${activeTarget === t.key ? ' is-active' : ''}`;
      cardBtn.append(make('strong', t.label), make('span', t.desc));
      cardBtn.onclick = () => { state.resumeForm.targetAdapter = t.key; refreshResumePreview(); };
      targetGrid.append(cardBtn);
    }
    card.append(make('div', '恢复到哪个智能体（在本机新建底层会话）：', 'csm-field-label csm-mt'));
    card.append(targetGrid);

    const modeRow = make('div', '', 'csm-field');
    modeRow.append(make('span', '恢复方式', 'csm-field-label'));
    const modeSelect = make('select', '', 'csm-select');
    for (const [val, label, desc] of [
      ['auto', '自动（推荐）', '同平台 Codex 且云端有 raw 原始事件时，优先完整回放原始会话；否则自动改用上下文恢复包'],
      ['raw', '仅原始事件回放（raw）', '强制重建本机 rollout 并走官方 resume；云端未上传 raw 或类型不支持时会直接报错'],
      ['canonical', '仅上下文恢复包', '跨平台通用：新建独立会话，注入早期摘要 + 最近原文 + 工具块摘要，不恢复原始会话 ID'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = `${label} — ${desc}`;
      if ((state.resumeForm.mode || 'auto') === val) opt.selected = true;
      modeSelect.append(opt);
    }
    modeSelect.onchange = e => { state.resumeForm.mode = e.target.value; };
    modeRow.append(modeSelect);
    card.append(modeRow);

    const wdRow = make('div', '', 'csm-field');
    wdRow.append(make('span', '本机工作目录（必须在当前用户主目录下且已存在）', 'csm-field-label'));
    const wdInline = make('div', '', 'csm-inline');
    const wdInput = make('input');
    wdInput.placeholder = '/Users/... 或 C:\\Users\\...';
    wdInput.value = state.resumeForm.workdir || curSession?.cwd || '';
    wdInput.oninput = e => { state.resumeForm.workdir = e.target.value; };
    const pickBtn = btn('选择…', async () => {
      const p = await call('cloudSyncChooseWorkdir');
      if (p) { state.resumeForm.workdir = p; refreshResumePreview(); }
    });
    pickBtn.className = 'csm-btn csm-btn-soft';
    wdInline.append(wdInput, pickBtn);
    wdRow.append(wdInline);
    card.append(wdRow);

    const mapRow = make('div', '', 'csm-field');
    mapRow.append(make('span', '路径映射（可选，每行一条：源路径 => 本机路径）', 'csm-field-label'));
    const mapInput = make('textarea');
    mapInput.rows = 2;
    mapInput.placeholder = '/Users/alice/project => C:\\Users\\me\\project';
    mapInput.value = state.resumeForm.cwdMapText;
    mapInput.oninput = e => { state.resumeForm.cwdMapText = e.target.value; };
    mapRow.append(mapInput);
    card.append(mapRow);

    const twoCol = make('div', '', 'csm-form-grid');
    const rLabel = make('label', '', 'csm-field');
    rLabel.append(make('span', '最近保留完整原文的轮数', 'csm-field-label'));
    const rInput = make('input');
    rInput.type = 'number'; rInput.min = '2'; rInput.max = '30';
    rInput.value = state.resumeForm.recentRounds;
    rInput.oninput = e => { state.resumeForm.recentRounds = Number(e.target.value) || 8; };
    rLabel.append(rInput);
    twoCol.append(rLabel);
    card.append(twoCol);

    const pRow = make('div', '', 'csm-field');
    pRow.append(make('span', '恢复后自动发送的第一句话（留空则自动总结交接要点）', 'csm-field-label'));
    const pInput = make('textarea');
    pInput.rows = 2;
    pInput.placeholder = '例如：请接着上次的进度，先告诉我下一步要改哪几个文件';
    pInput.value = state.resumeForm.initialPrompt;
    pInput.oninput = e => { state.resumeForm.initialPrompt = e.target.value; };
    pRow.append(pInput);
    card.append(pRow);

    const footBtns = make('div', '', 'csm-actions-right');
    const previewBtn = btn(state.busyAction === 'preview' ? '生成中…' : '刷新恢复包预览', () => refreshResumePreview(true));
    previewBtn.className = 'csm-btn csm-btn-soft';
    previewBtn.disabled = Boolean(state.busyAction);
    const runBtn = btn(state.busyAction === 'resume' ? '正在恢复中…' : '在此设备新建会话并恢复', runResume);
    runBtn.className = 'csm-btn csm-btn-primary csm-btn-lg';
    runBtn.disabled = Boolean(state.busyAction) || !curSession;
    footBtns.append(previewBtn, runBtn);
    card.append(footBtns);

    // 适配本地会话恢复入口：若填了 localSessionId 则用它预览/执行（包装一层复用上面函数）
    if (state.resumeForm.localSessionId) {
      previewBtn.onclick = async () => {
        state.busyAction = 'preview'; draw();
        try {
          state.resumePreview = await call('cloudSyncPreviewResume', {
            sessionId: state.resumeForm.localSessionId, targetAdapter: activeTarget, workdir: state.resumeForm.workdir,
            cwdMap: parseCwdMap(state.resumeForm.cwdMapText), recentRounds: Number(state.resumeForm.recentRounds) || 8,
          });
        } catch (err) { state.banner = { kind: 'err', text: err.message }; }
        finally { state.busyAction = ''; draw(); }
      };
      runBtn.onclick = async () => {
        state.busyAction = 'resume'; draw();
        try {
          const r = await call('cloudSyncExecuteResume', {
            sessionId: state.resumeForm.localSessionId, targetAdapter: activeTarget, workdir: state.resumeForm.workdir,
            cwdMap: parseCwdMap(state.resumeForm.cwdMapText), recentRounds: Number(state.resumeForm.recentRounds) || 8,
            initialPrompt: state.resumeForm.initialPrompt, mode: state.resumeForm.mode || 'auto',
          });
          state.resumeResult = r;
          state.banner = r.ok ? { kind: 'ok', text: `本机跨智能体交接成功：${r.sessionId}` } : { kind: 'warn', text: `已创建会话 ${r.sessionId}，但首发未完成：${r.error}（后续在该会话发消息会自动补发上下文）` };
        } catch (err) { state.banner = { kind: 'err', text: err.message }; }
        finally { state.busyAction = ''; draw(); }
      };
    }

    left.append(card);

    const right = make('div', '', 'csm-resume-preview');
    const pCard = make('div', '', 'csm-card is-grow');
    pCard.append(make('h3', '2. 恢复包预览与执行结果'));
    pCard.append(make('p', '自动模式下，同平台 Codex 且云端已上传 raw 原始事件时，会先在本机重建 rollout 并走官方通道完整回放；否则在目标机新建独立会话，把「早期摘要 + 最近原文（含工具块摘要）+ 路径映射」作为上下文注入，不复用源机 sessionId / rollout 文件，避免写锁冲突。', 'csm-help'));

    const pv = state.resumePreview;
    if (pv) {
      const statsBar = make('div', '', 'csm-stat-pills');
      for (const [label, val] of [
        ['有效历史', `${pv.stats.totalMessages} 条`], ['早期摘要', `${pv.stats.summaryChars} 字`],
        ['最近原文', `${pv.stats.recentMessages} 条`], ['工具块消息', `${pv.stats.blocksMessages || 0} 条`],
        ['恢复包总长', `${pv.stats.packageChars} 字`],
      ]) {
        const pill = make('span', '', 'csm-stat-pill');
        pill.append(make('small', label), make('strong', val));
        statsBar.append(pill);
      }
      pCard.append(statsBar);
      if (pv.warnings?.length) {
        const wBox = make('div', '', 'csm-warn-list');
        for (const w of pv.warnings) wBox.append(make('div', '• ' + w, 'csm-warn-item'));
        pCard.append(wBox);
      }
      const pre = make('pre', pv.packageText, 'csm-package-pre');
      pCard.append(pre);
    } else {
      pCard.append(make('p', state.busyAction === 'preview' ? '正在生成恢复包预览…' : '选择会话与目标目录后点击「刷新恢复包预览」', 'csm-muted csm-center'));
    }

    if (state.resumeResult) {
      const rBox = make('div', '', `csm-result-box ${state.resumeResult.ok ? 'is-ok' : 'is-warn'}`);
      rBox.append(make('strong', state.resumeResult.ok ? '已在新会话中恢复成功' : '会话已建，恢复包待自动补发'));
      rBox.append(make('div', `本机会话 ID：${state.resumeResult.sessionId}`, 'csm-mono-sm'));
      if (state.resumeResult.reply) rBox.append(make('div', `模型回复：${state.resumeResult.reply.slice(0, 300)}`, 'csm-help'));
      const openBtn = btn('打开这个恢复的会话', () => {
        const sid = state.resumeResult.sessionId;
        closeModal();
        if (typeof onOpenLocalSession === 'function') onOpenLocalSession(sid);
      });
      openBtn.className = 'csm-btn csm-btn-primary';
      rBox.append(openBtn);
      pCard.append(rBox);
    }

    right.append(pCard);
    wrap.append(left, right);
    return wrap;
  }

  function draw() {
    modal.replaceChildren();
    modal.append(drawHeader(), drawStatusBar(), drawTabs());
    const b = drawBanner();
    const bodyWrap = make('div', '', 'csm-body');
    if (b) bodyWrap.append(b);
    if (state.tab === 'settings') bodyWrap.append(drawSettingsPanel());
    else if (state.tab === 'resume') bodyWrap.append(drawResumeWizard());
    else bodyWrap.append(drawLibrary());
    modal.append(bodyWrap);
  }

  draw();
  loadConfig()
    .then(() => {
      draw();
      return loadSessions({ resetPage: true });
    })
    .then(() => { if (initialKey) return loadDetail(initialKey); })
    .catch(err => {
      state.banner = { kind: 'err', text: err.message || String(err) };
      draw();
    });

  return overlay;
}
