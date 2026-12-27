export const CLOUD_CONSOLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AgentHub 云端会话库</title>
<link rel="stylesheet" href="/cloud/styles.css">
</head>
<body>
<div id="app" class="app-shell">
  <section id="loginView" class="login-wrap">
    <div class="login-card">
      <div class="brand-mark">AH</div>
      <h1>AgentHub 云端会话库</h1>
      <p class="muted">登录同一 Hub 同步账号，即可在任意终端查看已同步的智能体历史，即使原电脑离线也不影响阅读。</p>
      <label class="field"><span>云端服务地址</span><input id="serverUrlInput" type="url" placeholder="留空则使用当前站点同源地址"></label>
      <label class="field"><span>账号访问令牌</span><input id="tokenInput" type="password" placeholder="ahcs_... 或你的同步令牌" autocomplete="off"></label>
      <label class="check-line"><input id="rememberTokenCheck" type="checkbox"> 在此浏览器记住令牌（公用电脑请勿勾选）</label>
      <button id="loginBtn" class="primary-btn" type="button">登录并连接</button>
      <p id="loginError" class="error-text" role="alert"></p>
      <p class="hint-text">安全提示：令牌只通过 Authorization 请求头传输，不会写入 URL 或浏览器 Cookie；服务端仅保存令牌哈希。</p>
    </div>
  </section>

  <section id="mainView" class="main-layout" hidden>
    <header class="topbar">
      <div class="topbar-brand">
        <span class="brand-dot"></span>
        <div><strong>云端会话库</strong><span id="accountBadge" class="muted small"></span></div>
      </div>
      <div class="topbar-actions">
        <a class="ghost-btn link-btn" href="/portal/agenthub" target="_blank" rel="noopener">使用说明</a>
        <button id="refreshBtn" class="ghost-btn" type="button">刷新云端</button>
        <button id="logoutBtn" class="ghost-btn" type="button">退出登录</button>
      </div>
    </header>
    <div class="stats-strip" id="statsStrip">正在加载云端统计…</div>
    <div class="workspace-grid">
      <aside class="sidebar">
        <div class="search-box"><input id="searchInput" type="search" placeholder="搜索标题、目录或正文…"></div>
        <div class="filter-row" id="typeFilters">
          <button data-type="all" class="chip active" type="button">全部</button>
          <button data-type="codex" class="chip" type="button">Codex</button>
          <button data-type="doubao" class="chip" type="button">豆包</button>
          <button data-type="ruyi" class="chip" type="button">如意</button>
          <button data-type="workbuddy" class="chip" type="button">WorkBuddy</button>
        </div>
        <div class="device-filter-row"><select id="deviceFilter"><option value="">全部来源设备</option></select></div>
        <div id="sessionList" class="session-list"></div>
        <button id="loadMoreBtn" class="ghost-btn load-more" type="button" hidden>加载更多</button>
      </aside>
      <main class="detail-pane" id="detailPane">
        <div class="empty-detail">从左侧选择一个会话查看历史消息；也可以下载 Markdown 副本用于任意工具导入。</div>
      </main>
    </div>
  </section>
