import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { agentLogo } from '../agent-logos.mjs';

const GROUP_TITLES = { session: '已接入会话', new: '新建智能体会话', a2a: '外部 A2A 智能体' };

export function createHandoffController({ onDone, onError } = {}) {
  const drafts = new Map();
  const targetsCache = new Map();
  let busy = false;

  function getDraft(sessionId) {
    if (!drafts.has(sessionId)) {
      drafts.set(sessionId, {
        targets: [], workdir: '', docPathsText: '',
        includeContext: true, needReceipt: true, injectCli: false, isolateWorktree: false,
        pickerOpen: false, query: '', a2aUrl: '', a2aBusy: false, _activeIndex: 0,
      });
    }
    return drafts.get(sessionId);
  }

  function isBusy() { return busy; }
  function targetCount(sessionId) { return getDraft(sessionId).targets.length; }

  function toggleTarget(draft, target) {
    const key = `${target.kind}:${target.ref}`;
    const idx = draft.targets.findIndex(t => `${t.kind}:${t.ref}` === key);
    if (idx >= 0) draft.targets.splice(idx, 1);
    else {
      if (draft.targets.length >= 5) {
        onError?.('单次最多同时选择 5 个交接目标');
        return false;
      }
      draft.targets.push({
        kind: target.kind, ref: target.ref, sessionId: target.sessionId || null,
        label: target.label, agentType: target.agentType, subtitle: target.subtitle || '',
      });
    }
    return true;
  }

  async function loadTargets(sourceSessionId, draft, { force = false } = {}) {
    const cacheKey = `${sourceSessionId}|${draft.query}`;
    if (!force && targetsCache.has(cacheKey)) return targetsCache.get(cacheKey);
    draft._targetsInflight ||= new Map();
    if (draft._targetsInflight.has(cacheKey)) return draft._targetsInflight.get(cacheKey);
    const task = call('mwAgentHandoffTargets', { sourceSessionId, query: draft.query }).then(res => {
      targetsCache.set(cacheKey, res);
      draft._targetsAt = Date.now();
      return res;
    }).finally(() => { draft._targetsInflight.delete(cacheKey); });
    draft._targetsInflight.set(cacheKey, task);
    return task;
  }

  function fetchTargetsThenRender(sessionId, draft, { force = false } = {}) {
    loadTargets(sessionId, draft, { force })
      .then(() => { if (draft.pickerOpen && draft._rerender) draft._rerender(); })
      .catch(e => onError?.(e.message));
  }

  function flatTargets(draft) {
    const cached = targetsCache.get(`${draft._sourceSessionId}|${draft.query}`);
    if (!cached) return [];
    return [...(cached.sessions || []), ...(cached.newOptions || []), ...(cached.a2aAgents || [])];
  }

  function applyHighlight(panel, { scroll = false } = {}) {
    if (!panel) return;
    const opts = [...panel.querySelectorAll('.mw-handoff-target-option')];
    if (!opts.length) return;
    const draft = getDraft(panel.dataset.sessionId);
    const maxIdx = opts.length - 1;
    draft._activeIndex = Math.max(0, Math.min(Number(draft._activeIndex) || 0, maxIdx));
    opts.forEach((el, i) => el.classList.toggle('is-highlighted', i === draft._activeIndex));
    if (scroll) opts[draft._activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }

  function liveBarSelector(sessionId) {
    return `.mw-handoff-bar[data-session-id="${CSS.escape(sessionId)}"]`;
  }

  function moveActive(draft, delta) {
    const panel = document.querySelector(`${liveBarSelector(draft._sourceSessionId)} .mw-handoff-picker`);
    const count = panel ? panel.querySelectorAll('.mw-handoff-target-option').length : flatTargets(draft).length;
    if (!count) return;
    draft._activeIndex = (((Number(draft._activeIndex) || 0) + delta) % count + count) % count;
    if (panel) applyHighlight(panel, { scroll: true });
  }

  function selectActive(draft) {
    const list = flatTargets(draft);
    if (!list.length) return;
    const idx = Math.max(0, Math.min(Number(draft._activeIndex) || 0, list.length - 1));
    if (toggleTarget(draft, list[idx])) draft._rerender?.();
  }

  function closePicker(draft, { focusComposer = false } = {}) {
    if (!draft.pickerOpen) return;
    draft.pickerOpen = false;
    draft._activeIndex = 0;
    clearTimeout(draft._searchTimer);
    draft._rerender?.();
    if (focusComposer && draft._sourceSessionId) {
      document.querySelector(`.mw-agent-session-composer[data-session-id="${CSS.escape(draft._sourceSessionId)}"] .mw-agent-session-input`)?.focus();
    }
  }

  function onPickerKeydown(event, draft, a2aInput) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(draft, event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePicker(draft, { focusComposer: true });
      return;
    }
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      // A2A 地址输入框的 Enter 仍用于添加外部 A2A；其余位置 Enter 勾选/取消当前高亮目标
      if (a2aInput && (event.target === a2aInput || event.target?.closest?.('.mw-handoff-a2a-row'))) return;
      event.preventDefault();
      selectActive(draft);
    }
  }

  function handleTextareaKeydown(event, sessionId) {
    const draft = getDraft(sessionId);
    if (!draft.pickerOpen) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(draft, event.key === 'ArrowDown' ? 1 : -1);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePicker(draft, { focusComposer: true });
      return true;
    }
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      selectActive(draft);
      return true;
    }
    return false;
  }

  function optionRow(target, draft, sessionId, rerender) {
    const row = btn('', () => {
      if (toggleTarget(draft, target)) rerender();
    });
    row.type = 'button';
    row.tabIndex = -1;
    row.className = 'mw-handoff-target-option';
    row.dataset.kind = target.kind;
    row.dataset.ref = target.ref;
    row.append(agentLogo(target.agentType || (target.kind === 'a2a' ? 'a2a' : 'other'), { iconUrl: target.iconUrl || '' }));
    const body = make('span', '', 'mw-handoff-option-body');
    body.append(make('strong', target.label), make('span', target.subtitle || '', 'muted'));
    row.append(body);
    const key = `${target.kind}:${target.ref}`;
    if (draft.targets.some(t => `${t.kind}:${t.ref}` === key)) {
      row.classList.add('is-selected');
      row.append(make('span', '已选', 'mw-handoff-selected-tag'));
    }
    return row;
  }

  async function addA2aByUrl(draft, url, rerender) {
    const clean = String(url || '').trim();
    if (!clean) { onError?.('请填写外部 A2A 智能体地址（如 http://127.0.0.1:43820/a2a 或 Agent Card 地址）'); return; }
    draft.a2aBusy = true;
    rerender();
    try {
      const saved = await call('mwA2aAgents', { action: 'add', url: clean });
      draft.a2aUrl = '';
      draft.pickerOpen = true;
      const target = { kind: 'a2a', ref: saved?.url || clean, label: saved?.name || saved?.card?.name || clean, agentType: 'a2a' };
      toggleTarget(draft, target);
      await loadTargets(draft._sourceSessionId, draft, { force: true });
    } catch (error) {
      onError?.(error.message || '添加 A2A 智能体失败');
    } finally {
      draft.a2aBusy = false;
      rerender();
    }
  }

  function renderBar(session, { rerender, onSubmitHandoff }) {
    const draft = getDraft(session.id);
    draft._sourceSessionId = session.id;
    draft._rerender = rerender;
    const wrap = make('div', '', 'mw-handoff-bar');
    wrap.dataset.sessionId = session.id;

    // 点击弹层、@ 按钮、输入框或交接选项区以外的地方时，在冒泡阶段关闭弹层（不影响被点击按钮自身的 click）
    draft._outsideAc?.abort();
    const outsideAc = new AbortController();
    draft._outsideAc = outsideAc;
    document.addEventListener('click', event => {
      if (!draft.pickerOpen) return;
      if (!wrap.isConnected) { outsideAc.abort(); return; }
      const target = event.target;
      if (target?.closest?.('.mw-handoff-picker, .mw-handoff-mention-btn, .mw-agent-session-input, .mw-handoff-options')) return;
      closePicker(draft);
    }, { signal: outsideAc.signal });

    const topRow = make('div', '', 'mw-handoff-bar-top');
    const mentionBtn = btn('@ 智能体交接', () => {
      draft.pickerOpen = !draft.pickerOpen;
      if (draft.pickerOpen) {
        draft._activeIndex = 0;
        draft._targetsAt = 0;
        rerender();
        document.querySelector(`${liveBarSelector(session.id)} .mw-handoff-picker-search`)?.focus();
        return;
      }
      rerender();
      document.querySelector(`.mw-agent-session-composer[data-session-id="${CSS.escape(session.id)}"] .mw-agent-session-input`)?.focus();
    });
    mentionBtn.type = 'button';
    mentionBtn.className = 'mw-handoff-mention-btn' + (draft.pickerOpen ? ' is-active' : '');
    mentionBtn.title = '把当前任务交接给另一个 Agent 会话、新建会话或外部 A2A 智能体，并携带上下文与交接文档';

    topRow.append(mentionBtn);
    if (draft.targets.length) {
      const chips = make('div', '', 'mw-handoff-chips');
      for (const target of draft.targets) {
        const chip = make('span', '', 'mw-handoff-chip');
        chip.append(agentLogo(target.agentType || (target.kind === 'a2a' ? 'a2a' : 'other'), { size: 12 }), document.createTextNode(target.label));
        const remove = btn('×', () => { draft.targets = draft.targets.filter(t => !(t.kind === target.kind && t.ref === target.ref)); rerender(); });
        remove.type = 'button';
        remove.className = 'mw-handoff-chip-remove';
        remove.setAttribute('aria-label', `移除交接目标 ${target.label}`);
        chip.append(remove);
        chips.append(chip);
      }
      topRow.append(chips);
    } else {
      topRow.append(make('span', '可 @ 其他会话或 A2A 智能体，携带工作目录、文档与上下文交接', 'muted mw-handoff-tip'));
    }
    wrap.append(topRow);

    if (draft.pickerOpen) {
      let a2aInput = null;
      const panel = make('div', '', 'mw-handoff-picker');
      panel.dataset.sessionId = session.id;
      panel.addEventListener('keydown', event => onPickerKeydown(event, draft, a2aInput));
      panel.addEventListener('mousedown', event => {
        // 防止点选项时输入框失焦闪烁，但普通点击与输入框交互保留
        if (event.target?.tagName !== 'INPUT') event.preventDefault();
      });
      const search = make('input', '', 'mw-handoff-picker-search');
      search.type = 'search';
      search.placeholder = '搜索会话名称、目录或 A2A 智能体…';
      search.value = draft.query;
      search.setAttribute('aria-label', '搜索交接目标');
      search.addEventListener('input', () => {
        draft.query = search.value;
        clearTimeout(draft._searchTimer);
        draft._searchTimer = setTimeout(() => {
          fetchTargetsThenRender(session.id, draft, { force: true });
        }, 200);
      });
      const toolRow = make('div', '', 'mw-handoff-picker-toolbar');
      toolRow.append(make('span', '↑↓ 移动 · Enter 勾选/取消 · Esc 取消', 'muted mw-handoff-picker-hint'));
      const toolBtns = make('span', '', 'mw-handoff-picker-tool-btns');
      const clearBtn = btn('清空已选', () => { draft.targets = []; rerender(); });
      clearBtn.type = 'button';
      clearBtn.className = 'mw-handoff-picker-clear';
      clearBtn.disabled = draft.targets.length === 0;
      const cancelBtn = btn('取消', () => closePicker(draft, { focusComposer: true }));
      cancelBtn.type = 'button';
      cancelBtn.className = 'mw-handoff-picker-cancel';
      cancelBtn.title = '关闭选择器（Esc 同效），保留已选目标与输入内容';
      toolBtns.append(clearBtn, cancelBtn);
      toolRow.append(toolBtns);
      panel.append(toolRow);
      panel.append(search);

      const groupsHost = make('div', '', 'mw-handoff-picker-groups');
      const cacheKey = `${session.id}|${draft.query}`;
      const cached = targetsCache.get(cacheKey);
      if (cached) {
        const groups = [
          ['session', cached.sessions || []],
          ['new', cached.newOptions || []],
          ['a2a', cached.a2aAgents || []],
        ];
        let renderedAny = false;
        for (const [kind, list] of groups) {
          if (!list.length) continue;
          renderedAny = true;
          const group = make('div', '', 'mw-handoff-group');
          group.append(make('div', GROUP_TITLES[kind], 'mw-handoff-group-title'));
          for (const item of list) group.append(optionRow(item, draft, session.id, () => { rerender(); }));
          groupsHost.append(group);
        }
        if (!renderedAny) groupsHost.append(make('p', '没有匹配的交接目标，可尝试清空搜索词或添加外部 A2A 智能体。', 'muted'));
      } else {
        groupsHost.append(make('p', '正在读取可选智能体与会话…', 'muted'));
        fetchTargetsThenRender(session.id, draft, { force: true });
      }
      if (!cached || Date.now() - (draft._targetsAt || 0) > 3000) {
        fetchTargetsThenRender(session.id, draft, { force: true });
      }
      panel.append(groupsHost);

      const a2aRow = make('div', '', 'mw-handoff-a2a-row');
      a2aInput = make('input');
      a2aInput.type = 'url';
      a2aInput.placeholder = '添加外部 A2A 智能体地址（Agent Card 或 RPC URL）';
      a2aInput.className = 'mw-handoff-a2a-url-input';
      a2aInput.value = draft.a2aUrl || '';
      a2aInput.setAttribute('aria-label', '外部 A2A 智能体地址');
      a2aInput.addEventListener('input', () => { draft.a2aUrl = a2aInput.value; });
      a2aInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); void addA2aByUrl(draft, a2aInput.value, rerender); }
      });
      const a2aBtn = btn(draft.a2aBusy ? '连接中…' : '添加 A2A', () => addA2aByUrl(draft, a2aInput.value, rerender));
      a2aBtn.type = 'button';
      a2aBtn.className = 'mw-handoff-a2a-add-btn';
      a2aBtn.disabled = draft.a2aBusy;
      a2aRow.append(a2aInput, a2aBtn);
      panel.append(a2aRow);

      const statusRow = make('div', '', 'mw-handoff-self-a2a-row muted');
      const selfLabel = make('span', '本机 Hub 也支持被外部 A2A 调用（Agent Card）');
      const copySelfBtn = btn('复制 A2A 地址', async () => {
        try {
          const st = await call('mwA2aStatus');
          await call('mwCopyMessage', st.cardUrl || st.url);
          selfLabel.textContent = '已复制本机 A2A Card 地址：' + (st.cardUrl || st.url);
        } catch (error) { onError?.(error.message); }
      });
      copySelfBtn.type = 'button';
      copySelfBtn.className = 'mw-handoff-copy-a2a';
      statusRow.append(selfLabel, copySelfBtn);
      panel.append(statusRow);
      applyHighlight(panel);

      wrap.append(panel);
    }

    if (draft.targets.length) {
      const opts = make('div', '', 'mw-handoff-options');
      const grid = make('div', '', 'mw-handoff-options-grid');
      const workdirInput = make('input');
      workdirInput.type = 'text';
      workdirInput.placeholder = '工作目录（默认：' + (session.cwd || '本机默认目录') + '）';
      workdirInput.value = draft.workdir || '';
      workdirInput.setAttribute('aria-label', '交接工作目录');
      workdirInput.addEventListener('input', () => { draft.workdir = workdirInput.value; });
      const docInput = make('input');
      docInput.type = 'text';
      docInput.placeholder = '相关文档路径（可选，逗号或换行分隔）';
      docInput.className = 'mw-handoff-docpaths-input';
      docInput.value = draft.docPathsText || '';
      docInput.setAttribute('aria-label', '交接相关文档路径');
      docInput.addEventListener('input', () => { draft.docPathsText = docInput.value; });
      grid.append(workdirInput, docInput);
      opts.append(grid);

      const checks = make('div', '', 'mw-handoff-checks');
      const addCheck = (label, checked, onToggle, hint = '') => {
        const l = make('label', '', 'mw-handoff-check');
        if (hint) l.title = hint;
        const c = make('input');
        c.type = 'checkbox';
        c.checked = checked;
        c.addEventListener('change', () => { onToggle(c.checked); rerender(); });
        l.append(c, document.createTextNode(' ' + label));
        checks.append(l);
      };
      addCheck('携带压缩历史与交接文档', draft.includeContext, v => { draft.includeContext = v; });
      addCheck('需要回执（写回当前会话）', draft.needReceipt, v => { draft.needReceipt = v; });
      addCheck('唤醒原会话模型继续处理（额外消耗一轮 token）', draft.injectCli, v => { draft.injectCli = v; }, '勾选后回执会作为消息发送给当前会话的 CLI 让模型继续执行；不勾选则只在本会话展示回执卡片。');
      addCheck('独立工作树隔离执行（Git worktree，防并行互踩，脏仓库拒绝）', Boolean(draft.isolateWorktree), v => { draft.isolateWorktree = v; });
      opts.append(checks);
      wrap.append(opts);
    }

    wrap.addEventListener('click', event => {
      // 保持原生按钮点击触发 onSubmitHandoff 由外层 footer 统一触发
    });
    void onSubmitHandoff;
    return wrap;
  }

  async function startHandoff({ session, body }) {
    const draft = getDraft(session.id);
    if (!draft.targets.length) throw new Error('请先通过「@ 智能体交接」选择至少一个目标');
    const docPaths = String(draft.docPathsText || '').split(/[\n,，]/).map(s => s.trim()).filter(Boolean);
    busy = true;
    try {
      const result = await call('mwAgentHandoffStart', {
        sourceSessionId: session.id,
        body,
        targets: draft.targets.map(t => ({ kind: t.kind, ref: t.ref, sessionId: t.sessionId || undefined, label: t.label, agentType: t.agentType })),
        workdir: String(draft.workdir || '').trim() || undefined,
        docPaths,
        includeContext: draft.includeContext,
        needReceipt: draft.needReceipt,
        injectCli: draft.injectCli,
        isolateWorktree: Boolean(draft.isolateWorktree),
      });
      draft.targets = [];
      draft.pickerOpen = false;
      onDone?.(result);
      return result;
    } finally {
      busy = false;
    }
  }

  return { getDraft, isBusy, targetCount, renderBar, startHandoff, handleTextareaKeydown, closePicker };
}
