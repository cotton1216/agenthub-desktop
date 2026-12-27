import { make } from './dom.mjs';
import { call } from './api.mjs';

const SVG_ICONS = {
  codex: '<rect x="3" y="3.5" width="18" height="17" rx="4.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7.5 9.5l3 2.7-3 2.7M12.5 14.9h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  doubao: '<path d="M12 3.5c4.9 0 8.5 3.4 8.5 8 0 4.8-3.6 8-8.5 8-1.2 0-2.4-.2-3.4-.6L4 20.5l1.2-3.2C4 15.7 3.5 13.7 3.5 11.5c0-4.6 3.6-8 8.5-8z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="9.1" cy="11.3" r="1.15" fill="currentColor"/><circle cx="14.9" cy="11.3" r="1.15" fill="currentColor"/><path d="M9.6 14.5c1.5.9 3.3.9 4.8 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  workbuddy: '<rect x="3" y="7" width="18" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 12.2h18" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12.2" r="1.3" fill="currentColor"/>',
  ruyi: '<path d="M3 11.2 12 3.8l9 7.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.5 9.8V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M10 20v-5.5h4V20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  a2a: '<circle cx="6.2" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.8" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10.2 10.2h3.6m-1.2-1.2l1.4 1.2-1.4 1.2M13.8 13.8h-3.6m1.2-1.2l-1.4 1.2 1.4 1.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  other: '<rect x="5" y="6" width="14" height="13" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 6V3.5M8.5 3.5h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="9.5" cy="12" r="1.1" fill="currentColor"/><circle cx="14.5" cy="12" r="1.1" fill="currentColor"/>',
};

function clsOf(type) {
  if (type === 'ruyi' || type === 'dsh') return 'ruyi';
  return ['codex', 'doubao', 'workbuddy', 'a2a'].includes(type) ? type : 'other';
}

const logoCache = new Map(); // key -> dataUrl（仅缓存远端图标拉取结果，跨会话复用）

function fillBuiltin(svgHost, type) {
  svgHost.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">${SVG_ICONS[clsOf(type)]}</svg>`;
}

/**
 * 创建智能体 Logo 元素（内置 SVG 无文本，不影响按钮 textContent；远程图标经主进程磁盘缓存后以 data: URL 显示）。
 */
export function agentLogo(type = 'other', { iconUrl = '', size = 14 } = {}) {
  const host = make('span', '', `mw-agent-logo is-${clsOf(type)}`);
  host.setAttribute('aria-hidden', 'true');
  fillBuiltin(host, type);
  const svg = host.querySelector('svg');
  if (svg) { svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size)); }

  {
    const key = `${clsOf(type)}|${iconUrl || 'builtin'}`;
    const applyDataUrl = dataUrl => {
      if (!dataUrl) return;
      host.replaceChildren();
      const img = make('img', '', 'mw-agent-logo-img');
      img.src = dataUrl;
      img.alt = '';
      img.width = size;
      img.height = size;
      host.append(img);
      host.classList.add('is-remote-cached');
    };
    if (logoCache.has(key)) {
      const cached = logoCache.get(key);
      if (cached) applyDataUrl(cached);
    } else {
      logoCache.set(key, null);
      call('mwAgentLogo', { type: clsOf(type), url: iconUrl })
        .then(res => {
          const dataUrl = res?.dataUrl || '';
          logoCache.set(key, dataUrl);
          if (dataUrl && host.isConnected !== false) applyDataUrl(dataUrl);
        })
        .catch(() => { logoCache.set(key, ''); });
    }
  }
  return host;
}
