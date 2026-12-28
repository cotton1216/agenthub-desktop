// Lucian UX/UI Prompt #451 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#451
// 移植自 Mention picker（https://lucianlabs.dev/uxui-prompt/#451）的镜像层高亮结构：
// 保留原生 textarea（value / selectionStart / 输入法 / 表单提交行为不变），
// 在其下方渲染 .u451-hl 高亮镜像层，命中的已选智能体 @名称 用 .u451-m 胶囊高亮并在新插入时播放 .is-pop 动效。

import { make } from '../dom.mjs';

const instances = new WeakMap();

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildMentionRegex(labels) {
  const tokens = [...new Set((labels || []).map(label => String(label || '').trim()).filter(Boolean))]
    .map(label => '@' + label.replace(/\s+/g, ' '))
    .sort((a, b) => b.length - a.length);
  if (!tokens.length) return null;
  return new RegExp('(' + tokens.map(escapeRegExp).join('|') + ')(?=$|[\\s，。,.、:：;！？!?）)\\]】])', 'g');
}

export function refreshMentionHighlight(textarea, popToken) {
  const api = textarea ? instances.get(textarea) : null;
  if (api) api.paint(popToken !== undefined ? { popToken } : {});
}

export function attachMentionHighlight(textarea, { getLabels, consumePopToken } = {}) {
  if (!textarea) return null;
  const wrap = make('div', '', 'ux u451 mw-mention-editor');
  const hl = make('div', '', 'u451-hl');
  hl.setAttribute('aria-hidden', 'true');
  textarea.classList.add('u451-ta');
  textarea.parentNode.insertBefore(wrap, textarea);
  wrap.append(hl, textarea);

  let lastPopNode = null;

  function syncScroll() {
    hl.scrollTop = textarea.scrollTop;
    hl.scrollLeft = textarea.scrollLeft;
  }

  function paint({ popToken: explicitPop } = {}) {
    const value = textarea.value || '';
    const popToken = explicitPop !== undefined
      ? explicitPop
      : (typeof consumePopToken === 'function' ? consumePopToken() : null);
    const regex = buildMentionRegex(typeof getLabels === 'function' ? getLabels() : []);
    const frag = document.createDocumentFragment();
    if (regex) {
      let last = 0;
      let m;
      regex.lastIndex = 0;
      while ((m = regex.exec(value))) {
        frag.append(document.createTextNode(value.slice(last, m.index)));
        const chip = make('span', m[1], 'u451-m');
        const isNew = popToken && m[1] === popToken;
        if (isNew) chip.classList.add('is-pop');
        frag.append(chip);
        last = m.index + m[1].length;
      }
      frag.append(document.createTextNode(value.slice(last) + '​'));
    } else {
      frag.append(document.createTextNode(value + '​'));
    }
    hl.replaceChildren(frag);
    hl.style.width = textarea.clientWidth + 'px';
    hl.style.height = textarea.clientHeight + 'px';
    syncScroll();

    if (lastPopNode) lastPopNode.removeEventListener('animationend', onPopEnd);
    lastPopNode = hl.querySelector('.u451-m.is-pop');
    if (lastPopNode) lastPopNode.addEventListener('animationend', onPopEnd);
  }

  function onPopEnd(event) {
    event.currentTarget?.classList.remove('is-pop');
  }

  const onInput = () => paint();
  textarea.addEventListener('input', onInput);
  textarea.addEventListener('scroll', syncScroll);

  const api = {
    wrap,
    hl,
    paint: (opts = {}) => paint(opts),
    destroy() {
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('scroll', syncScroll);
      instances.delete(textarea);
      wrap.replaceWith(textarea);
    },
  };
  instances.set(textarea, api);
  paint();
  requestAnimationFrame(() => { if (wrap.isConnected && textarea.isConnected) paint(); });
  return api;
}