</div>
<script src="/cloud/app.js"></script>
</body>
</html>`;

export const CLOUD_CONSOLE_CSS = `
:root { color-scheme: dark; --bg:#131418; --panel:#1b1c22; --panel2:#23242c; --border:#2e303b; --text:#ececf1; --muted:#9696a3; --accent:#8f7cff; --accent-soft:rgba(143,124,255,.15); --danger:#ff7b7b; --ok:#5fd39a; }
:root.light { color-scheme: light; --bg:#f5f6fa; --panel:#ffffff; --panel2:#f1f2f7; --border:#e3e5ee; --text:#1d1f27; --muted:#666a7a; --accent:#6554e8; --accent-soft:rgba(101,84,232,.1); --danger:#d63c3c; --ok:#1b8f5c; }
* { box-sizing:border-box; }
body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); }
.muted { color:var(--muted); } .small { font-size:12px; margin-left:10px; }
button, input, select { font:inherit; }
[hidden] { display:none !important; }
.login-wrap { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; }
.login-card { width:100%; max-width:440px; background:var(--panel); border:1px solid var(--border); border-radius:20px; padding:34px; box-shadow:0 20px 60px rgba(0,0,0,.25); }
.brand-mark { width:48px; height:48px; border-radius:14px; background:linear-gradient(135deg,#7c6cff,#4b7bff); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:800; font-size:20px; margin-bottom:18px; }
.login-card h1 { font-size:24px; margin:0 0 10px; } .login-card p { font-size:14px; line-height:1.6; }
.field { display:block; margin:16px 0 12px; font-size:13px; color:var(--muted); }
.field input { width:100%; margin-top:8px; padding:11px 13px; border-radius:10px; border:1px solid var(--border); background:var(--panel2); color:var(--text); outline:none; }
.field input:focus { border-color:var(--accent); }
.check-line { display:flex; gap:8px; align-items:center; font-size:13px; color:var(--muted); margin:10px 0 20px; }
.primary-btn { width:100%; padding:12px; border:none; border-radius:11px; background:var(--accent); color:#fff; font-weight:600; cursor:pointer; }
.primary-btn:disabled { opacity:.55; cursor:default; }
.error-text { color:var(--danger)!important; min-height:18px; } .hint-text { color:var(--muted); font-size:12px!important; margin-top:18px; }
.main-layout { height:100vh; display:flex; flex-direction:column; }
.topbar { display:flex; justify-content:space-between; align-items:center; padding:14px 22px; border-bottom:1px solid var(--border); background:var(--panel); }
.topbar-brand { display:flex; align-items:center; gap:10px; font-size:16px; }
.brand-dot { width:10px; height:10px; border-radius:50%; background:var(--ok); box-shadow:0 0 0 4px rgba(95,211,154,.15); }
.topbar-actions { display:flex; gap:8px; }
.ghost-btn { background:var(--panel2); color:var(--text); border:1px solid var(--border); border-radius:9px; padding:7px 14px; font-size:13px; cursor:pointer; text-decoration:none; }
.ghost-btn:hover { border-color:var(--accent); }
.stats-strip { padding:9px 22px; font-size:12px; color:var(--muted); background:var(--bg); border-bottom:1px solid var(--border); }
.workspace-grid { flex:1; min-height:0; display:grid; grid-template-columns:360px 1fr; }
.sidebar { border-right:1px solid var(--border); background:var(--panel); display:flex; flex-direction:column; min-height:0; padding:12px 12px 8px; }
.search-box input { width:100%; padding:9px 12px; border-radius:10px; border:1px solid var(--border); background:var(--panel2); color:var(--text); outline:none; }
.filter-row { display:flex; flex-wrap:wrap; gap:6px; margin:10px 0; }
.chip { border:1px solid transparent; background:var(--panel2); color:var(--muted); padding:4px 10px; border-radius:999px; font-size:12px; cursor:pointer; }
.chip.active { background:var(--accent-soft); color:var(--accent); }
.device-filter-row select { width:100%; padding:6px 10px; border-radius:8px; background:var(--panel2); color:var(--text); border:1px solid var(--border); font-size:12px; margin-bottom:8px; }
.session-list { flex:1; overflow-y:auto; display:flex; flex-direction:column; gap:6px; }
.session-item { text-align:left; border:1px solid transparent; background:transparent; color:var(--text); border-radius:12px; padding:11px 12px; cursor:pointer; }
.session-item:hover { background:var(--panel2); } .session-item.active { background:var(--accent-soft); border-color:rgba(143,124,255,.35); }
.si-top { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.si-title { font-weight:600; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.si-time { font-size:12px; color:var(--muted); white-space:nowrap; font-variant-numeric:tabular-nums; }
.si-preview { color:var(--muted); font-size:12px; margin-top:5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.si-meta { display:flex; gap:6px; align-items:center; margin-top:7px; flex-wrap:wrap; }
.badge { font-size:11px; padding:1px 7px; border-radius:999px; background:var(--panel2); color:var(--muted); border:1px solid var(--border); }
.badge.accent { background:var(--accent-soft); color:var(--accent); border-color:transparent; }
.load-more { margin-top:8px; width:100%; }
.detail-pane { overflow-y:auto; padding:22px 28px 60px; }
.empty-detail { color:var(--muted); text-align:center; margin-top:120px; font-size:14px; }
.detail-head { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:18px 20px; margin-bottom:18px; }
.detail-head h2 { margin:0 0 8px; font-size:20px; }
.detail-meta { color:var(--muted); font-size:12px; display:flex; flex-wrap:wrap; gap:12px; margin-bottom:12px; }
.detail-actions { display:flex; gap:8px; flex-wrap:wrap; }
.bubble-row { display:flex; margin:12px 0; } .bubble-row.user { justify-content:flex-end; }
.bubble { max-width:min(820px,86%); border-radius:15px; padding:12px 16px; background:var(--panel); border:1px solid var(--border); line-height:1.68; font-size:14px; word-break:break-word; }
.bubble-row.user .bubble { background:var(--accent-soft); border-color:rgba(143,124,255,.25); }
.bubble-meta { font-size:11px; color:var(--muted); margin-bottom:6px; display:flex; justify-content:space-between; gap:12px; }
.bubble-body { white-space:pre-wrap; }
.bubble-body img { max-width:100%; border-radius:10px; margin:8px 0; display:block; }
.bubble-body a { color:var(--accent); }
.notice-bar { background:var(--accent-soft); color:var(--text); border:1px solid rgba(143,124,255,.25); border-radius:11px; padding:10px 14px; font-size:12px; margin-bottom:14px; }
@media (max-width: 900px) { .workspace-grid { grid-template-columns:1fr; } .sidebar { max-height:42vh; border-right:none; border-bottom:1px solid var(--border); } }
`;

export const CLOUD_CONSOLE_JS = `(function(){
  var TOKEN_KEY = 'ah_cloud_token';
  var token = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
  var baseUrl = '';
  try { baseUrl = sessionStorage.getItem('ah_cloud_base') || ''; } catch(e) {}
  var state = { type: 'all', query: '', deviceId: '', offset: 0, limit: 50, sessions: [], total: 0, activeKey: null };
  function $(id){ return document.getElementById(id); }
  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; });
  }
  function fmtTime(ms){
    if(!ms) return '';
    var d = new Date(Number(ms));
    if(isNaN(d.getTime())) return '';
    function p(n){ return n < 10 ? '0'+n : ''+n; }
    return p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
  }
  function apiBase(){
    var b = (baseUrl || $('serverUrlInput').value || '').trim().replace(/\\/+$/, '');
    return b || location.origin;
  }
  function apiFetch(path, opts){
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    if(token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(apiBase() + path, { method: opts.method || 'GET', headers: headers, body: opts.body, signal: AbortSignal.timeout(opts.timeoutMs || 20000) })
      .then(function(res){
        if(!res.ok){ return res.json().catch(function(){ return {}; }).then(function(j){ throw new Error(j.error || ('HTTP ' + res.status)); }); }
        return res.json();
      });
  }
  function showMain(){
    $('loginView').hidden = true; $('mainView').hidden = false;
    $('accountBadge').textContent = '';
    loadAll();
  }
  function loadAll(){
    Promise.all([apiFetch('/cloud/v1/me'), apiFetch('/cloud/v1/stats')]).then(function(r){
      $('accountBadge').textContent = '账号：' + r[0].accountId + (r[0].label ? ' · ' + r[0].label : '');
      renderStats(r[1].stats);
      loadSessions(true);
    }).catch(function(e){
      if(String(e.message).indexOf('令牌') >= 0 || String(e.message).indexOf('401') >= 0){ logout(); return; }
      $('statsStrip').textContent = '连接失败：' + e.message;
    });
  }
  function renderStats(s){
    $('statsStrip').textContent = '云端已归档 ' + s.sessions + ' 个会话 · ' + s.messages + ' 条消息 · 来自 ' + s.devices + ' 台设备 · 最近同步 ' + (s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString() : '—') + '（源设备离线也可阅读）';
  }
  function loadSessions(reset){
    if(reset){ state.offset = 0; }
    var qs = 'limit=' + state.limit + '&offset=' + state.offset + '&agentType=' + encodeURIComponent(state.type) + '&query=' + encodeURIComponent(state.query) + '&deviceId=' + encodeURIComponent(state.deviceId);
    return apiFetch('/cloud/v1/sessions?' + qs).then(function(r){
      if(reset) state.sessions = r.sessions; else state.sessions = state.sessions.concat(r.sessions);
      state.total = r.total;
      renderSessions();
      renderDeviceOptions(r.sessions);
    }).catch(function(e){ $('sessionList').innerHTML = '<p class="error-text" style="padding:8px">' + esc(e.message) + '</p>'; });
  }
  function renderDeviceOptions(batch){
    var sel = $('deviceFilter');
    var current = state.deviceId;
    var seen = {};
    Array.prototype.forEach.call(sel.options, function(o){ if(o.value) seen[o.value] = o.textContent; });
    (batch || []).forEach(function(s){ seen[s.deviceId] = s.deviceName + ' (' + s.deviceId.slice(0,6) + ')'; });
    sel.innerHTML = '<option value="">全部来源设备</option>' + Object.keys(seen).map(function(id){ return '<option value="' + esc(id) + '"' + (id===current?' selected':'') + '>' + esc(seen[id]) + '</option>'; }).join('');
  }
  function renderSessions(){
    $('loadMoreBtn').hidden = state.sessions.length >= state.total;
    if(!state.sessions.length){ $('sessionList').innerHTML = '<p class="muted" style="padding:12px;font-size:13px">暂无匹配的云端会话。请先在桌面端开启「云端同步」上传历史。</p>'; return; }
    $('sessionList').innerHTML = state.sessions.map(function(s){
      var k = s.deviceId + ':' + s.originId;
      return '<button class="session-item' + (state.activeKey===k ? ' active':'') + '" data-key="' + esc(k) + '" data-did="' + esc(s.deviceId) + '" data-oid="' + esc(s.originId) + '" type="button">' +
        '<div class="si-top"><span class="si-title">' + (s.pinned?'📌 ':'') + esc(s.title) + '</span><span class="si-time">' + fmtTime(s.updatedAt) + '</span></div>' +
        '<div class="si-preview">' + esc(s.preview || '（无摘要）') + '</div>' +
        '<div class="si-meta"><span class="badge accent">' + esc(s.agentType) + '</span><span class="badge">' + esc(s.deviceName || '本机') + '</span><span class="badge">' + s.messageCount + ' 条</span></div>' +
      '</button>';
    }).join('');
  }
  function openSession(deviceId, originId){
    var key = deviceId + ':' + originId;
    state.activeKey = key;
    renderSessions();
    $('detailPane').innerHTML = '<div class="empty-detail">正在从云端加载消息…</div>';
    apiFetch('/cloud/v1/messages?deviceId=' + encodeURIComponent(deviceId) + '&originId=' + encodeURIComponent(originId) + '&fromSeq=0&limit=1000').then(function(r){
      var s = r.session;
      var msgs = r.messages || [];
      var head = '<div class="detail-head"><h2>' + esc(s.title) + '</h2>' +
        '<div class="detail-meta"><span>来源设备：' + esc(s.deviceName || s.deviceId) + '</span><span>类型：' + esc(s.agentType) + '</span><span>共 ' + msgs.length + ' 条</span><span>更新：' + fmtTime(s.updatedAt) + '</span></div>' +
        (s.cwd ? '<div class="detail-meta">原工作目录：<code>' + esc(s.cwd) + '</code></div>' : '') +
        '<div class="detail-actions"><button id="downloadMdBtn" class="ghost-btn" type="button">下载 Markdown 副本</button><button id="copyResumeBtn" class="ghost-btn" type="button">复制恢复上下文包</button></div></div>';
      var banner = '<div class="notice-bar">历史记录已保存在云端，当前展示不依赖源电脑在线。若要在本台电脑的 Codex / 如意中带着上下文继续干活，请在 Windows / 目标机桌面端 AgentHub 的「Agent 会话 → 云端同步」中点击「在此设备恢复」。</div>';
      var bodyHtml = msgs.map(function(m){
        var timeStr = (m.meta && m.meta.timeApprox) ? '' : fmtTime(m.at);
        var content = esc(m.body);
        // 安全的图片渲染：仅对独立行的 https 图片链接或已授权拉取的 blob 占位渲染
        var imgs = [];
        var raw = String(m.body || '');
        var re = /!\\[[^\\]]*\\]\\((https:\\/\\/[^\\s)]+)\\)|\\[Image\\]\\((https:\\/\\/[^\\s)]+)\\)|<image url="(https:\\/\\/[^\\"]+)"/g;
        var match; var i = 0;
        while((match = re.exec(raw)) && i < 4){ var u = match[1] || match[2] || match[3]; if(u){ imgs.push('<img alt="图片附件" loading="lazy" referrerpolicy="no-referrer" src="' + esc(u) + '">'); i++; } }
        return '<div class="bubble-row ' + (m.role==='user'?'user':'assistant') + '"><div class="bubble"><div class="bubble-meta"><span>' + (m.role==='user'?'我':'智能体') + '</span><span>' + timeStr + '</span></div><div class="bubble-body">' + content + '</div>' + imgs.join('') + '</div></div>';
      }).join('');
      $('detailPane').innerHTML = head + banner + bodyHtml;
      $('downloadMdBtn').addEventListener('click', function(){
        var md = '# ' + s.title + '\\n\\n> 导出自 AgentHub 云端会话库 · 来源设备 ' + (s.deviceName||'') + ' · 类型 ' + s.agentType + '\\n\\n' + msgs.map(function(m){ return (m.role==='user'?'## 我':'## 智能体') + '\\n\\n' + m.body + '\\n'; }).join('\\n');
        var blob = new Blob([md], { type:'text/markdown;charset=utf-8' });
        var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = (s.title || 'session').replace(/[\\\\/:*?"<>|]/g, '_').slice(0, 60) + '.md';
        document.body.appendChild(a); a.click(); setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 500);
      });
      $('copyResumeBtn').addEventListener('click', function(){
        var recent = msgs.slice(-16);
        var text = '【来自云端历史会话的交接上下文】\\n会话：' + s.title + '（原类型 ' + s.agentType + '）\\n原工作目录：' + (s.cwd || '未知') + '\\n以下是历史对话记录，请理解上下文后等待我的下一步指令：\\n\\n' +
          recent.map(function(m){ return (m.role==='user' ? '用户' : '助手') + '：\\n' + m.body.slice(0, 3000); }).join('\\n\\n');
        navigator.clipboard.writeText(text.slice(0, 18000)).then(function(){ $('copyResumeBtn').textContent = '已复制，可直接粘贴给智能体'; }).catch(function(){ $('copyResumeBtn').textContent = '复制失败，请下载 Markdown'; });
      });
    }).catch(function(e){ $('detailPane').innerHTML = '<div class="error-text">' + esc(e.message) + '</div>'; });
  }
  function logout(){
    token = '';
    sessionStorage.removeItem(TOKEN_KEY); localStorage.removeItem(TOKEN_KEY);
    $('mainView').hidden = true; $('loginView').hidden = false;
  }
  $('loginBtn').addEventListener('click', function(){
    $('loginError').textContent = '';
    baseUrl = $('serverUrlInput').value.trim().replace(/\\/+$/, '');
    var t = $('tokenInput').value.trim() || token;
    if(!t){ $('loginError').textContent = '请输入账号访问令牌'; return; }
    var prev = token; token = t;
    $('loginBtn').disabled = true;
    apiFetch('/cloud/v1/me').then(function(me){
      if($('rememberTokenCheck').checked) localStorage.setItem(TOKEN_KEY, token); else sessionStorage.setItem(TOKEN_KEY, token);
      try { sessionStorage.setItem('ah_cloud_base', baseUrl); } catch(e) {}
      $('tokenInput').value = '';
      $('loginBtn').disabled = false;
      showMain();
    }).catch(function(e){
      token = prev; $('loginBtn').disabled = false;
      $('loginError').textContent = e.message || '登录失败';
    });
  });
  $('logoutBtn').addEventListener('click', logout);
  $('refreshBtn').addEventListener('click', function(){ loadAll(); });
  var searchTimer = null;
  $('searchInput').addEventListener('input', function(){
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function(){ state.query = $('searchInput').value; loadSessions(true); }, 250);
  });
  $('typeFilters').addEventListener('click', function(ev){
    var b = ev.target.closest('button[data-type]'); if(!b) return;
    Array.prototype.forEach.call($('typeFilters').children, function(c){ c.classList.remove('active'); });
    b.classList.add('active'); state.type = b.dataset.type; loadSessions(true);
  });
  $('deviceFilter').addEventListener('change', function(){ state.deviceId = $('deviceFilter').value; loadSessions(true); });
  $('sessionList').addEventListener('click', function(ev){
    var b = ev.target.closest('.session-item'); if(!b) return;
    openSession(b.dataset.did, b.dataset.oid);
  });
  $('loadMoreBtn').addEventListener('click', function(){ state.offset += state.limit; loadSessions(false); });
  if(token){ $('serverUrlInput').value = baseUrl; showMain(); }
})();`;
