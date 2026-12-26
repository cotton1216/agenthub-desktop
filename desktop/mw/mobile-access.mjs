import { $ } from './dom.mjs';
import { call } from './api.mjs';

let dialogEl = null;
let statusTimer = null;
let currentStatus = null;
let currentPair = null;
let feedbackMsg = '';

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '—';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function ensureDialog() {
  if (dialogEl) return dialogEl;
  dialogEl = document.createElement('dialog');
  dialogEl.id = 'mAccessDialog';
  dialogEl.className = 'm-access-dialog';
  dialogEl.setAttribute('aria-label', '手机接入 AgentHub');
  dialogEl.innerHTML = `
    <div class="m-access-head">
      <div><h2>手机接入 AgentHub</h2><p class="m-access-sub">手机扫码即可查看会话、接收未读提醒并远程发送消息</p></div>
      <button type="button" class="m-access-close" id="mAccessClose" aria-label="关闭">×</button>
    </div>
    <div class="m-access-status-row" id="mAccessStatusRow"></div>
    <div class="m-access-qr-grid">
      <section class="m-access-qr-card" id="mAccessLanCard">
        <h3>同一 Wi-Fi 扫码 · 直连最快</h3>
        <div class="m-access-qr-box" id="mAccessLanQr"></div>
        <div class="m-access-link-row"><input id="mAccessLanLink" readonly aria-label="局域网配对链接"><button type="button" data-copy="lan">复制</button></div>
        <p class="m-access-tip">需手机与这台电脑在同一局域网。链接带一次性配对码，5 分钟内有效。</p>
      </section>
      <section class="m-access-qr-card" id="mAccessRelayCard">
        <h3>外网 / 出差扫码 · 经公网中继</h3>
        <div class="m-access-qr-box" id="mAccessRelayQr"></div>
        <div class="m-access-link-row"><input id="mAccessRelayLink" readonly aria-label="公网中继配对链接"><button type="button" data-copy="relay">复制</button></div>
        <p class="m-access-tip">无需同一网络。电脑主动出站连接中继，消息经 TLS 加密转发，中继不落库。</p>
      </section>
    </div>
    <div class="m-access-toolbar">
      <button type="button" id="mAccessRefreshPair">重新生成配对码</button>
      <span class="m-access-expiry" id="mAccessExpiry"></span>
      <span class="m-access-feedback" id="mAccessFeedback"></span>
    </div>
    <section class="m-access-settings">
      <div class="m-access-switch-row">
        <label><input type="checkbox" id="mAccessLanToggle"> 开启局域网直连服务</label>
        <label><input type="checkbox" id="mAccessRelayToggle"> 开启公网中继出站连接</label>
      </div>
      <div class="m-access-key-row">
        <label for="mAccessRelayKey">中继密钥（与服务器 <code>AGENTHUB_RELAY_HOST_KEY</code> 一致）</label>
        <div class="m-access-link-row"><input id="mAccessRelayKey" type="password" placeholder="" autocomplete="off"><button type="button" id="mAccessSaveKey">保存密钥</button></div>
      </div>
    </section>
    <section class="m-access-devices">
      <h3>已配对手机 <span id="mAccessDeviceCount"></span></h3>
      <div id="mAccessDeviceList" class="m-access-device-list"></div>
    </section>
  `;
  document.body.append(dialogEl);

  $('mAccessClose').onclick = () => dialogEl.close();
  dialogEl.addEventListener('close', () => {
    clearInterval(statusTimer);
    statusTimer = null;
  });
  $('mAccessRefreshPair').onclick = async () => {
    try {
      currentPair = await call('mwMobileAccessPairCode');
      feedbackMsg = '已生成新配对码';
      renderDialog();
    } catch (err) { feedbackMsg = err.message; renderDialog(); }
  };
  $('mAccessLanToggle').onchange = async e => {
    try {
      currentStatus = await call('mwMobileAccessConfig', { lanEnabled: e.target.checked });
      renderStatusOnly();
      feedbackMsg = e.target.checked ? '局域网直连已开启' : '局域网直连已关闭';
      renderFeedback();
    } catch (err) { feedbackMsg = err.message; renderFeedback(); }
  };
  $('mAccessRelayToggle').onchange = async e => {
    try {
      currentStatus = await call('mwMobileAccessConfig', { relayEnabled: e.target.checked });
      renderStatusOnly();
      feedbackMsg = e.target.checked ? '公网中继出站已开启，正在连接…' : '公网中继出站已关闭';
      renderFeedback();
    } catch (err) { feedbackMsg = err.message; renderFeedback(); }
  };
  $('mAccessSaveKey').onclick = async () => {
    const val = $('mAccessRelayKey').value.trim();
    if (val.length < 16) { feedbackMsg = '中继密钥至少 16 个字符'; renderFeedback(); return; }
    try {
      currentStatus = await call('mwMobileAccessConfig', { relayKey: val, relayEnabled: true });
      $('mAccessRelayKey').value = '';
      feedbackMsg = '中继密钥已保存并生效';
      renderDialog();
    } catch (err) { feedbackMsg = err.message; renderFeedback(); }
  };
  dialogEl.querySelectorAll('[data-copy]').forEach(btn => {
    btn.onclick = async () => {
      const text = btn.dataset.copy === 'lan' ? $('mAccessLanLink').value : $('mAccessRelayLink').value;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        feedbackMsg = '链接已复制到剪贴板';
      } catch {
        const input = btn.dataset.copy === 'lan' ? $('mAccessLanLink') : $('mAccessRelayLink');
        input.focus(); input.select();
        feedbackMsg = '已选中链接，请按 ⌘C 复制';
      }
      renderFeedback();
    };
  });
  return dialogEl;
}

