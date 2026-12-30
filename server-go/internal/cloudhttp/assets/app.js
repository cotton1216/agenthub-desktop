(function(){
  // 与 Node 单测共用同一份纯函数（自包含，toString 注入后在浏览器内可用）
  var buildArtifactGroups = function buildArtifactGroups(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();
  const order = [];

  for (const it of list) {
    const row = it && typeof it === 'object' ? it : {};
    const cwd = typeof row.cwd === 'string' ? row.cwd : '';
    const deviceId = row.deviceId == null ? '' : String(row.deviceId);
    const originId = row.originId == null ? '' : String(row.originId);
    const key = cwd ? 'cwd:' + cwd : 'sess:' + deviceId + ':' + originId;

    let group = map.get(key);
    if (!group) {
      let base = '';
      if (cwd) {
        const parts = cwd.split(/[\\/]+/).filter(Boolean);
        base = parts.length ? parts[parts.length - 1] : '';
      }
      group = {
        key,
        cwd,
        title: base || (typeof row.sessionTitle === 'string' && row.sessionTitle) || '未关联项目目录',
        items: [],
        sessionKeys: new Set(),
        maxAt: 0,
      };
      map.set(key, group);
      order.push(group);
    }

    group.items.push(row);
    group.sessionKeys.add(deviceId + ':' + originId);
    const at = Number(row.updatedAt) || 0;
    if (at > group.maxAt) group.maxAt = at;
  }

  order.sort((a, b) => b.maxAt - a.maxAt);

  return order.map(g => ({
    key: g.key,
    cwd: g.cwd,
    title: g.title,
    items: g.items,
    sessionCount: g.sessionKeys.size,
    maxAt: g.maxAt,
  }));
};
  var mergeArtifactRows = function mergeArtifactRows(existing, incoming) {
  const seen = new Set();
  const out = [];
  const push = (it) => {
    const r = it && typeof it === 'object' ? it : {};
    const key = [
      r.deviceId == null ? '' : String(r.deviceId),
      r.originId == null ? '' : String(r.originId),
      r.sha256 == null ? '' : String(r.sha256),
      r.name == null ? '' : String(r.name),
      r.seq == null ? '' : String(r.seq),
    ].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  (Array.isArray(existing) ? existing : []).forEach(push);
  (Array.isArray(incoming) ? incoming : []).forEach(push);
  return out;
};
  var TOKEN_KEY = 'ah_cloud_token';
  var token = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
  var baseUrl = '';
  try { baseUrl = sessionStorage.getItem('ah_cloud_base') || ''; } catch(e) {}
  var state = { type: 'all', query: '', deviceId: '', offset: 0, limit: 50, sessions: [], total: 0, activeKey: null, view: 'sessions', me: null, activeSession: null };
  var loginMode = 'password';
  var sendState = { tasks: {}, completedHandled: {}, dismissed: {}, timer: null, sending: false, seededFor: '' };
  var acctUi = { accounts: [], adminExists: false, resetFor: '', message: '' };
  // activeGroup: '' 与 '__all__' 都表示全部项目折叠总览；其它值为具体项目分组 key
  var artState = { query: '', kind: 'all', items: [], total: 0, timer: null, activeGroup: '', reqSeq: 0 };
  var blobCache = {}; // sha -> { url, blob } 或 Promise
  var blobLoads = {}; // sha -> Promise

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
  function fmtBytes(n){
    n = Number(n) || 0;
    if(n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    if(n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if(n >= 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return n + ' B';
  }
  function safeFileName(name){
    return String(name || '附件').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || '附件';
  }
  function apiBase(){
    var b = (baseUrl || $('serverUrlInput').value || '').trim().replace(/\/+$/, '');
    return b || location.origin;
  }
  function apiFetch(path, opts){
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    if(token && !opts.noAuth) headers['Authorization'] = 'Bearer ' + token;
    if(opts.json !== undefined){ headers['content-type'] = 'application/json'; opts = Object.assign({}, opts, { body: JSON.stringify(opts.json) }); }
    return fetch(apiBase() + path, { method: opts.method || 'GET', headers: headers, body: opts.body, signal: AbortSignal.timeout(opts.timeoutMs || 20000) })
      .then(function(res){
        if(!res.ok){ return res.json().catch(function(){ return {}; }).then(function(j){ throw new Error(j.error || ('HTTP ' + res.status)); }); }
        return res.json();
      });
  }
  // 私有 blob 必须带 Authorization 拉取后转本地 objectURL，绝不把令牌放进图片 URL 或 Cookie
  function fetchBlobInfo(sha){
    if(blobCache[sha]) return Promise.resolve(blobCache[sha]);
    if(blobLoads[sha]) return blobLoads[sha];
    var p = fetch(apiBase() + '/cloud/v1/blobs/' + encodeURIComponent(sha), {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: AbortSignal.timeout(60000)
    }).then(function(res){
      if(!res.ok) throw new Error('HTTP ' + res.status);
      return res.blob();
    }).then(function(blob){
      var info = { url: URL.createObjectURL(blob), blob: blob, size: blob.size, mime: blob.type };
      blobCache[sha] = info;
      delete blobLoads[sha];
      return info;
    }).catch(function(err){ delete blobLoads[sha]; throw err; });
    blobLoads[sha] = p;
    return p;
  }
  function clearBlobCache(){
    Object.keys(blobCache).forEach(function(k){ try { URL.revokeObjectURL(blobCache[k].url); } catch(e){} });
    blobCache = {}; blobLoads = {};
  }

  function hydrateBlobs(root){
    root = root || document;
    var imgs = root.querySelectorAll('img.md-blob-img[data-blob-sha]');
    Array.prototype.forEach.call(imgs, function(t){
      if(t.dataset.blobState === 'loading' || t.dataset.blobState === 'ready') return;
      var sha = t.dataset.blobSha;
      t.dataset.blobState = 'loading';
      fetchBlobInfo(sha).then(function(info){
        t.src = info.url;
        t.classList.remove('is-blob-loading');
        t.dataset.blobState = 'ready';
      }).catch(function(){
        t.dataset.blobState = 'error';
        t.classList.remove('is-blob-loading');
        t.classList.add('is-blob-error');
        t.alt = '云端图片加载失败（点击重试）';
      });
    });
    var thumbs = root.querySelectorAll('img.art-thumb[data-thumb-sha]');
    Array.prototype.forEach.call(thumbs, function(t){
      if(t.dataset.blobState === 'loading' || t.dataset.blobState === 'ready') return;
      var sha = t.dataset.thumbSha;
      t.dataset.blobState = 'loading';
      fetchBlobInfo(sha).then(function(info){
        t.src = info.url;
        t.dataset.blobState = 'ready';
      }).catch(function(){ t.dataset.blobState = 'error'; });
    });
  }

  function showMain(){
    $('loginView').hidden = true; $('mainView').hidden = false;
    $('accountBadge').textContent = '';
    // 支持 #/artifacts 深链与刷新保持：这里只同步视图与 hash，产物数据交给随后的 loadAll 加载，避免重复请求
    var initialView = window.location.hash === '#/artifacts' ? 'artifacts' : 'sessions';
    setMainView(initialView, { push:false, silent:true });
    loadAll();
  }
  function loadAll(){
    Promise.all([apiFetch('/cloud/v1/me'), apiFetch('/cloud/v1/stats')]).then(function(r){
      $('accountBadge').textContent = '账号：' + r[0].accountId + (r[0].label ? ' · ' + r[0].label : '');
      renderStats(r[1].stats);
      loadSessions(true);
      if(state.view === 'artifacts') loadArtifacts();
    }).catch(function(e){
      if(String(e.message).indexOf('令牌') >= 0 || String(e.message).indexOf('401') >= 0){ logout(); return; }
      $('statsStrip').textContent = '连接失败：' + e.message;
    });
  }
  function renderStats(s){
    var artPart = (typeof s.artifacts === 'number' ? ' · ' + s.artifacts + ' 个产物' : '') +
      (s.blobBytes ? '（附件占用 ' + fmtBytes(s.blobBytes) + '）' : '');
    $('statsStrip').textContent = '云端已归档 ' + s.sessions + ' 个会话 · ' + s.messages + ' 条消息 · 来自 ' + s.devices + ' 台设备' + artPart + ' · 最近同步 ' + (s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString() : '—') + '（源设备离线也可阅读）';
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
      var artBadge = s.artifactCount > 0 ? '<span class="badge accent">' + s.artifactCount + ' 产物</span>' : '';
      return '<button class="session-item' + (state.activeKey===k ? ' active':'') + '" data-key="' + esc(k) + '" data-did="' + esc(s.deviceId) + '" data-oid="' + esc(s.originId) + '" type="button">' +
        '<div class="si-top"><span class="si-title">' + (s.pinned?'📌 ':'') + esc(s.title) + '</span><span class="si-time">' + fmtTime(s.updatedAt) + '</span></div>' +
        '<div class="si-preview">' + esc(s.preview || '（无摘要）') + '</div>' +
        '<div class="si-meta"><span class="badge accent">' + esc(s.agentType) + '</span><span class="badge">' + esc(s.deviceName || '本机') + '</span><span class="badge">' + s.messageCount + ' 条</span>' + artBadge + '</div>' +
      '</button>';
    }).join('');
  }

  var TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  function artExtText(it){
    if(it.kind === 'image') return '';
    var m = /\.([a-z0-9]{1,5})$/i.exec(it.name || '');
    if(m) return '.' + m[1].toLowerCase();
    if(it.kind === 'markdown') return '.md';
    if(it.kind === 'code') return '.code';
    return '文件';
  }
  function artExtClass(it){
    var ext = artExtText(it);
    if(ext === '.pdf') return ' is-pdf';
    if(it.kind === 'code') return ' is-code';
    if(it.kind === 'other') return ' is-other';
    return '';
  }
  function renderArtCard(it, showSessionLink){
    var isImg = it.kind === 'image';
    var media = isImg
      ? '<button class="art-thumb-btn" data-art-preview="1" data-sha="' + esc(it.sha256) + '" data-kind="image" data-name="' + esc(it.name) + '" type="button" title="点击大图预览（可左右切换）"><img class="art-thumb" data-thumb-sha="' + esc(it.sha256) + '" src="' + TRANSPARENT_PX + '" alt="' + esc(it.name) + '"></button>'
      : '<div class="art-ext-wrap"><span class="art-ext' + artExtClass(it) + '">' + esc(artExtText(it)) + '</span></div>';
    var sessLink = showSessionLink
      ? '<button class="art-sess-link" data-art-jump="1" data-did="' + esc(it.deviceId) + '" data-oid="' + esc(it.originId) + '" type="button" title="打开所属会话">来自：' + esc(it.sessionTitle || '会话') + ' ↗</button>'
      : '';
    return '<div class="art-card" data-art-card="1" data-sha="' + esc(it.sha256) + '" data-kind="' + esc(it.kind) + '" data-name="' + esc(it.name) + '" data-mime="' + esc(it.mime || '') + '">' +
      media +
      '<div class="art-body">' +
        '<div class="art-name" title="' + esc(it.name) + '">' + esc(it.name) + '</div>' +
        '<div class="art-meta"><span>' + fmtBytes(it.size) + '</span><span>' + fmtTime(it.updatedAt) + '</span></div>' +
        sessLink +
        '<div class="art-ops">' +
          '<button class="art-mini-btn primary" data-art-preview="1" data-sha="' + esc(it.sha256) + '" data-kind="' + esc(it.kind) + '" data-name="' + esc(it.name) + '" data-mime="' + esc(it.mime || '') + '" type="button">预览</button>' +
          '<button class="art-mini-btn" data-art-download="1" data-sha="' + esc(it.sha256) + '" data-name="' + esc(it.name) + '" type="button">下载</button>' +
        '</div>' +
      '</div></div>';
  }

  function openSession(deviceId, originId, opts){
    opts = opts || {};
    var silent = Boolean(opts.silent);
    var key = deviceId + ':' + originId;
    var prevInput = $('webSendInput');
    var savedDraft = prevInput && state.activeKey === key ? prevInput.value : '';
    var prevPane = $('detailPane');
    var prevScroll = prevPane ? prevPane.scrollTop : 0;
    state.activeKey = key;
    renderSessions();
    if(!silent || $('detailPane').querySelector('.error-text') || !state.activeSession || state.activeSession.deviceId !== deviceId || state.activeSession.originId !== originId){
      if(!silent) $('detailPane').innerHTML = '<div class="empty-detail">正在从云端加载消息…</div>';
    }
    var msgUrl = '/cloud/v1/messages?deviceId=' + encodeURIComponent(deviceId) + '&originId=' + encodeURIComponent(originId) + '&fromSeq=0&limit=1000';
    var artUrl = '/cloud/v1/artifacts?deviceId=' + encodeURIComponent(deviceId) + '&originId=' + encodeURIComponent(originId) + '&limit=200';
    Promise.all([
      apiFetch(msgUrl),
      apiFetch(artUrl).catch(function(){ return { artifacts: [] }; })
    ]).then(function(results){
      if(state.activeKey !== key) return; // 防串会话
      var r = results[0];
      var sessionArts = (results[1] && results[1].artifacts) || [];
      var s = r.session;
      var msgs = r.messages || [];
      var head = '<div class="detail-head"><h2>' + esc(s.title) + '</h2>' +
        '<div class="detail-meta"><span>来源设备：' + esc(s.deviceName || s.deviceId) + '</span><span>类型：' + esc(s.agentType) + '</span><span>共 ' + msgs.length + ' 条</span><span>更新：' + fmtTime(s.updatedAt) + '</span></div>' +
        (s.cwd ? '<div class="detail-meta">原工作目录：<code>' + esc(s.cwd) + '</code></div>' : '') +
        '<div class="detail-actions"><button id="downloadMdBtn" class="ghost-btn" type="button">下载 Markdown 副本</button><button id="copyResumeBtn" class="ghost-btn" type="button">复制恢复上下文包</button></div></div>';
      var sessArtHtml = '';
      if(sessionArts.length){
        sessArtHtml = '<details class="sess-art-box" open><summary><span>会话产物（已上传云端）</span><span class="badge accent">' + sessionArts.length + ' 个</span><span class="muted small" style="margin-left:0">图片与文件已存服务器，离线也能查看</span></summary><div class="art-grid sess-art-grid">' +
          sessionArts.map(function(it){ return renderArtCard(it, false); }).join('') + '</div></details>';
      }
      var banner = '<div class="notice-bar">历史记录与已上传产物均保存在云端，当前展示不依赖源电脑在线。若要在本台电脑的 Codex / 如意中带着上下文继续干活，请在目标机桌面端 Compere 的「Agent 会话 → 云端同步」中点击「在此设备恢复」。</div>';
      var bodyHtml = msgs.map(function(m){
        var timeStr = (m.meta && m.meta.timeApprox) ? '' : fmtTime(m.at);
        var content = typeof m.html === 'string' ? m.html : ('<p>' + esc(m.body) + '</p>');
        var gallery = [];
        var imgsMeta = (m.meta && Array.isArray(m.meta.images)) ? m.meta.images : [];
        imgsMeta.forEach(function(im){
          var u = im && im.src ? String(im.src) : '';
          var altName = (im && im.name) ? String(im.name) : '图片附件';
          var mBlob = /^cloud-blob:([a-f0-9]{64})$/.exec(u);
          if(mBlob){
            if(content.indexOf('data-blob-sha="' + mBlob[1] + '"') !== -1) return;
            gallery.push('<img class="md-img md-blob-img is-blob-loading" data-blob-sha="' + mBlob[1] + '" src="' + TRANSPARENT_PX + '" alt="' + esc(altName) + '" loading="lazy" referrerpolicy="no-referrer">');
            return;
          }
          if(!/^https:\/\//i.test(u)) return;
          // 若正文已内嵌同一张图片则不重复显示
          if(content.indexOf(u) !== -1) return;
          gallery.push('<img class="md-img" alt="' + esc(altName) + '" loading="lazy" referrerpolicy="no-referrer" src="' + esc(u) + '">');
        });
        var galHtml = gallery.length ? '<div class="md-gallery">' + gallery.join('') + '</div>' : '';
        var kindCls = m.kind === 'handoff' ? ' kind-handoff' : (m.kind === 'receipt' ? ' kind-receipt' : '');
        var roleLabel = m.role === 'user' ? '我' : '智能体';
        if(m.kind === 'handoff') roleLabel += ' · 交接';
        else if(m.kind === 'receipt') roleLabel += ' · 回执';
        return '<div class="bubble-row ' + (m.role==='user'?'user':'assistant') + kindCls + '"><div class="bubble"><div class="bubble-meta"><span>' + roleLabel + '</span><span>' + timeStr + '</span></div><div class="bubble-body md-body">' + content + galHtml + '</div></div></div>';
      }).join('');
      state.activeSession = s;
      $('detailPane').innerHTML = head + sessArtHtml + banner + bodyHtml + composerHtml(s);
      var newInput = $('webSendInput');
      if(newInput && savedDraft) newInput.value = savedDraft;
      if(silent) $('detailPane').scrollTop = prevScroll;
      hydrateBlobs($('detailPane'));
      onSessionRendered(s);
      $('downloadMdBtn').addEventListener('click', function(){
        var md = '# ' + s.title + '\n\n> 导出自 Compere 云端会话库 · 来源设备 ' + (s.deviceName||'') + ' · 类型 ' + s.agentType + '\n\n' + msgs.map(function(m){ return (m.role==='user'?'## 我':'## 智能体') + '\n\n' + m.body + '\n'; }).join('\n');
        var blob = new Blob([md], { type:'text/markdown;charset=utf-8' });
        var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = (s.title || 'session').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) + '.md';
        document.body.appendChild(a); a.click(); setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 500);
      });
      $('copyResumeBtn').addEventListener('click', function(){
        var recent = msgs.slice(-16);
        var text = '【来自云端历史会话的交接上下文】\n会话：' + s.title + '（原类型 ' + s.agentType + '）\n原工作目录：' + (s.cwd || '未知') + '\n以下是历史对话记录，请理解上下文后等待我的下一步指令：\n\n' +
          recent.map(function(m){ return (m.role==='user' ? '用户' : '助手') + '：\n' + m.body.slice(0, 3000); }).join('\n\n');
        navigator.clipboard.writeText(text.slice(0, 18000)).then(function(){ $('copyResumeBtn').textContent = '已复制，可直接粘贴给智能体'; }).catch(function(){ $('copyResumeBtn').textContent = '复制失败，请下载 Markdown'; });
      });
    }).catch(function(e){ $('detailPane').innerHTML = '<div class="error-text">' + esc(e.message) + '</div>'; });
  }

  // 产物库：按项目目录 cwd 分组
  function cwdShortName(cwd){
    if(!cwd) return '';
    var parts = String(cwd).split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || cwd;
  }
  function setMainView(view, opts){
    opts = opts || {};
    state.view = view === 'artifacts' ? 'artifacts' : 'sessions';
    var isArt = state.view === 'artifacts';
    $('workspaceGrid').hidden = isArt;
    $('artifactsView').hidden = !isArt;
    $('topTitle').textContent = isArt ? '云端产物库' : '云端会话库';
    $('artifactsBtn').textContent = isArt ? '返回会话库' : '产物库';
    $('artifactsBtn').classList.toggle('is-on', isArt);
    // 切换主视图时关闭图片灯箱/产物预览弹窗并复位产物滚动，避免全屏遮罩盖住返回入口
    try { closeLightbox(); } catch(e) {}
    try { closeArtifactModal(); } catch(e) {}
    var artViewEl = $('artifactsView');
    if(artViewEl) artViewEl.scrollTop = 0;
    if(isArt && !opts.silent) loadArtifacts();
    var hash = isArt ? '#/artifacts' : '#/sessions';
    if(opts.push !== false && window.location.hash !== hash){
      try { window.history.pushState({ view: state.view }, '', hash); } catch(e) {}
    }
  }
  var ART_PAGE_SIZE = 300;
  var ART_MAX_ITEMS = 5000;
  // 服务端单页硬上限 300；循环 offset 拉全量，保证 Tab 计数与项目覆盖不被截断
  function fetchAllArtifacts(){
    var kind = artState.kind, query = artState.query;
    var all = [];
    var offset = 0;
    var total = 0;
    function nextPage(){
      var qs = 'limit=' + ART_PAGE_SIZE + '&offset=' + offset + '&kind=' + encodeURIComponent(kind) + '&query=' + encodeURIComponent(query);
      return apiFetch('/cloud/v1/artifacts?' + qs).then(function(r){
        var rows = (r && r.artifacts) || [];
        total = Number(r && r.total) || 0;
        all = mergeArtifactRows(all, rows);
        offset += rows.length;
        if(rows.length && offset < total && all.length < ART_MAX_ITEMS) return nextPage();
        return { items: all, total: total };
      });
    }
    return nextPage();
  }
  function loadArtifacts(){
    var seq = ++artState.reqSeq;
    $('artGroups').innerHTML = '<p class="muted">正在加载云端产物…</p>';
    return fetchAllArtifacts().then(function(res){
      if(seq !== artState.reqSeq) return; // 搜索 / 筛选快速切换时丢弃过期响应
      artState.items = res.items;
      artState.total = res.total;
      renderArtifactGroups();
    }).catch(function(e){
      if(seq !== artState.reqSeq) return;
      $('artGroups').innerHTML = '<p class="error-text">' + esc(e.message) + '</p>';
    });
  }
  function artActiveGroupKey(groups){
    var wanted = artState.activeGroup;
    if(wanted === '__all__') return '__all__';
    if(wanted && groups.some(function(g){ return g.key === wanted; })) return wanted;
    // 首次进入默认「全部项目」折叠总览（最新一组默认展开）；筛选 / 搜索后原项目无结果也回退总览
    return '__all__';
  }
  function artGroupHeadInner(g){
    var timeHtml = g.maxAt ? '<span class="art-group-time muted small" title="最近更新">' + esc(fmtTime(g.maxAt)) + '</span>' : '';
    return '<div><div class="art-group-name"><span class="art-folder" aria-hidden="true">📁</span><span class="art-group-title-text">' + esc(g.title) + '</span></div>' +
      (g.cwd ? '<div class="art-group-cwd" title="' + esc(g.cwd) + '">' + esc(g.cwd) + '</div>' : '<div class="art-group-cwd">未关联工作目录，按来源会话分组</div>') + '</div>' +
      '<div class="art-group-meta"><span class="badge accent">' + g.items.length + ' 个产物</span> <span class="badge">' + g.sessionCount + ' 个会话</span>' + timeHtml + '</div>';
  }
  function renderArtGroupSection(g, open, collapsible){
    var grid = '<div class="art-grid">' + g.items.map(function(it){ return renderArtCard(it, true); }).join('') + '</div>';
    if(collapsible){
      return '<details class="art-group art-group-fold"' + (open ? ' open' : '') + '><summary class="art-group-head">' + artGroupHeadInner(g) + '</summary>' + grid + '</details>';
    }
    return '<section class="art-group art-group-single"><div class="art-group-head">' + artGroupHeadInner(g) + '</div>' + grid + '</section>';
  }
  function renderArtifactTabs(groups, activeKey){
    var tabs = [{ key: '__all__', label: '全部项目', count: artState.items.length, title: '按项目折叠浏览全部产物' }]
      .concat(groups.map(function(g){ return { key: g.key, label: g.title, count: g.items.length, title: g.cwd || g.title }; }));
    $('artTabs').innerHTML = tabs.map(function(t){
      return '<button type="button" role="tab" aria-selected="' + (t.key === activeKey ? 'true' : 'false') + '" class="art-tab' + (t.key === activeKey ? ' active' : '') + '" data-group="' + esc(t.key) + '" title="' + esc(t.title || t.label) + '">' +
        '<span class="art-tab-name">' + esc(t.label) + '</span><span class="art-tab-count">' + t.count + '</span></button>';
    }).join('');
  }
  function renderArtifactGroups(){
    var items = artState.items;
    var tabsEl = $('artTabs');
    if(!items.length){
      tabsEl.hidden = true;
      tabsEl.innerHTML = '';
      $('artGroups').innerHTML = '<div class="empty-detail" style="margin-top:48px">暂未找到云端产物。<br><span style="font-size:12px">桌面端自动同步每轮会回补已上传的图片与文档；升级桌面端并开启云端自动同步后，稍候点「刷新云端」即可看到。</span></div>';
      return;
    }
    var groups = buildArtifactGroups(items);
    var activeKey = artActiveGroupKey(groups);
    artState.activeGroup = activeKey;
    tabsEl.hidden = false;
    renderArtifactTabs(groups, activeKey);
    var hint = artState.total > items.length ? '<p class="muted" style="text-align:center">仅显示前 ' + items.length + ' 个产物，可用搜索或类型筛选缩小范围（共 ' + artState.total + ' 个）。</p>' : '';
    if(activeKey === '__all__'){
      // 全部项目：折叠面板，最近更新的一组默认展开，避免所有项目纵向堆成超长列表
      $('artGroups').innerHTML = groups.map(function(g, i){ return renderArtGroupSection(g, i === 0, true); }).join('') + hint;
    } else {
      var current = groups.filter(function(g){ return g.key === activeKey; })[0] || groups[0];
      $('artGroups').innerHTML = renderArtGroupSection(current, true, false) + hint;
    }
    hydrateBlobs($('artifactsView'));
  }

  function downloadBlob(sha, name){
    return fetchBlobInfo(sha).then(function(info){
      var a = document.createElement('a');
      a.href = info.url;
      a.download = safeFileName(name);
      document.body.appendChild(a); a.click();
      setTimeout(function(){ a.remove(); }, 500);
    }).catch(function(e){ alert('下载失败：' + e.message); });
  }

  function closeArtifactModal(){
    var m = $('artModal');
    if(m && m.parentNode) m.parentNode.removeChild(m);
  }
  function openArtifactModal(title, kind, sha, mime){
    closeArtifactModal();
    var wrap = document.createElement('div');
    wrap.className = 'md-art-modal'; wrap.id = 'artModal';
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');
    var card = document.createElement('div'); card.className = 'md-art-modal-card';
    var head = document.createElement('div'); head.className = 'md-art-modal-head';
    head.innerHTML = '<div class="md-art-modal-title">' + esc(title || '产物预览') + '</div><div class="md-art-modal-ops">' +
      '<button type="button" class="ghost-btn" data-modal-download="1">下载文件</button>' +
      '<button type="button" class="ghost-btn" data-modal-close="1">关闭 ✕</button></div>';
    var body = document.createElement('div'); body.className = 'md-art-modal-body';
    body.innerHTML = '<p class="muted">正在加载内容…</p>';
    card.appendChild(head); card.appendChild(body); wrap.appendChild(card);
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function(ev){
      if(ev.target === wrap || (ev.target.closest && ev.target.closest('[data-modal-close]'))) closeArtifactModal();
      if(ev.target.closest && ev.target.closest('[data-modal-download]')) downloadBlob(sha, title);
    });
    apiFetch('/cloud/v1/artifact-preview?sha=' + encodeURIComponent(sha)).then(function(r){
      if(!document.body.contains(body)) return;
      if(r.kind === 'markdown' && typeof r.html === 'string'){
        body.innerHTML = '<div class="bubble-body md-body art-preview-md">' + r.html + '</div>' + (r.truncated ? '<p class="muted">内容较大，仅预览前 2MB，完整内容请点击下载。</p>' : '');
        hydrateBlobs(body);
      } else if(r.kind === 'text'){
        body.innerHTML = '<pre class="art-preview-pre">' + esc(r.text || '') + '</pre>' + (r.truncated ? '<p class="muted">内容较大，仅预览前 2MB，完整内容请点击下载。</p>' : '');
      } else {
        var ops = '<button type="button" class="primary-btn" style="width:auto;padding:10px 18px" data-modal-download="1">下载 ' + esc(title) + '</button>';
        if((r.mime || mime || '').indexOf('application/pdf') === 0){
          ops += '<span class="muted" id="pdfOpenState">正在准备浏览器 PDF 预览…</span>';
          fetchBlobInfo(sha).then(function(info){
            var el = $('pdfOpenState');
            if(!el) return;
            var a = document.createElement('a');
            a.className = 'link-inline'; a.href = info.url; a.target = '_blank'; a.rel = 'noopener';
            a.textContent = '在新标签页预览 PDF ↗';
            el.parentNode.replaceChild(a, el);
          }).catch(function(){});
        }
        body.innerHTML = '<div class="md-art-empty"><div style="font-size:44px">📄</div><div><strong>' + esc(title) + '</strong></div><div class="muted small" style="margin-left:0">' + fmtBytes(r.size || 0) + ' · ' + esc(r.mime || '') + '</div><div style="display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap">' + ops + '</div></div>';
      }
    }).catch(function(e){
      if(document.body.contains(body)) body.innerHTML = '<p class="error-text">加载失败：' + esc(e.message) + '</p>';
    });
  }

  // 新灯箱：默认 fit-to-screen（大图完整显示不裁切、小图不强行放大），左右切换 + 键盘 + 缩放平移
  var lb = { items: [], index: 0, nw: 0, nh: 0, scale: 1, fit: true, tx: 0, ty: 0, seq: 0, dragging: false, dragX: 0, dragY: 0, sx: 0, sy: 0 };
  function closeLightbox(){
    var lbEl = document.querySelector('.md-lightbox');
    if(lbEl && lbEl.parentNode) lbEl.parentNode.removeChild(lbEl);
    lb.seq += 1;
  }
  function lbStageSize(){
    var el = document.querySelector('.md-lightbox .md-lb-stage');
    var w = el ? el.clientWidth : window.innerWidth;
    var h = el ? el.clientHeight : window.innerHeight;
    return { w: Math.max(160, w), h: Math.max(160, h) };
  }
  function computeFitScale(){
    if(!lb.nw || !lb.nh) return 1;
    var st = lbStageSize();
    // 两侧导航预留空间与上下工具栏预留空间；默认不超过 100% 原始像素，绝不默认放大
    var availW = Math.max(120, st.w - (lb.items.length > 1 ? 150 : 60));
    var availH = Math.max(120, st.h - 160);
    return Math.min(availW / lb.nw, availH / lb.nh, 1);
  }
  function applyLbTransform(){
    var wrap = document.querySelector('.md-lightbox');
    if(!wrap) return;
    var img = wrap.querySelector('.md-lb-img');
    if(!img || !lb.nw) return;
    img.style.width = Math.max(1, Math.round(lb.nw * lb.scale)) + 'px';
    img.style.height = Math.max(1, Math.round(lb.nh * lb.scale)) + 'px';
    img.style.transform = 'translate(calc(-50% + ' + Math.round(lb.tx) + 'px), calc(-50% + ' + Math.round(lb.ty) + 'px))';
    var counter = wrap.querySelector('.md-lb-counter');
    if(counter) counter.textContent = (lb.index + 1) + ' / ' + lb.items.length;
    var nameEl = wrap.querySelector('.md-lb-name');
    if(nameEl) nameEl.textContent = (lb.items[lb.index] && lb.items[lb.index].alt) || '';
    var zoomBtn = wrap.querySelector('[data-lb-act="actual"]');
    if(zoomBtn) zoomBtn.textContent = lb.fit ? '原尺寸 100%' : Math.round(lb.scale * 100) + '%';
  }
  function lbResolveItemSrc(item){
    if(!item) return Promise.reject(new Error('无图片'));
    if(item.sha) return fetchBlobInfo(item.sha).then(function(info){ return info.url; });
    if(item.src && /^(?:https:|blob:|data:image\/)/i.test(item.src)) return Promise.resolve(item.src);
    return Promise.reject(new Error('图片地址不可用'));
  }
  function preloadLbNeighbors(){
    var n = lb.items.length;
    if(n < 2) return;
    [1, -1].forEach(function(d){
      var idx = (lb.index + d + n) % n;
      var it = lb.items[idx];
      if(!it) return;
      if(it.sha){ fetchBlobInfo(it.sha).catch(function(){}); }
      else if(it.src){ var pre = new Image(); pre.src = it.src; }
    });
  }
  function showLbIndex(idx){
    if(!lb.items.length) return;
    var n = lb.items.length;
    lb.index = ((idx % n) + n) % n;
    var cur = lb.seq + 1; lb.seq = cur;
    var wrap = document.querySelector('.md-lightbox');
    if(!wrap) return;
    var img = wrap.querySelector('.md-lb-img');
    var hint = wrap.querySelector('.md-lb-hint');
    lb.fit = true; lb.tx = 0; lb.ty = 0; lb.nw = 0; lb.nh = 0;
    lbResolveItemSrc(lb.items[lb.index]).then(function(url){
      if(cur !== lb.seq || !img) return;
      img.onload = function(){
        if(cur !== lb.seq) return;
        lb.nw = img.naturalWidth || 800;
        lb.nh = img.naturalHeight || 600;
        lb.scale = computeFitScale();
        lb.fit = true; lb.tx = 0; lb.ty = 0;
        if(hint) hint.textContent = Math.round(lb.scale * 100) + '% · ' + lb.nw + '×' + lb.nh + ' · 滚轮缩放 · 拖动平移';
        applyLbTransform();
        preloadLbNeighbors();
      };
      img.onerror = function(){
        if(cur !== lb.seq) return;
        if(hint) hint.textContent = '图片加载失败，按 ← → 切换其它图片';
      };
      img.src = url;
    }).catch(function(){
      if(hint && cur === lb.seq) hint.textContent = '图片加载失败，按 ← → 切换其它图片';
    });
  }
  function lbZoomBy(factor){
    if(!lb.nw) return;
    if(lb.fit){ lb.scale = computeFitScale(); lb.fit = false; }
    lb.scale = Math.max(0.05, Math.min(8, lb.scale * factor));
    lb.tx = 0; lb.ty = 0;
    var hint = document.querySelector('.md-lb-hint');
    if(hint) hint.textContent = Math.round(lb.scale * 100) + '%（相对原尺寸）';
    applyLbTransform();
  }
  function openLightboxItems(items, startIndex){
    if(!items || !items.length) return;
    closeLightbox();
    closeArtifactModal();
    lb.items = items;
    lb.index = Math.max(0, startIndex || 0);

    var wrap = document.createElement('div');
    wrap.className = 'md-lightbox';
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');

    var top = document.createElement('div'); top.className = 'md-lb-top';
    top.innerHTML = '<div class="md-lb-info"><span class="md-lb-counter">1 / ' + items.length + '</span><span class="md-lb-name"></span></div>' +
      '<div class="md-lb-tools">' +
      '<button type="button" class="md-lb-btn" data-lb-act="zoom-out" title="缩小">−</button>' +
      '<button type="button" class="md-lb-btn" data-lb-act="fit" title="完整适应窗口">适应窗口</button>' +
      '<button type="button" class="md-lb-btn" data-lb-act="actual" title="100% 原始像素">原尺寸 100%</button>' +
      '<button type="button" class="md-lb-btn" data-lb-act="zoom-in" title="放大">＋</button>' +
      '<button type="button" class="md-lb-btn" data-lb-act="download" title="下载图片">下载</button>' +
      '<button type="button" class="md-lb-btn" data-lb-act="close" title="关闭（Esc）">关闭 ✕</button></div>';

    var stage = document.createElement('div'); stage.className = 'md-lb-stage';
    var img = document.createElement('img'); img.className = 'md-lb-img'; img.alt = ''; img.referrerPolicy = 'no-referrer';
    stage.appendChild(img);

    wrap.appendChild(stage);
    wrap.appendChild(top);
    if(items.length > 1){
      var prev = document.createElement('button'); prev.type = 'button'; prev.className = 'md-lb-nav md-lb-prev'; prev.dataset.lbAct = 'prev'; prev.setAttribute('aria-label', '上一张'); prev.innerHTML = '‹';
      var next = document.createElement('button'); next.type = 'button'; next.className = 'md-lb-nav md-lb-next'; next.dataset.lbAct = 'next'; next.setAttribute('aria-label', '下一张'); next.innerHTML = '›';
      wrap.appendChild(prev); wrap.appendChild(next);
    }
    var bottom = document.createElement('div'); bottom.className = 'md-lb-bottom';
    bottom.innerHTML = '<span class="md-lb-hint">正在加载图片…</span>' + (items.length > 1 ? ' · ← → 切换图片（共 ' + items.length + ' 张）' : '');
    wrap.appendChild(bottom);

    wrap.addEventListener('click', function(ev){
      var btn = ev.target.closest ? ev.target.closest('[data-lb-act]') : null;
      if(btn){
        var act = btn.dataset.lbAct;
        if(act === 'close') closeLightbox();
        else if(act === 'prev') showLbIndex(lb.index - 1);
        else if(act === 'next') showLbIndex(lb.index + 1);
        else if(act === 'zoom-in') lbZoomBy(1.25);
        else if(act === 'zoom-out') lbZoomBy(1 / 1.25);
        else if(act === 'fit') { lb.fit = true; lb.scale = computeFitScale(); lb.tx = 0; lb.ty = 0; var h = wrap.querySelector('.md-lb-hint'); if(h) h.textContent = '已完整适应窗口（不放大）'; applyLbTransform(); }
        else if(act === 'actual') { if(!lb.nw) return; lb.fit = false; lb.scale = 1; lb.tx = 0; lb.ty = 0; var h2 = wrap.querySelector('.md-lb-hint'); if(h2) h2.textContent = '原尺寸 100%（可拖动查看局部，点适应窗口还原）'; applyLbTransform(); }
        else if(act === 'download'){
          var it = lb.items[lb.index];
          if(it && it.sha) downloadBlob(it.sha, it.alt || 'image.png');
          else if(it && it.src){ var a = document.createElement('a'); a.href = it.src; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
        }
        return;
      }
      if(ev.target === stage) closeLightbox();
    });

    img.addEventListener('dblclick', function(ev){
      ev.stopPropagation();
      if(!lb.nw) return;
      if(lb.fit){ lb.fit = false; lb.scale = Math.min(1, 1); lb.tx = 0; lb.ty = 0; }
      else { lb.fit = true; lb.scale = computeFitScale(); lb.tx = 0; lb.ty = 0; }
      applyLbTransform();
    });
    img.addEventListener('dragstart', function(ev){ ev.preventDefault(); });
    img.addEventListener('pointerdown', function(ev){
      if(ev.button !== 0) return;
      lb.dragging = true; lb.dragX = ev.clientX; lb.dragY = ev.clientY; lb.sx = lb.tx; lb.sy = lb.ty;
      stage.classList.add('is-dragging');
      try { img.setPointerCapture(ev.pointerId); } catch(e){}
      ev.preventDefault();
    });
    img.addEventListener('pointermove', function(ev){
      if(!lb.dragging) return;
      lb.tx = lb.sx + (ev.clientX - lb.dragX);
      lb.ty = lb.sy + (ev.clientY - lb.dragY);
      applyLbTransform();
    });
    var endDrag = function(ev){
      if(!lb.dragging) return;
      lb.dragging = false; stage.classList.remove('is-dragging');
      try { img.releasePointerCapture(ev.pointerId); } catch(e){}
    };
    img.addEventListener('pointerup', endDrag);
    img.addEventListener('pointercancel', endDrag);
    stage.addEventListener('wheel', function(ev){
      ev.preventDefault();
      lbZoomBy(ev.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });

    document.body.appendChild(wrap);
    showLbIndex(lb.index);
  }

  function openMessageLightbox(targetImg){
    var all = Array.prototype.slice.call(document.querySelectorAll('#detailPane img.md-img'));
    var items = [];
    var seen = {};
    var startIdx = 0;
    all.forEach(function(im){
      if(im === targetImg && im.classList.contains('is-blob-error') && im.dataset.blobState === 'error'){
        im.dataset.blobState = ''; im.classList.add('is-blob-loading'); hydrateBlobs($('detailPane'));
      }
      var sha = im.dataset.blobSha || '';
      var src = sha ? '' : (im.currentSrc || im.src || '');
      var key = sha ? ('sha:' + sha) : ('src:' + src);
      if(!key || key === 'src:' || seen[key]) return;
      seen[key] = true;
      if(im === targetImg) startIdx = items.length;
      items.push({ sha: sha, src: src, alt: im.alt || '图片' });
    });
    if(!items.length){
      var sha0 = targetImg.dataset.blobSha || '';
      items.push({ sha: sha0, src: sha0 ? '' : (targetImg.currentSrc || targetImg.src), alt: targetImg.alt || '图片' });
      startIdx = 0;
    }
    openLightboxItems(items, startIdx);
  }

  function openArtCardLightbox(btnEl){
    var card = btnEl.closest ? btnEl.closest('.art-card') : null;
    var grid = card ? card.closest('.art-grid') : document;
    var cards = grid.querySelectorAll('.art-card[data-kind="image"]');
    var items = [];
    var startIdx = 0;
    Array.prototype.forEach.call(cards, function(c){
      if(c === card || (card && c.querySelector('[data-art-preview]') === btnEl)) startIdx = items.length;
      var nm = c.querySelector('.art-name');
      items.push({ sha: c.dataset.sha, src: '', alt: (nm ? nm.textContent : c.dataset.name) || '图片' });
    });
    if(!items.length){
      items.push({ sha: btnEl.dataset.sha, src: '', alt: btnEl.dataset.name || '图片' });
      startIdx = 0;
    }
    openLightboxItems(items, startIdx);
  }

  // 全局事件委托：产物预览/下载/跳转会话、正文附件芯片与图片（覆盖 detailPane、产物库与预览弹窗）
  document.addEventListener('click', function(ev){
    var t = ev.target;
    if(!t || !t.closest) return;
    var artLink = t.closest('.md-art-link[data-blob-sha]');
    if(artLink){
      openArtifactModal(artLink.textContent.replace(/^附件/, '').trim() || '云端附件', 'file', artLink.dataset.blobSha, '');
      return;
    }
    var dlBtn = t.closest('[data-art-download]');
    if(dlBtn){ downloadBlob(dlBtn.dataset.sha, dlBtn.dataset.name); return; }
    var pvBtn = t.closest('[data-art-preview]');
    if(pvBtn){
      if(pvBtn.dataset.kind === 'image') openArtCardLightbox(pvBtn);
      else openArtifactModal(pvBtn.dataset.name || '产物预览', pvBtn.dataset.kind || 'file', pvBtn.dataset.sha, pvBtn.dataset.mime || '');
      return;
    }
    var jumpBtn = t.closest('[data-art-jump]');
    if(jumpBtn){
      setMainView('sessions');
      openSession(jumpBtn.dataset.did, jumpBtn.dataset.oid);
    }
  });

  function fallbackCopyText(text){
    try {
      var ta = document.createElement('textarea');
      ta.style.position = 'fixed'; ta.style.opacity = '0'; ta.style.pointerEvents = 'none';
      ta.value = text;
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch(e){ return false; }
  }
  $('detailPane').addEventListener('click', function(ev){
    var copyBtn = ev.target.closest ? ev.target.closest('.md-copy-btn') : null;
    if(copyBtn){
      var box = copyBtn.closest('.md-code');
      var codeEl = box ? box.querySelector('pre code') : null;
      var text = codeEl ? (codeEl.textContent || '') : '';
      var doneOk = function(){ copyBtn.textContent = '已复制 ✓'; setTimeout(function(){ copyBtn.textContent = '复制代码'; }, 1500); };
      var doneFail = function(){ copyBtn.textContent = '复制失败'; setTimeout(function(){ copyBtn.textContent = '复制代码'; }, 1500); };
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(text).then(doneOk, function(){ if(fallbackCopyText(text)) doneOk(); else doneFail(); });
      } else if(fallbackCopyText(text)){ doneOk(); } else { doneFail(); }
      return;
    }
    var img = ev.target.closest ? ev.target.closest('img.md-img') : null;
    if(img) openMessageLightbox(img);
  });
  // 外链图片失效时优雅降级为可点击原图的占位块，避免裂图图标
  $('detailPane').addEventListener('error', function(ev){
    var t = ev.target;
    if(t && t.tagName === 'IMG' && t.parentNode && !t.dataset.mdFallback && !t.classList.contains('md-blob-img')){
      t.dataset.mdFallback = '1';
      var a = document.createElement('a');
      a.className = 'md-img-fallback';
      a.href = t.src; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow';
      a.textContent = '图片暂时无法加载（点击尝试打开原图）';
      t.parentNode.replaceChild(a, t);
    }
  }, true);

  function toggleArtifactsView(){ setMainView(state.view === 'artifacts' ? 'sessions' : 'artifacts'); }
  $('artifactsBtn').addEventListener('click', toggleArtifactsView);
  $('artBackBtn').addEventListener('click', function(){ setMainView('sessions'); });
  // 浏览器前进/后退与外部 hash 变化同步视图；pushState 本身不触发 hashchange，不会形成循环
  window.addEventListener('hashchange', function(){
    var want = window.location.hash === '#/artifacts' ? 'artifacts' : 'sessions';
    if(want !== state.view) setMainView(want, { push:false });
  });
  $('artTabs').addEventListener('click', function(ev){
    var b = ev.target.closest('button[data-group]'); if(!b) return;
    artState.activeGroup = b.dataset.group || '__all__';
    renderArtifactGroups();
    var artScroll = $('artifactsView'); if(artScroll) artScroll.scrollTop = 0;
  });
  $('artKindFilters').addEventListener('click', function(ev){
    var b = ev.target.closest('button[data-kind]'); if(!b) return;
    Array.prototype.forEach.call($('artKindFilters').children, function(c){ c.classList.remove('active'); });
    b.classList.add('active'); artState.kind = b.dataset.kind; loadArtifacts();
  });
  $('artSearchInput').addEventListener('input', function(){
    clearTimeout(artState.timer);
    artState.timer = setTimeout(function(){ artState.query = $('artSearchInput').value.trim(); loadArtifacts(); }, 250);
  });

  window.addEventListener('resize', function(){
    if(document.querySelector('.md-lightbox') && lb.fit && lb.nw){
      lb.scale = computeFitScale(); applyLbTransform();
    }
  });
  document.addEventListener('keydown', function(ev){
    if(document.querySelector('.md-lightbox')){
      if(ev.key === 'Escape'){ closeLightbox(); ev.preventDefault(); }
      else if(ev.key === 'ArrowLeft'){ showLbIndex(lb.index - 1); ev.preventDefault(); }
      else if(ev.key === 'ArrowRight'){ showLbIndex(lb.index + 1); ev.preventDefault(); }
      else if(ev.key === '+' || ev.key === '='){ lbZoomBy(1.25); ev.preventDefault(); }
      else if(ev.key === '-'){ lbZoomBy(1 / 1.25); ev.preventDefault(); }
      else if(ev.key === '0'){ lb.fit = true; lb.scale = computeFitScale(); lb.tx = 0; lb.ty = 0; applyLbTransform(); ev.preventDefault(); }
      return;
    }
    if(ev.key === 'Escape'){ closeArtifactModal(); return; }
    if(ev.key === 'Enter' && ev.target && ev.target.closest && ev.target.closest('.md-art-link')){ ev.target.click(); ev.preventDefault(); }
  });

  // ==================== 网页发消息：云端任务队列 + 目标机 Hub 认领执行 ====================
  function composerHtml(s){
    var readonly = s.agentType === 'workbuddy';
    var head = '<div class="web-send-bar"><div class="web-send-card">' +
      '<div class="web-send-head"><strong>发送消息到该会话</strong><span>目标设备：' + esc(s.deviceName || s.deviceId) + ' · 由该电脑桌面 Hub 自动接收执行（离线时云端排队）</span></div>' +
      '<div id="webTaskList" class="web-task-box"></div>';
    if(readonly){
      return head + '<textarea class="web-send-input" disabled placeholder="WorkBuddy 仅支持只读同步，不支持直接对话。可在桌面端用 @ 智能体交接把任务派发给 Codex/豆包/如意。"></textarea>' +
        '<div class="web-send-foot"><span class="web-send-status">只读类型不可直接发送</span></div></div></div>';
    }
    return head +
      '<textarea id="webSendInput" class="web-send-input" rows="2" placeholder="输入要发给「' + esc(s.title) + '」的消息…（Enter 发送，Shift+Enter 换行）"></textarea>' +
      '<div class="web-send-foot"><span id="webSendStatus" class="web-send-status">发送后进入云端队列；目标电脑会话正忙时会自动稍后重试，回复完成后自动刷新显示</span>' +
      '<button id="webSendBtn" class="web-send-btn" data-web-send="1" type="button">发送</button></div></div></div>';
  }

  function onSessionRendered(s){
    startSendPolling();
    renderWebTasks();
    if(s) seedWebTasksOnce(s);
  }

  function taskInCurrentSession(t, s){
    return t && s && t.deviceId === s.deviceId && t.originId === s.originId;
  }

  function renderWebTasks(){
    var box = $('webTaskList');
    var s = state.activeSession;
    if(!box || !s) return;
    var list = Object.keys(sendState.tasks).map(function(k){ return sendState.tasks[k]; })
      .filter(function(t){ return taskInCurrentSession(t, s) && !sendState.dismissed[t.id]; })
      .sort(function(a, b){ return a.createdAt - b.createdAt; });
    box.innerHTML = list.map(function(t){
      var stLabel = t.status === 'running' ? '正在目标电脑执行…' : (t.status === 'failed' ? '执行失败' : '云端排队中');
      var extra = '';
      if(t.status === 'queued' && Date.now() - t.createdAt > 12000){
        extra = '<div class="web-task-result">目标电脑暂未接收：若桌面 Hub 不在线，消息会安全保存在云端，电脑上线后自动投递。</div>';
      }
      if(t.status === 'failed'){
        extra = '<div class="web-task-result">原因：' + esc(t.error || '未知错误') + '</div>' +
          '<div class="acct-actions"><button class="acct-btn" type="button" data-task-retry="' + esc(t.id) + '">重新发送</button>' +
          '<button class="acct-btn" type="button" data-task-dismiss="' + esc(t.id) + '">忽略</button></div>';
      }
      return '<div class="web-task-card' + (t.status === 'failed' ? ' is-failed' : '') + '" data-task-card="' + esc(t.id) + '">' +
        '<div class="web-task-meta"><span>' + stLabel + '</span><span>' + fmtTime(t.createdAt) + ' · ' + esc(t.status) + '</span></div>' +
        '<div class="web-task-body">' + esc(t.body) + '</div>' + extra + '</div>';
    }).join('');
  }

  function seedWebTasksOnce(s){
    if(!s) return;
    var key = s.deviceId + ':' + s.originId;
    if(sendState.seededFor === key) return;
    sendState.seededFor = key;
    pollWebTasks(true);
  }

  function startSendPolling(){
    if(sendState.timer) { clearInterval(sendState.timer); sendState.timer = null; }
    if(!token) return;
    sendState.timer = setInterval(function(){ pollWebTasks(false); }, 2500);
  }

  function stopSendPolling(){
    if(sendState.timer) { clearInterval(sendState.timer); sendState.timer = null; }
    sendState.seededFor = '';
  }

  function pollWebTasks(isSeed){
    if(!token || !state.activeSession || state.view !== 'sessions') return Promise.resolve();
    var s = state.activeSession;
    var url = '/cloud/v1/send-tasks?deviceId=' + encodeURIComponent(s.deviceId) + '&originId=' + encodeURIComponent(s.originId) + '&limit=25';
    return apiFetch(url).then(function(r){
      if(state.activeSession !== s) return;
      var tasks = r.tasks || [];
      var needRefresh = false;
      tasks.forEach(function(t){
        if(!taskInCurrentSession(t, s)) return;
        if(t.status === 'queued' || t.status === 'running'){
          sendState.tasks[t.id] = t;
          delete sendState.completedHandled[t.id];
          return;
        }
        if(t.status === 'completed'){
          delete sendState.tasks[t.id];
          // 只对本次会话加载后新完成的任务自动刷新消息，避免刚打开旧会话就重复拉取
          if(!isSeed && !sendState.completedHandled[t.id]){
            sendState.completedHandled[t.id] = true;
            needRefresh = true;
          }
          return;
        }
        if(t.status === 'failed' && !sendState.dismissed[t.id]){
          // 初次进入只展示 10 分钟内的新失败，轮询中展示本次任务失败
          if(!isSeed || Date.now() - Number(t.finishedAt || t.createdAt) < 10 * 60 * 1000) sendState.tasks[t.id] = t;
        }
      });
      renderWebTasks();
      if(needRefresh) openSession(s.deviceId, s.originId, { silent: true });
    }).catch(function(){ /* 网络抖动时静默，下一轮自动重试 */ });
  }

  function newClientMsgId(){
    if(window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'web-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12);
  }

  function sendWebMessage(retryBody){
    if(sendState.sending) return;
    var s = state.activeSession;
    var input = $('webSendInput');
    if(!s) return;
    var body = typeof retryBody === 'string' ? retryBody : (input ? input.value.trim() : '');
    if(!body) { var st = $('webSendStatus'); if(st) st.textContent = '请先输入消息内容'; return; }
    sendState.sending = true;
    var btn = $('webSendBtn');
    if(btn) btn.disabled = true;
    var statusEl = $('webSendStatus');
    if(statusEl) statusEl.textContent = '正在提交到云端队列…';
    apiFetch('/cloud/v1/send', { method: 'POST', json: { deviceId: s.deviceId, originId: s.originId, body: body, clientMsgId: newClientMsgId() } }).then(function(r){
      sendState.sending = false;
      if(btn) btn.disabled = false;
      if(input && typeof retryBody !== 'string') input.value = '';
      if(r && r.task) { sendState.tasks[r.task.id] = r.task; delete sendState.dismissed[r.task.id]; }
      if(statusEl) statusEl.textContent = '已提交到云端队列，等待目标电脑 Hub 认领执行（完成后会自动刷新对话）';
      renderWebTasks();
      setTimeout(function(){ pollWebTasks(false); }, 800);
    }).catch(function(e){
      sendState.sending = false;
      if(btn) btn.disabled = false;
      if(input && typeof retryBody !== 'string' && !input.value) input.value = body;
      if(statusEl) statusEl.textContent = '发送失败：' + (e.message || '网络错误');
    });
  }

  // ==================== 账号与多用户管理弹窗 ====================
  function closeAccountsModal(){
    var m = $('accountModal');
    if(m) m.hidden = true;
  }
  function openAccountsModal(){
    $('accountModal').hidden = false;
    acctUi.message = '';
    loadAccountsData();
  }
  function loadAccountsData(){
    Promise.all([apiFetch('/cloud/v1/me'), apiFetch('/cloud/v1/accounts')]).then(function(r){
      state.me = r[0];
      acctUi.accounts = r[1].accounts || [];
      acctUi.adminExists = r[1].adminExists !== false;
      renderAccountsModal();
    }).catch(function(e){
      $('accountModalBody').innerHTML = '<p class="error-text">' + esc(e.message) + '</p>';
    });
  }
  function renderAccountsModal(){
    var me = state.me || { accountId: '', role: 'user' };
    var isAdmin = me.role === 'admin';
    var html = '<div class="acct-section">' +
      '<h3>当前登录身份</h3>' +
      '<p class="muted small" style="margin-left:0">数据账号：<code>' + esc(me.accountId) + '</code>' +
      (me.username ? ' · 登录名：<code>' + esc(me.username) + '</code>' : ' · 通过访问令牌登录') +
      ' · 角色：' + (isAdmin ? '管理员（admin）' : '普通成员（user）') + '</p>' +
      '<div class="acct-grid">' +
        '<label class="field"><span>原密码</span><input id="oldPwdInput" type="password" autocomplete="current-password" placeholder="当前登录密码"></label>' +
        '<label class="field"><span>新密码（8~128 位）</span><input id="newPwdInput" type="password" autocomplete="new-password" placeholder="修改后旧密码失效"></label>' +
      '</div>' +
      '<div class="acct-actions"><button class="acct-btn" type="button" data-acc-act="change-my-pwd">修改我的密码</button></div>' +
    '</div>';

    if(!acctUi.adminExists){
      html += '<div class="acct-section">' +
        '<h3>初始化首个管理员</h3>' +
        '<p class="muted">当前系统还没有管理员账号。设置后将绑定到当前数据账号（<code>' + esc(me.accountId) + '</code>），已有云端会话与产物数据保持不变，之后可在下方创建成员账号。</p>' +
        '<div class="acct-grid">' +
          '<label class="field"><span>管理员用户名</span><input id="bsUserInput" type="text" placeholder="例如 admin 或你的姓名拼音"></label>' +
          '<label class="field"><span>管理员密码</span><input id="bsPwdInput" type="password" placeholder="至少 8 位，建议强密码"></label>' +
          '<label class="field"><span>显示名称（可选）</span><input id="bsDisplayInput" type="text" placeholder="例如 小徐"></label>' +
        '</div>' +
        '<div class="acct-actions"><button class="acct-btn primary" type="button" data-acc-act="bootstrap-admin">设为管理员</button></div>' +
      '</div>';
    }

    if(isAdmin){
      html += '<div class="acct-section">' +
        '<h3>新建成员账号</h3>' +
        '<p class="muted">每个成员使用独立数据账号（默认与用户名相同），只能看到自己推送或同步给自己的会话、产物和消息；如要让新电脑共用你的数据，请让它沿用原令牌或在桌面端绑定相同账号。</p>' +
        '<div class="acct-grid">' +
          '<label class="field"><span>登录用户名</span><input id="newAccUser" type="text" placeholder="2~64 位字母/数字/_.@-" autocomplete="off"></label>' +
          '<label class="field"><span>初始密码</span><input id="newAccPwd" type="password" placeholder="至少 8 位" autocomplete="new-password"></label>' +
          '<label class="field"><span>显示名称</span><input id="newAccName" type="text" placeholder="可选"></label>' +
          '<label class="field"><span>角色</span><select id="newAccRole"><option value="user">普通成员（独立数据空间）</option><option value="admin">管理员</option></select></label>' +
        '</div>' +
        '<div class="acct-actions"><button class="acct-btn primary" type="button" data-acc-act="create-account">创建账号</button></div>' +
      '</div>';

      html += '<div class="acct-section"><h3>账号列表（' + acctUi.accounts.length + '）</h3>' +
        '<div class="acct-table-wrap"><table class="acct-table"><thead><tr><th>用户名 / 名称</th><th>数据账号 accountId</th><th>角色</th><th>状态</th><th>最近登录</th><th>操作</th></tr></thead><tbody>' +
        acctUi.accounts.map(function(a){
          var isSelf = a.accountId === me.accountId;
          var ops = '';
          if(a.username){
            ops = '<button class="acct-btn" type="button" data-acc-act="open-reset" data-acc="' + esc(a.accountId) + '">重置密码</button>' +
              (isSelf ? '' : '<button class="acct-btn" type="button" data-acc-act="toggle-status" data-acc="' + esc(a.accountId) + '" data-status="' + esc(a.status) + '">' + (a.status === 'active' ? '停用' : '启用') + '</button>' +
              '<button class="acct-btn" type="button" data-acc-act="toggle-role" data-acc="' + esc(a.accountId) + '" data-role="' + esc(a.role) + '">' + (a.role === 'admin' ? '降为成员' : '设为管理员') + '</button>');
          }
          var rowHtml = '<tr><td><strong>' + esc(a.username || '(仅令牌)') + '</strong>' + (a.displayName ? '<br><span class="muted">' + esc(a.displayName) + '</span>' : '') + '</td>' +
            '<td><code>' + esc(a.accountId) + '</code></td>' +
            '<td><span class="acct-badge' + (a.role === 'admin' ? ' is-admin' : '') + '">' + esc(a.role) + '</span></td>' +
            '<td><span class="acct-badge' + (a.status !== 'active' ? ' is-off' : '') + '">' + (a.status === 'active' ? '正常' : '已停用') + '</span></td>' +
            '<td>' + (a.lastLoginAt ? fmtTime(a.lastLoginAt) : '—') + '</td>' +
            '<td><div class="acct-inline-ops">' + (ops || '<span class="muted">旧令牌账号</span>') + '</div></td></tr>';
          if(acctUi.resetFor === a.accountId){
            rowHtml += '<tr class="acct-row-form"><td colspan="6"><div class="acct-grid"><label class="field" style="margin:0"><span>为 ' + esc(a.username) + ' 设置新密码（默认同时吊销其旧令牌）</span><input id="resetPwdInlineInput" type="password" placeholder="新密码至少 8 位"></label></div>' +
              '<div class="acct-actions"><button class="acct-btn primary" type="button" data-acc-act="confirm-reset" data-acc="' + esc(a.accountId) + '">确认重置</button>' +
              '<button class="acct-btn" type="button" data-acc-act="cancel-reset">取消</button></div></td></tr>';
          }
          return rowHtml;
        }).join('') + '</tbody></table></div></div>';
    }
    html += '<p id="acctMsg" class="acct-msg muted">' + esc(acctUi.message) + '</p>';
    $('accountModalBody').innerHTML = html;
  }

  function acctErr(e){
    acctUi.message = (e && e.message) ? e.message : '操作失败';
    var m = $('acctMsg');
    if(m){ m.textContent = acctUi.message; m.classList.add('error-text'); }
  }

  function handleAccountAction(act, btnEl){
    if(act === 'change-my-pwd'){
      var op = $('oldPwdInput') ? $('oldPwdInput').value : '';
      var np = $('newPwdInput') ? $('newPwdInput').value : '';
      apiFetch('/cloud/v1/accounts/password', { method: 'POST', json: { oldPassword: op, newPassword: np } }).then(function(){
        acctUi.message = '密码已修改成功'; loadAccountsData();
      }).catch(acctErr);
      return;
    }
    if(act === 'bootstrap-admin'){
      apiFetch('/cloud/v1/accounts/bootstrap', { method: 'POST', json: {
        username: $('bsUserInput') ? $('bsUserInput').value.trim() : '',
        password: $('bsPwdInput') ? $('bsPwdInput').value : '',
        displayName: $('bsDisplayInput') ? $('bsDisplayInput').value.trim() : '',
      } }).then(function(){
        acctUi.message = '管理员初始化成功！请重新用账号密码登录或继续使用当前令牌';
        return loadAccountsData();
      }).then(function(){ loadAll(); }).catch(acctErr);
      return;
    }
    if(act === 'create-account'){
      apiFetch('/cloud/v1/accounts', { method: 'POST', json: {
        username: $('newAccUser') ? $('newAccUser').value.trim() : '',
        password: $('newAccPwd') ? $('newAccPwd').value : '',
        displayName: $('newAccName') ? $('newAccName').value.trim() : '',
        role: $('newAccRole') ? $('newAccRole').value : 'user',
      } }).then(function(){
        acctUi.message = '成员账号已创建'; loadAccountsData();
      }).catch(acctErr);
      return;
    }
    if(act === 'open-reset'){
      acctUi.resetFor = btnEl.dataset.acc; renderAccountsModal(); return;
    }
    if(act === 'cancel-reset'){
      acctUi.resetFor = ''; renderAccountsModal(); return;
    }
    if(act === 'confirm-reset'){
      apiFetch('/cloud/v1/accounts/update', { method: 'POST', json: {
        targetAccountId: btnEl.dataset.acc, action: 'reset-password',
        newPassword: $('resetPwdInlineInput') ? $('resetPwdInlineInput').value : '',
      } }).then(function(){
        acctUi.resetFor = ''; acctUi.message = '密码已重置'; loadAccountsData();
      }).catch(acctErr);
      return;
    }
    if(act === 'toggle-status'){
      var nextStatus = btnEl.dataset.status === 'active' ? 'disabled' : 'active';
      apiFetch('/cloud/v1/accounts/update', { method: 'POST', json: { targetAccountId: btnEl.dataset.acc, status: nextStatus, revokeTokens: nextStatus === 'disabled' } }).then(function(){
        acctUi.message = nextStatus === 'disabled' ? '已停用该账号并吊销其令牌' : '已重新启用该账号'; loadAccountsData();
      }).catch(acctErr);
      return;
    }
    if(act === 'toggle-role'){
      apiFetch('/cloud/v1/accounts/update', { method: 'POST', json: { targetAccountId: btnEl.dataset.acc, role: btnEl.dataset.role === 'admin' ? 'user' : 'admin' } }).then(function(){
        acctUi.message = '角色已更新'; loadAccountsData();
      }).catch(acctErr);
    }
  }

  function switchLoginTab(mode){
    loginMode = mode === 'token' ? 'token' : 'password';
    $('loginTabPassword').classList.toggle('active', loginMode === 'password');
    $('loginTabToken').classList.toggle('active', loginMode === 'token');
    $('loginPasswordPane').hidden = loginMode !== 'password';
    $('loginTokenPane').hidden = loginMode !== 'token';
    $('loginError').textContent = '';
  }

  function doPasswordLogin(){
    $('loginError').textContent = '';
    baseUrl = $('serverUrlInput').value.trim().replace(/\/+$/, '');
    var u = $('loginUsername').value.trim();
    var p = $('loginPassword').value;
    if(!u || !p){ $('loginError').textContent = '请输入用户名和密码'; return; }
    $('loginBtn').disabled = true;
    apiFetch('/cloud/v1/auth/login', { method: 'POST', noAuth: true, json: { username: u, password: p, deviceLabel: '网页端登录' } }).then(function(res){
      token = res.token;
      if($('rememberTokenCheck').checked) localStorage.setItem(TOKEN_KEY, token); else sessionStorage.setItem(TOKEN_KEY, token);
      try { sessionStorage.setItem('ah_cloud_base', baseUrl); } catch(e) {}
      $('loginPassword').value = '';
      $('loginBtn').disabled = false;
      clearBlobCache();
      showMain();
    }).catch(function(e){
      $('loginBtn').disabled = false;
      $('loginError').textContent = e.message || '登录失败';
    });
  }

  function logout(){
    stopSendPolling();
    sendState.tasks = {};
    state.activeSession = null;
    closeAccountsModal();
    closeLightbox(); closeArtifactModal(); clearBlobCache();
    token = '';
    sessionStorage.removeItem(TOKEN_KEY); localStorage.removeItem(TOKEN_KEY);
    $('mainView').hidden = true; $('loginView').hidden = false;
  }
  $('loginTabPassword').addEventListener('click', function(){ switchLoginTab('password'); });
  $('loginTabToken').addEventListener('click', function(){ switchLoginTab('token'); });
  $('loginPassword').addEventListener('keydown', function(ev){ if(ev.key === 'Enter'){ ev.preventDefault(); doPasswordLogin(); } });
  $('loginUsername').addEventListener('keydown', function(ev){ if(ev.key === 'Enter'){ ev.preventDefault(); doPasswordLogin(); } });
  $('accountsBtn').addEventListener('click', openAccountsModal);
  $('closeAccountModalBtn').addEventListener('click', closeAccountsModal);
  $('accountModal').addEventListener('click', function(ev){ if(ev.target === $('accountModal')) closeAccountsModal(); });
  $('accountModalBody').addEventListener('click', function(ev){
    var b = ev.target.closest ? ev.target.closest('[data-acc-act]') : null;
    if(b) handleAccountAction(b.dataset.accAct, b);
  });
  if(!token) switchLoginTab('password');

  $('detailPane').addEventListener('click', function(ev){
    var t = ev.target;
    if(!t || !t.closest) return;
    var sendBtn = t.closest('[data-web-send]');
    if(sendBtn){ sendWebMessage(); return; }
    var retryBtn = t.closest('[data-task-retry]');
    if(retryBtn){
      var rt = sendState.tasks[retryBtn.dataset.taskRetry];
      sendState.dismissed[retryBtn.dataset.taskRetry] = true;
      if(rt) sendWebMessage(rt.body);
      return;
    }
    var disBtn = t.closest('[data-task-dismiss]');
    if(disBtn){ sendState.dismissed[disBtn.dataset.taskDismiss] = true; renderWebTasks(); return; }
  });
  $('detailPane').addEventListener('keydown', function(ev){
    var inp = ev.target;
    if(inp && inp.id === 'webSendInput' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229){
      ev.preventDefault(); sendWebMessage();
    }
  });
  document.addEventListener('keydown', function(ev){
    if(ev.key === 'Escape' && !$('accountModal').hidden) closeAccountsModal();
  });

  $('loginBtn').addEventListener('click', function(){
    if(loginMode === 'password'){ doPasswordLogin(); return; }
    $('loginError').textContent = '';
    baseUrl = $('serverUrlInput').value.trim().replace(/\/+$/, '');
    var t = $('tokenInput').value.trim() || token;
    if(!t){ $('loginError').textContent = '请输入账号访问令牌'; return; }
    var prev = token; token = t;
    $('loginBtn').disabled = true;
    apiFetch('/cloud/v1/me').then(function(me){
      if($('rememberTokenCheck').checked) localStorage.setItem(TOKEN_KEY, token); else sessionStorage.setItem(TOKEN_KEY, token);
      try { sessionStorage.setItem('ah_cloud_base', baseUrl); } catch(e) {}
      $('tokenInput').value = '';
      $('loginBtn').disabled = false;
      clearBlobCache();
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
})();
