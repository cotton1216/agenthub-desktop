import { make } from './dom.mjs';
import { call } from './api.mjs';

const SVG_ICONS = {
  codex: '<path fill="currentColor" d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>',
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
