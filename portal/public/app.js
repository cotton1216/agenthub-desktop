/* 项目门户前端：History API path 路由 + 多项目配置化渲染（无外部框架依赖，支持纯静态 nginx 托管） */
(function () {
  const BASE = window.__PORTAL_BASE__ || '/';
  const manifest = window.PORTAL_PROJECT_MANIFEST || [];
  const loadedProjects = window.PORTAL_PROJECTS || {};
  const loadPromises = {};

  function asset(rel) { return BASE + String(rel || '').replace(/^\.\//, '').replace(/^\//, ''); }

  function routeUrl(to, slug) {
    if (!to) return BASE;
    if (/^https?:\/\//i.test(to)) return to;
    let clean = to.replace(/^\/+/, '');
    if (clean === '') return BASE;
    if (slug && !clean.startsWith(slug + '/') && clean !== slug) clean = slug + '/' + clean;
    return BASE + clean;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function loadProject(slug) {
    if (loadedProjects[slug]) return Promise.resolve(loadedProjects[slug]);
    const meta = manifest.find(m => m.slug === slug);
    if (!meta) return Promise.resolve(null);
    if (loadPromises[slug]) return loadPromises[slug];
    loadPromises[slug] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = asset('projects/' + slug + '.js');
      s.onload = () => {
        const data = (window.PORTAL_PROJECTS || {})[slug] || null;
        resolve(data);
      };
      s.onerror = () => { delete loadPromises[slug]; reject(new Error('项目数据加载失败')); };
      document.head.appendChild(s);
    });
    return loadPromises[slug];
  }

  function currentRelPath() {
    let p = decodeURIComponent(window.location.pathname || '/');
    if (p === BASE.slice(0, -1)) return '';
    if (p.indexOf(BASE) === 0) p = p.slice(BASE.length);
    else if (BASE !== '/' && p.indexOf('/portal/') === 0) p = p.slice('/portal/'.length);
    return p.replace(/^\/+|\/+$/g, '');
  }

  function navigate(url) {
    const u = new URL(url, window.location.origin);
    history.pushState({}, '', u.pathname + u.search);
    document.getElementById('topNav').classList.remove('open');
    render();
  }

  function iconSvg(name) {
    if (name === 'shield') return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 7.8-8 9-4.6-1.2-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>';
  }

  function badgesHtml(list) {
    return '<div class="badge-row">' + (list || []).map(b => `<span class="badge ${esc(b.type || '')}">${esc(b.text)}</span>`).join('') + '</div>';
  }

  function faqHtml(faqs) {
    return '<div class="faq-list">' + (faqs || []).map((f, i) => `
      <details class="faq-item" ${i === 0 ? 'open' : ''}>
        <summary>${esc(f.q)}</summary>
        <div class="faq-body"><p>${esc(f.a)}</p></div>
      </details>`).join('') + '</div>';
  }

  function blocksHtml(blocks) {
    return (blocks || []).map(b => {
      switch (b.type) {
        case 'p': return `<p>${esc(b.text)}</p>`;
        case 'h3': return `<h3>${esc(b.text)}</h3>`;
        case 'list': return `<ul>${b.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`;
        case 'callout': return `<div class="callout ${esc(b.tone || 'info')}"><b>${esc(b.title)}</b><span>${esc(b.text)}</span></div>`;
        case 'steps':
          return '<div class="step-list">' + b.items.map((it, idx) => `
            <div class="step-item">
              <div class="step-num">${idx + 1}</div>
              <div><h4>${esc(it.title)}</h4><p>${esc(it.desc)}</p></div>
            </div>`).join('') + '</div>';
        case 'code':
          return `<div class="code-block"><div class="code-head"><span>${esc(b.lang || 'shell')}</span><button class="copy-btn" data-copy="${esc(b.text)}">复制</button></div><pre><code>${esc(b.text)}</code></pre></div>`;
        case 'table':
          return `<div class="doc-table-wrap"><table class="doc-table"><thead><tr>${b.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        case 'linkbox':
          return `<p><a class="btn btn-primary" href="${esc(b.href)}" target="_blank" rel="noopener">${esc(b.text)} ↗</a></p>`;
        default: return '';
      }
    }).join('');
  }

  /* ---------- 顶栏导航 ---------- */
  function renderChrome(rel, activeSlug) {
    const parts = rel ? rel.split('/') : [];
    let navHtml = `<a href="${BASE}" data-link class="${!parts.length ? 'active' : ''}">门户首页</a>`;
    manifest.forEach(m => {
      navHtml += `<a href="${routeUrl(m.slug)}" data-link class="${activeSlug === m.slug ? 'active' : ''}">${esc(m.name)}</a>`;
    });
    document.getElementById('topNav').innerHTML = navHtml;

    let actions = '';
    if (activeSlug) {
      actions = `<a class="btn btn-ghost" href="${routeUrl('guide', activeSlug)}" data-link>使用说明</a>`;
      if (activeSlug === 'agenthub') {
        actions = `<a class="btn btn-ghost" href="${routeUrl('', activeSlug + '/releases')}" data-link>更新记录</a>
          <a class="btn btn-primary" href="https://ah-relay.kfxh.work/dl/AgentHub-Native-1.3.2.apk" target="_blank" rel="noopener">下载 App</a>`;
      }
    } else {
      actions = `<a class="btn btn-primary" href="${BASE}" data-link>浏览全部项目</a>`;
    }
    document.getElementById('headerActions').innerHTML = actions;
  }

  /* ---------- 页面视图 ---------- */
  function viewHome() {
    document.title = '项目门户 · 产品介绍与使用指南';
    const cards = manifest.map(m => `
      <article class="project-card">
        <div class="project-card-hero">
          <img class="app-icon" src="${asset(m.icon)}" alt="${esc(m.name)} 图标" />
          <div>
            <h3>${esc(m.name)}</h3>
            <p>${esc(m.tagline)}</p>
            ${badgesHtml(m.badges)}
          </div>
        </div>
        <div class="project-card-body">
          <p style="margin:0;color:var(--ink-2)">${esc(m.summary)}</p>
          <div class="project-links">
            <a class="btn btn-primary" href="${routeUrl(m.slug)}" data-link>查看项目介绍</a>
            <a class="btn btn-ghost" href="${routeUrl('guide', m.slug)}" data-link>使用说明书</a>
            <a class="btn btn-ghost" href="${routeUrl('releases', m.slug)}" data-link>版本记录</a>
          </div>
        </div>
      </article>`).join('');

    return `
      <section class="portal-hero">
        <div class="container">
          <span class="eyebrow">✦ 多项目统一门户 · Path 路由</span>
          <h1>一站式产品说明与使用手册门户</h1>
          <p class="lead">这里集中展示各个自研项目的产品介绍、安装下载、使用说明与版本更新。选择下方项目即可直达详情与手册，支持手机与电脑直接访问。</p>
        </div>
      </section>
      <section class="portal-projects">
        <div class="container">
          <div class="section-head">
            <div><h2>全部项目</h2><p>共 ${manifest.length} 个项目已收录 · 后续新项目按路径持续扩展</p></div>
          </div>
          ${cards}
          <div class="roadmap-placeholder">
            <span style="font-size:22px">🧩</span>
            <div><b>后续更多项目的使用说明将放在同一门户下</b><br/>通过标准路径路由扩展（例如 /portal/&lt;项目名&gt;/guide），新增项目只需补充一份项目数据文件并登记即可上线。</div>
          </div>
        </div>
      </section>`;
  }

  function viewProjectIntro(p) {
    document.title = `${p.name} · 项目介绍 - 项目门户`;
    return `
      <section class="project-hero">
        <div class="container">
          <div class="breadcrumb"><a href="${BASE}" data-link>门户首页</a><span>/</span><span>${esc(p.name)}</span></div>
          <div class="project-hero-inner">
            <div>
              <div class="hero-title-row">
                <img src="${asset(manifestIcon(p.slug))}" alt="${esc(p.name)}" />
                <h1>${esc(p.name)}</h1>
              </div>
              <p class="hero-slogan">${esc(p.hero.slogan)}</p>
              <p class="hero-desc">${esc(p.hero.desc)}</p>
              ${badgesHtml(p.hero.badges)}
              <div class="hero-ctas">
                ${p.hero.ctas.map(c => c.to
                  ? `<a class="btn btn-${esc(c.style)}" href="${routeUrl(c.to, p.slug)}" data-link>${esc(c.text)}</a>`
                  : `<a class="btn btn-${esc(c.style)}" href="${esc(c.href)}" target="_blank" rel="noopener">${esc(c.text)} ↗</a>`).join('')}
              </div>
            </div>
            <div class="hero-banner"><img src="${asset(p.hero.banner)}" alt="${esc(p.name)} 主视觉" data-lightbox="${asset(p.hero.banner)}" data-caption="${esc(p.name)} 主视觉概览" /></div>
          </div>
        </div>
      </section>

      <div class="container" style="padding-top:28px">
        ${projectTabs(p.slug, 'intro')}
      </div>

      <section class="section" id="features">
        <div class="container">
          <div class="section-head">
            <div><h2>核心能力</h2><p>桌面与移动端协同，覆盖多智能体管理、直聊、交接与移动办公场景</p></div>
          </div>
          <div class="feature-grid">
            ${p.features.map(f => `
              <div class="feature-card">
                <div class="feature-icon">${f.icon ? `<img src="${asset(f.icon.startsWith('assets/') || f.icon.startsWith('http') ? f.icon : 'assets/' + f.icon)}" alt="" />` : iconSvg(f.glyph)}</div>
                <h3>${esc(f.title)}</h3>
                <p>${esc(f.desc)}</p>
              </div>`).join('')}
          </div>
        </div>
      </section>

      <section class="section" id="screenshots">
        <div class="container">
          <div class="section-head">
            <div><h2>界面实拍</h2><p>桌面与原生手机端真实运行截图（点击任意图片可全屏放大查看）</p></div>
          </div>
          <div class="gallery-switch" id="gallerySwitch">
            ${p.galleries.map((g, i) => `<button data-gallery="${i}" class="${i === 0 ? 'active' : ''}">${esc(g.label)}</button>`).join('')}
          </div>
          ${p.galleries.map((g, gi) => `
            <div class="shot-grid cols-2" data-gallery-panel="${gi}" style="${gi === 0 ? '' : 'display:none'}">
              ${g.items.map(it => `
                <div class="shot-card">
                  <h4>${esc(it.title)}</h4>
                  <p class="shot-sub">${esc(it.sub)}</p>
                  <div class="shot-img" data-lightbox="${asset(it.src)}" data-caption="${esc(it.title + ' · ' + it.sub)}">
                    <img src="${asset(it.src)}" alt="${esc(it.title)}" loading="lazy" />
                  </div>
                </div>`).join('')}
            </div>`).join('')}
        </div>
      </section>

      <section class="section" id="download">
        <div class="container">
          <div class="section-head">
            <div><h2>下载与安装</h2><p>公网安装包直接下载，更新日志与历史版本可在「更新记录」查看</p></div>
          </div>
          <div class="download-grid">
            ${p.downloads.map(d => `
              <div class="download-card ${d.featured ? 'featured' : ''}">
                <div class="download-head"><h3>${esc(d.platform)}</h3><span class="badge ${d.featured ? 'green' : 'blue'}">${esc(d.badge)}</span></div>
                <p>${esc(d.desc)}</p>
                <div style="display:flex;gap:10px;flex-wrap:wrap">
                  <a class="btn ${d.featured ? 'btn-primary' : 'btn-ghost'}" href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.linkLabel)} ↗</a>
                  ${d.sha256 ? `<button class="btn btn-ghost" data-copy="${esc(d.sha256)}">复制 SHA-256</button>` : ''}
                </div>
              </div>`).join('')}
          </div>
        </div>
      </section>

      <section class="section" id="faq" style="padding-bottom:60px">
        <div class="container">
          <div class="section-head">
            <div><h2>常见问题</h2><p>关于本地扫描、云端同步、隐私边界与更新渠道的解答</p></div>
          </div>
          ${faqHtml(p.faq)}
        </div>
      </section>`;
  }

  function manifestIcon(slug) {
    const m = manifest.find(x => x.slug === slug);
    return m ? m.icon : 'assets/icon.png';
  }

  function projectTabs(slug, active) {
    const tabs = [
      { key: 'intro', label: '项目介绍', to: slug },
      { key: 'guide', label: '使用说明', to: slug + '/guide' },
      { key: 'releases', label: '更新记录', to: slug + '/releases' },
    ];
    return `<div class="tabs-bar">${tabs.map(t => `<a class="tab-btn ${active === t.key ? 'active' : ''}" href="${routeUrl(t.to)}" data-link>${t.label}</a>`).join('')}</div>`;
  }

  function viewGuide(p) {
    document.title = `${p.name} 使用说明 · 项目门户`;
    const sections = p.guide.map(s => {
      const body = (s.blocks && s.blocks.length ? blocksHtml(s.blocks) : '') + (s.faqRef ? faqHtml(p.faq) : '');
      return `<section class="doc-section" id="${esc(s.id)}"><h2>${esc(s.title)}</h2>${body}</section>`;
    }).join('');
    return `
      <div class="page-banner">
        <div class="container">
          <div class="breadcrumb"><a href="${BASE}" data-link>门户首页</a><span>/</span><a href="${routeUrl(p.slug)}" data-link>${esc(p.name)}</a><span>/</span><span>使用说明</span></div>
          <h1>${esc(p.name)} 使用说明书</h1>
          <p>安装、配对、同步逻辑、日常使用与常见问题 · 适配手机与电脑阅读</p>
        </div>
      </div>
      <div class="container" style="padding-top:24px">${projectTabs(p.slug, 'guide')}</div>
      <div class="container docs-layout" style="padding-top:4px">
        <aside class="docs-sidebar" id="docsSidebar">
          <div class="docs-sidebar-title">本页目录</div>
          ${p.guide.map((s, i) => `<a href="#${esc(s.id)}" data-anchor="${esc(s.id)}" class="${i === 0 ? 'active' : ''}">${esc(s.title)}</a>`).join('')}
        </aside>
        <div class="doc-content">${sections}</div>
      </div>`;
  }

  function viewReleases(p) {
    document.title = `${p.name} 更新记录 · 项目门户`;
    return `
      <div class="page-banner">
        <div class="container">
          <div class="breadcrumb"><a href="${BASE}" data-link>门户首页</a><span>/</span><a href="${routeUrl(p.slug)}" data-link>${esc(p.name)}</a><span>/</span><span>更新记录</span></div>
          <h1>${esc(p.name)} 版本更新记录</h1>
          <p>记录每次版本的核心变化与改进 · 最新版本：${esc(p.releases[0] ? p.releases[0].version : '')}</p>
        </div>
      </div>
      <div class="container" style="padding-top:24px">${projectTabs(p.slug, 'releases')}</div>
      <div class="container" style="max-width:920px;padding-bottom:60px">
        <div class="timeline">
          ${p.releases.map(r => `
            <div class="timeline-item">
              <div class="timeline-dot"></div>
              <div class="timeline-card">
                <div class="timeline-head">
                  <h3>${esc(r.version)} <span class="badge ${esc(r.type || 'blue')}">${esc(r.tag)}</span></h3>
                  <span class="timeline-date">${esc(r.date)}</span>
                </div>
                <p style="font-weight:600;margin:0 0 8px">${esc(r.title)}</p>
                <ul style="margin:0;padding-left:20px;color:var(--ink-2)">${r.items.map(i => `<li style="margin-bottom:5px">${esc(i)}</li>`).join('')}</ul>
              </div>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function view404(rel) {
    document.title = '页面未找到 · 项目门户';
    return `<div class="empty-state"><div style="font-size:44px;margin-bottom:8px">🧭</div><h2>没有找到这个路径</h2><p>路径「/${esc(rel)}」暂未收录对应的项目或页面。</p><a class="btn btn-primary" href="${BASE}" data-link>返回门户首页</a></div>`;
  }

  /* ---------- 主渲染入口 ---------- */
  async function render() {
    const rel = currentRelPath();
    const parts = rel ? rel.split('/') : [];
    const app = document.getElementById('app');
    const slug = parts[0] || '';
    const sub = parts[1] || '';
    const meta = slug ? manifest.find(m => m.slug === slug) : null;
    renderChrome(rel, meta ? slug : null);
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (!slug) { app.innerHTML = viewHome(); return; }
    if (!meta || parts.length > 2) { app.innerHTML = view404(rel); return; }

    app.innerHTML = '<div class="loading-state">正在加载项目内容…</div>';
    let project;
    try { project = await loadProject(slug); } catch (e) { project = null; }
    if (!project) { app.innerHTML = view404(rel); return; }

    // 渲染期间用户可能已再次切换路由
    if (currentRelPath() !== rel) return;
    if (!sub) app.innerHTML = viewProjectIntro(project);
    else if (sub === 'guide') { app.innerHTML = viewGuide(project); initScrollSpy(); }
    else if (sub === 'releases') app.innerHTML = viewReleases(project);
    else app.innerHTML = view404(rel);
  }

  function initScrollSpy() {
    const links = Array.from(document.querySelectorAll('[data-anchor]'));
    if (!links.length) return;
    const sections = links.map(a => document.getElementById(a.dataset.anchor)).filter(Boolean);
    const obs = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          links.forEach(a => a.classList.toggle('active', a.dataset.anchor === entry.target.id));
        }
      });
    }, { rootMargin: '-15% 0px -70% 0px' });
    sections.forEach(s => obs.observe(s));
  }

  /* ---------- 全局交互 ---------- */
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta);
      }
      showToast('已复制到剪贴板 ✓');
    } catch (e) { showToast('复制失败，请长按手动复制'); }
  }

  // Lightbox
  let lbList = [];
  let lbIndex = 0;
  function openLightbox(src, caption) {
    const lb = document.getElementById('lightbox');
    document.getElementById('lightboxImg').src = src;
    document.getElementById('lightboxCaption').textContent = caption || '';
    lbList = Array.from(document.querySelectorAll('[data-lightbox]')).map(el => ({ src: el.dataset.lightbox, cap: el.dataset.caption }));
    lbIndex = Math.max(0, lbList.findIndex(i => i.src === src));
    lb.hidden = false;
    updateLbNav();
  }
  function stepLightbox(delta) {
    if (!lbList.length) return;
    lbIndex = (lbIndex + delta + lbList.length) % lbList.length;
    document.getElementById('lightboxImg').src = lbList[lbIndex].src;
    document.getElementById('lightboxCaption').textContent = lbList[lbIndex].cap;
    updateLbNav();
  }
  function updateLbNav() {
    const show = lbList.length > 1;
    document.getElementById('lightboxPrev').style.display = show ? '' : 'none';
    document.getElementById('lightboxNext').style.display = show ? '' : 'none';
  }

  document.addEventListener('click', e => {
    // 锚点平滑滚动
    const anchor = e.target.closest('[data-anchor]');
    if (anchor) {
      e.preventDefault();
      const target = document.getElementById(anchor.dataset.anchor);
      if (target) {
        document.querySelectorAll('[data-anchor]').forEach(a => a.classList.toggle('active', a === anchor));
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    // SPA 内部路由拦截
    const link = e.target.closest('a[data-link]');
    if (link && link.getAttribute('href')) {
      e.preventDefault();
      const u = new URL(link.getAttribute('href'), window.location.origin);
      navigate(u.pathname + u.search);
      return;
    }
    // 画廊切换
    const galBtn = e.target.closest('[data-gallery]');
    if (galBtn) {
      const idx = galBtn.dataset.gallery;
      document.querySelectorAll('#gallerySwitch button').forEach(b => b.classList.toggle('active', b === galBtn));
      document.querySelectorAll('[data-gallery-panel]').forEach(p => { p.style.display = p.dataset.galleryPanel === idx ? '' : 'none'; });
      return;
    }
    // 复制
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) { copyText(copyBtn.dataset.copy); return; }
    // 大图预览
    const lbEl = e.target.closest('[data-lightbox]');
    if (lbEl) { openLightbox(lbEl.dataset.lightbox, lbEl.dataset.caption); return; }
    if (e.target.closest('[data-close-lightbox]')) { document.getElementById('lightbox').hidden = true; return; }
  });

  function init() {
    const brandMark = document.querySelector('.brand-mark');
    if (brandMark) brandMark.innerHTML = `<img src="${window.__PORTAL_BASE__}assets/icon.png" alt="AgentHub">`;
    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('topNav').classList.toggle('open');
    });
    document.getElementById('lightboxPrev').addEventListener('click', () => stepLightbox(-1));
    document.getElementById('lightboxNext').addEventListener('click', () => stepLightbox(1));
    document.addEventListener('keydown', e => {
      const lb = document.getElementById('lightbox');
      if (lb.hidden) return;
      if (e.key === 'Escape') lb.hidden = true;
      if (e.key === 'ArrowLeft') stepLightbox(-1);
      if (e.key === 'ArrowRight') stepLightbox(1);
    });
    window.addEventListener('popstate', () => render());
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