function renderFeedback() {
  const el = $('mAccessFeedback');
  if (el) el.textContent = feedbackMsg;
}

function renderStatusOnly() {
  const s = currentStatus;
  const row = $('mAccessStatusRow');
  if (!s || !row) return;
  const lanOk = s.lan?.running;
  const relayState = !s.config.relayEnabled ? '未开启' : s.relay?.connected ? '已连接' : '连接中 / 未连上';
  row.innerHTML = '';
  const chip = (cls, label, detail) => {
    const span = document.createElement('span');
    span.className = 'm-access-chip ' + cls;
    span.textContent = `${label}：${detail}`;
    row.append(span);
  };
  chip(lanOk ? 'is-ok' : 'is-off', '局域网直连', lanOk ? `运行中 :${s.lan.port}` : (s.lan?.error || '未运行'));
  chip(s.relay?.connected ? 'is-ok' : (s.config.relayEnabled ? 'is-warn' : 'is-off'), '公网中继', relayState);
  chip(s.activeMobileSessions > 0 ? 'is-ok' : 'is-off', '在线手机', `${s.activeMobileSessions || 0} 台`);
}

function renderDevices() {
  const box = $('mAccessDeviceList');
  if (!box || !currentStatus) return;
  const devices = currentStatus.devices || [];
  $('mAccessDeviceCount').textContent = `(${devices.length})`;
  box.innerHTML = '';
  if (!devices.length) {
    const empty = document.createElement('p');
    empty.className = 'm-access-empty';
    empty.textContent = '还没有手机配对。用手机相机扫上方二维码即可接入。';
    box.append(empty);
    return;
  }
  for (const d of devices) {
    const row = document.createElement('div');
    row.className = 'm-access-device-row';
    const info = document.createElement('span');
    info.textContent = `${d.name} · 最近使用 ${fmtTime(d.lastUsedAt || d.createdAt)}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'm-access-revoke';
    btn.textContent = '吊销';
    btn.onclick = async () => {
      try {
        currentStatus = await call('mwMobileAccessRevoke', { id: d.id });
        feedbackMsg = `已吊销 ${d.name}`;
        renderStatusOnly(); renderDevices(); renderFeedback();
      } catch (err) { feedbackMsg = err.message; renderFeedback(); }
    };
    row.append(info, btn);
    box.append(row);
  }
}

function renderDialog() {
  const s = currentStatus;
  renderStatusOnly();
  renderDevices();
  if (s) {
    $('mAccessLanToggle').checked = Boolean(s.config.lanEnabled);
    $('mAccessRelayToggle').checked = Boolean(s.config.relayEnabled);
    $('mAccessRelayKey').placeholder = s.relayKeySet ? '已设置中继密钥（输入新值可替换）' : '未设置：首次在公网部署中继后在此填入密钥';
  }
  $('mAccessLanQr').innerHTML = currentPair?.lanSvg || '<span class="m-access-empty">局域网服务未运行</span>';
  $('mAccessRelayQr').innerHTML = currentPair?.relaySvg || '';
  $('mAccessLanLink').value = currentPair?.lanUrl || '';
  $('mAccessRelayLink').value = currentPair?.relayUrl || '';
  $('mAccessExpiry').textContent = currentPair?.expiresAt ? `配对码有效期至 ${fmtTime(currentPair.expiresAt)}` : '';
  renderFeedback();
}

async function openMobileAccess() {
  const d = ensureDialog();
  if (!d.open) d.showModal();
  try {
    currentStatus = await call('mwMobileAccessStatus');
    if (!currentPair || currentPair.expiresAt <= Date.now() + 30_000) {
      currentPair = await call('mwMobileAccessPairCode');
    }
    renderDialog();
  } catch (err) {
    feedbackMsg = err.message;
    renderFeedback();
  }
  clearInterval(statusTimer);
  statusTimer = setInterval(async () => {
    if (!d.open) return;
    try {
      currentStatus = await call('mwMobileAccessStatus');
      renderStatusOnly();
      renderDevices();
      // 同步更新开关勾选状态（若用户未正在交互）
      if (document.activeElement !== $('mAccessLanToggle')) $('mAccessLanToggle').checked = Boolean(currentStatus.config.lanEnabled);
      if (document.activeElement !== $('mAccessRelayToggle')) $('mAccessRelayToggle').checked = Boolean(currentStatus.config.relayEnabled);
    } catch {}
  }, 3000);
}

export function initMobileAccess() {
  const prefs = document.querySelector('.app-preferences');
  if (!prefs || $('mwMobileAccessBtn')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'mwMobileAccessBtn';
  btn.className = 'm-access-entry-btn';
  btn.style.display = 'inline-flex'; btn.style.alignItems = 'center';
  btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="vertical-align:-2px;margin-right:4px"><rect x="6" y="2" width="12" height="20" rx="2"/><line x1="10" y1="18" x2="14" y2="18"/></svg>手机接入';
  btn.title = '扫码让手机远程接入 AgentHub';
  btn.onclick = () => openMobileAccess().catch(() => {});
  const themeSwitch = $('mwThemeSwitch');
  if (themeSwitch) prefs.insertBefore(btn, themeSwitch.nextSibling);
  else prefs.prepend(btn);
}
