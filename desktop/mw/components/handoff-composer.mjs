import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { agentLogo } from '../agent-logos.mjs';
import { mentionToken, insertHandoffMention, removeHandoffMention } from '../handoff-mentions.mjs';
import { refreshMentionHighlight } from './mention-highlight.mjs';
import { handoffGroupKey } from '../../../src/handoff-target-rules.mjs';

const TYPE_TAB_LABELS = { codex: 'Codex', doubao: '豆包', ruyi: '如意', workbuddy: 'WorkBuddy', a2a: '外部 A2A' };

function buildAllGroups(cached) {
  const sessions = cached?.sessions || [];
  const newOptions = cached?.newOptions || [];
  const a2a = cached?.a2aAgents || [];
  const types = [];
  for (const t of ['codex', 'doubao', 'ruyi']) {
    if (sessions.some(s => s.agentType === t) || newOptions.some(n => n.agentType === t)) types.push(t);
  }
  for (const s of sessions) if (s.agentType && !types.includes(s.agentType)) types.push(s.agentType);
  const groups = types.map(t => ({
    tabKey: t,
    title: (TYPE_TAB_LABELS[t] || t) + ' 智能体',
    items: [...newOptions.filter(n => n.agentType === t), ...sessions.filter(s => s.agentType === t)],
  })).filter(g => g.items.length);
  if (a2a.length) groups.push({ tabKey: 'a2a', title: '外部 A2A 智能体', items: a2a });
  return groups;
}

function targetTabKey(target) {
  if (!target) return '';
  return target.kind === 'a2a' ? 'a2a' : String(target.agentType || '');
}

let activePopoverCleanup = null;

export function createHandoffController({ onDone, onError, onDraftChange } = {}) {
  const drafts = new Map();
  const targetsCache = new Map();
  let busy = false;

  function getDraft(sessionId) {
    if (!drafts.has(sessionId)) {
      drafts.set(sessionId, {
        targets: [], workdir: '', docPathsText: '',
        includeContext: true, needReceipt: true, injectCli: false, isolateWorktree: false,
        acceptTask: true, activeTab: 'all',
        optionsCollapsed: false,
        pickerOpen: false, query: '', a2aUrl: '', a2aBusy: false, _activeIndex: 0,
      });
    }
    return drafts.get(sessionId);
  }

  function isBusy() { return busy; }
  function targetCount(sessionId) { return getDraft(sessionId).targets.length; }
  function selectedLabels(sessionId) { return getDraft(sessionId).targets.map(t => t.label); }

  function composerInput(sessionId) {
    return document.querySelector(`.mw-agent-session-composer[data-session-id="${CSS.escape(sessionId)}"] .mw-agent-session-input`);
  }

  // 把新的正文与光标写回输入框 DOM 和外层草稿，随后由调用方重绘（drawBody 的 focusRestore 会还原该光标与焦点）
  function applyInputText(draft, text, caret, { popToken = null } = {}) {
    const sessionId = draft._sourceSessionId;
    const safeCaret = Math.max(0, Math.min(caret ?? text.length, text.length));
    draft._popToken = popToken;
    const input = sessionId ? composerInput(sessionId) : null;
    if (input) {
      input.value = text;
      refreshMentionHighlight(input, popToken);
      try {
        input.setSelectionRange(safeCaret, safeCaret);
        input.focus({ preventScroll: true });
      } catch {}
    }
    if (sessionId) onDraftChange?.(sessionId, text);
    return text;
  }

  function removeAutoMention(draft, label) {
    draft._autoMentions ||= new Map();
    const token = mentionToken(label);
    const count = draft._autoMentions.get(token) || 0;
    if (!token || count <= 0) return false;
    const input = draft._sourceSessionId ? composerInput(draft._sourceSessionId) : null;
    const value = input ? input.value : '';
    const removed = removeHandoffMention(value, label);
    if (!removed.removed) {
      // 用户已手动删掉对应文本时不误删其它内容，只清理计数
      draft._autoMentions.delete(token);
      return false;
    }
    if (count > 1) draft._autoMentions.set(token, count - 1);
    else draft._autoMentions.delete(token);
    applyInputText(draft, removed.text, removed.caret);
    return true;
  }

  function toggleTargetWithMention(draft, target) {
    const key = `${target.kind}:${target.ref}`;
    const wasSelected = draft.targets.some(t => `${t.kind}:${t.ref}` === key);
    if (!wasSelected) {
      // 同一智能体（同类型或同一 A2A 地址）只允许保留一个会话：选新项时自动替换同组旧项并清理旧 @ 提及
      const gk = handoffGroupKey(target);
      const replaced = gk ? draft.targets.filter(t => handoffGroupKey(t) === gk) : [];
      for (const old of replaced) {
        draft.targets = draft.targets.filter(t => !(t.kind === old.kind && t.ref === old.ref));
        removeAutoMention(draft, old.label);
      }
    }
    if (!toggleTarget(draft, target)) return false;
    draft._autoMentions ||= new Map();
    if (wasSelected) {
      removeAutoMention(draft, target.label);
    } else {
      const input = draft._sourceSessionId ? composerInput(draft._sourceSessionId) : null;
      const value = input ? input.value : '';
      const caret = input ? (input.selectionStart ?? value.length) : value.length;
      const res = insertHandoffMention(value, caret, target.label);
      if (res.token) draft._autoMentions.set(res.token, (draft._autoMentions.get(res.token) || 0) + 1);
      draft.query = '';
      draft._activeIndex = 0;
      draft._triggerFromTextarea = false;
      applyInputText(draft, res.text, res.caret, { popToken: res.token });
    }
    return true;
  }

  function toggleTarget(draft, target) {
    const key = `${target.kind}:${target.ref}`;
    const idx = draft.targets.findIndex(t => `${t.kind}:${t.ref}` === key);
    if (idx >= 0) draft.targets.splice(idx, 1);
    else {
      if (draft.targets.length >= 5) {
        onError?.('单次最多同时选择 5 个不同的智能体（同一智能体限选 1 个会话）');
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
      .then(() => { if (draft.pickerOpen && draft._refreshPicker) draft._refreshPicker(); })
      .catch(e => onError?.(e.message));
  }

  function flatTargets(draft) {
    const cached = targetsCache.get(`${draft._sourceSessionId}|${draft.query}`);
    if (!cached) return [];
    const tab = draft.activeTab || 'all';
    const groups = tab === 'all' ? buildAllGroups(cached) : buildAllGroups(cached).filter(g => g.tabKey === tab);
    return groups.flatMap(g => g.items);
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

  function livePickerSelector(sessionId) {
    return `.mw-handoff-picker[data-session-id="${CSS.escape(sessionId)}"]`;
  }

  function moveActive(draft, delta) {
    const panel = document.querySelector(livePickerSelector(draft._sourceSessionId));
    const count = panel ? panel.querySelectorAll('.mw-handoff-target-option').length : flatTargets(draft).length;
    if (!count) return;
    draft._activeIndex = (((Number(draft._activeIndex) || 0) + delta) % count + count) % count;
    if (panel) applyHighlight(panel, { scroll: true });
  }

  function selectActive(draft) {
    const list = flatTargets(draft);
    if (!list.length) return;
    const idx = Math.max(0, Math.min(Number(draft._activeIndex) || 0, list.length - 1));
    if (!toggleTargetWithMention(draft, list[idx])) return;
    draft._rerender?.();
    if (draft.pickerOpen) draft._refreshPicker?.();
  }

  function unmountPickerPortal() {
    if (activePopoverCleanup) activePopoverCleanup();
    document.querySelectorAll('.mw-handoff-picker').forEach(el => el.remove());
  }

  function closePicker(draft, { focusComposer = false } = {}) {
    clearTimeout(draft._outsideCloseTimer);
    draft._outsideCloseTimer = null;
    unmountPickerPortal();
    if (!draft.pickerOpen) return;
    draft.pickerOpen = false;
    draft._activeIndex = 0;
    clearTimeout(draft._searchTimer);
    clearTimeout(draft._textareaSearchTimer);
    if (draft._triggerFromTextarea) draft.query = '';
    draft._triggerFromTextarea = false;
    draft._refreshPicker?.();
    if (focusComposer && draft._sourceSessionId) {
      composerInput(draft._sourceSessionId)?.focus({ preventScroll: true });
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
      if (event.target?.closest?.('.mw-handoff-options input')) return;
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
      if (toggleTargetWithMention(draft, target)) {
        rerender();
        if (draft.pickerOpen) draft._refreshPicker?.();
      }
    });
    row.type = 'button';
    row.tabIndex = -1;
    row.className = 'mw-handoff-target-option';
    row.dataset.kind = target.kind;
    row.dataset.ref = target.ref;
    if (target.subtitle) row.title = target.subtitle;
    row.append(agentLogo(target.agentType || (target.kind === 'a2a' ? 'a2a' : 'other'), { iconUrl: target.iconUrl || '' }));
    const body = make('span', '', 'mw-handoff-option-body');
    body.append(make('strong', target.label), make('span', target.subtitle || '', 'muted'));
    row.append(body);
    const key = `${target.kind}:${target.ref}`;
    const selected = draft.targets.some(t => `${t.kind}:${t.ref}` === key);
    if (selected) row.classList.add('is-selected');
    row.setAttribute('aria-pressed', String(selected));
    const checkBox = make('span', selected ? '✓' : '', 'mw-handoff-check-box');
    checkBox.setAttribute('aria-hidden', 'true');
    row.append(checkBox);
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
      toggleTargetWithMention(draft, target);
      draft.activeTab = 'all';
      draft.a2aEditorOpen = false;
      await loadTargets(draft._sourceSessionId, draft, { force: true });
    } catch (error) {
      onError?.(error.message || '添加 A2A 智能体失败');
    } finally {
      draft.a2aBusy = false;
      rerender();
    }
  }

  function buildOptionsSection(session, draft, rerender) {
    const opts = make('section', '', 'mw-handoff-options');
    const optsHead = make('div', '', 'mw-handoff-options-head');
    optsHead.append(make('span', '交接设置', 'mw-handoff-options-title'));
    if (draft.optionsCollapsed) {
      const summaryParts = [];
      summaryParts.push(draft.acceptTask !== false ? '默认接受' : '先确认再执行');
      if (String(draft.workdir || '').trim()) summaryParts.push('自定义目录');
      summaryParts.push(draft.includeContext ? '携带上下文' : '不带上下文');
      summaryParts.push(draft.needReceipt ? '回执写回' : '不写回执');
      if (draft.injectCli) summaryParts.push('唤醒本会话');
      if (draft.isolateWorktree) summaryParts.push('独立工作树');
      optsHead.append(make('span', summaryParts.join(' · '), 'mw-handoff-options-summary'));
    } else {
      optsHead.append(make('span', draft.targets.length ? `已选 ${draft.targets.length} 个目标` : '选定左侧目标后在此核对参数', 'mw-handoff-options-summary'));
    }
    const toggleBtn = btn(draft.optionsCollapsed ? '展开' : '收起', () => {
      draft.optionsCollapsed = !draft.optionsCollapsed;
      rerender();
    });
    toggleBtn.type = 'button';
    toggleBtn.className = 'mw-handoff-options-toggle';
    toggleBtn.setAttribute('aria-expanded', String(!draft.optionsCollapsed));
    toggleBtn.title = draft.optionsCollapsed ? '展开交接选项' : '收起交接选项，保留已选设置';
    optsHead.append(toggleBtn);
    opts.append(optsHead);

    if (!draft.optionsCollapsed) {
      const fields = make('div', '', 'mw-handoff-fields');
      const addField = (labelText, input) => {
        const field = make('label', '', 'mw-handoff-field');
        field.append(make('span', labelText, 'mw-handoff-field-label'), input);
        fields.append(field);
      };
      const workdirInput = make('input');
      workdirInput.type = 'text';
      workdirInput.placeholder = '默认：' + (session.cwd || '本机默认目录');
      workdirInput.value = draft.workdir || '';
      workdirInput.setAttribute('aria-label', '交接工作目录');
      workdirInput.addEventListener('input', () => { draft.workdir = workdirInput.value; });
      const docInput = make('input');
      docInput.type = 'text';
      docInput.placeholder = '可选，多个路径用逗号或换行分隔';
      docInput.className = 'mw-handoff-docpaths-input';
      docInput.value = draft.docPathsText || '';
      docInput.setAttribute('aria-label', '交接相关文档路径');
      docInput.addEventListener('input', () => { draft.docPathsText = docInput.value; });
      addField('工作目录', workdirInput);
      addField('相关文档', docInput);
      opts.append(fields);

      const checks = make('div', '', 'mw-handoff-checks');
      const addCheck = (title, desc, checked, onToggle) => {
        const l = make('label', '', 'mw-handoff-check');
        const c = make('input');
        c.type = 'checkbox';
        c.checked = checked;
        c.setAttribute('aria-label', title);
        c.addEventListener('change', () => { onToggle(c.checked); rerender(); });
        const text = make('span', '', 'mw-handoff-check-text');
        text.append(make('strong', title), make('span', desc, 'mw-handoff-check-desc'));
        l.append(c, text);
        checks.append(l);
      };
      addCheck('默认接受这个任务', '对方收到后立即开始执行，无需先回复确认', draft.acceptTask !== false, v => { draft.acceptTask = v; });
      addCheck('携带上下文与文档', '附带压缩历史与交接说明书', draft.includeContext, v => { draft.includeContext = v; });
      addCheck('回执写回当前会话', '目标完成后在本会话生成回执卡片', draft.needReceipt, v => { draft.needReceipt = v; });
      addCheck('唤醒原会话继续处理', '回执发给当前会话 CLI，额外消耗一轮 token', draft.injectCli, v => { draft.injectCli = v; });
      addCheck('独立工作树隔离执行', 'Git worktree 防并行互踩，脏仓库会拒绝', Boolean(draft.isolateWorktree), v => { draft.isolateWorktree = v; });
      opts.append(checks);
    }
    return opts;
  }

  function renderBar(session, { rerender, onSubmitHandoff }) {
    const draft = getDraft(session.id);
    draft._sourceSessionId = session.id;
    draft._rerender = rerender;
    const wrap = make('div', '', 'mw-handoff-bar' + (draft.pickerOpen ? ' is-picker-open' : ''));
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
      // 延迟到本次 click 默认动作（如发送按钮提交表单）执行完后再重绘，
      // 避免同步 drawBody 把正在点击的发送按钮换出 DOM 导致第一次点击只关弹层不提交。
      clearTimeout(draft._outsideCloseTimer);
      draft._outsideCloseTimer = setTimeout(() => {
        draft._outsideCloseTimer = null;
        closePicker(draft);
      }, 0);
    }, { signal: outsideAc.signal });

    const topRow = make('div', '', 'mw-handoff-bar-top');
    const mentionBtn = btn('@ 智能体交接', () => {
      draft.pickerOpen = !draft.pickerOpen;
      draft._barRenderSeq = (draft._barRenderSeq || 0) + 1;
      if (draft.pickerOpen) {
        draft._activeIndex = 0;
        draft._targetsAt = 0;
        draft._triggerFromTextarea = false;
        draft.query = '';
        refreshPicker(session);
        fetchTargetsThenRender(session.id, draft, { force: true });
        document.querySelector(`${livePickerSelector(session.id)} .mw-handoff-picker-search`)?.focus();
        return;
      }
      refreshPicker(session);
      composerInput(session.id)?.focus({ preventScroll: true });
    });
    mentionBtn.type = 'button';
    mentionBtn.className = 'mw-handoff-mention-btn' + (draft.pickerOpen ? ' is-active' : '');
    mentionBtn.title = '把当前任务交接给另一个 Agent 会话、新建会话或外部 A2A 智能体，并携带上下文与交接文档';

    topRow.append(mentionBtn);
    if (draft.targets.length) {
      const chips = make('div', '', 'mw-handoff-chips');
      for (const target of draft.targets) {
        const chip = make('span', '', 'mw-handoff-chip');
        chip.title = target.subtitle ? `${target.label} · ${target.subtitle}` : target.label;
        chip.append(
          agentLogo(target.agentType || (target.kind === 'a2a' ? 'a2a' : 'other'), { size: 12 }),
          make('span', target.label, 'mw-handoff-chip-label'),
        );
        const remove = btn('×', () => {
          draft.targets = draft.targets.filter(t => !(t.kind === target.kind && t.ref === target.ref));
          removeAutoMention(draft, target.label);
          rerender();
          if (draft.pickerOpen) draft._refreshPicker?.();
        });
        remove.type = 'button';
        remove.className = 'mw-handoff-chip-remove';
        remove.setAttribute('aria-label', `移除交接目标 ${target.label}`);
        chip.append(remove);
        chips.append(chip);
      }
      topRow.append(chips);
    } else {
      topRow.append(make('span', '选择会话或 A2A 智能体，携带上下文与文档交接任务', 'muted mw-handoff-tip'));
    }
    wrap.append(topRow);

    // 完整交接设置统一放进「选择 + 设置」一张卡片的右栏，外层只保留按钮与已选 chips
    wrap.addEventListener('click', event => {
      // 保持原生按钮点击触发 onSubmitHandoff 由外层 footer 统一触发
    });
    void onSubmitHandoff;
    draft._rerender = rerender;
    draft._refreshPicker = () => refreshPicker(session);
    const renderSeq = (draft._barRenderSeq = (draft._barRenderSeq || 0) + 1);
    requestAnimationFrame(() => {
      if (draft._barRenderSeq !== renderSeq) return;
      if (draft.pickerOpen && wrap.isConnected) mountPickerPortal(session, wrap, draft, { checkFresh: true });
      else if (!draft.pickerOpen) unmountPickerPortal();
    });
    return wrap;
  }

  function buildPickerPanel(session, draft) {
    const rerenderAll = () => {
      draft._rerender?.();
      if (draft.pickerOpen) draft._refreshPicker?.();
    };
    const panel = make('div', '', 'mw-handoff-picker');
    panel.dataset.sessionId = session.id;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '选择智能体与交接设置');
    panel.addEventListener('keydown', event => {
      onPickerKeydown(event, draft, panel.querySelector('.mw-handoff-a2a-url-input'));
    });
    panel.addEventListener('mousedown', event => {
      if (event.target?.tagName !== 'INPUT') event.preventDefault();
    });

    const headRow = make('div', '', 'mw-handoff-picker-head');
    const headTitle = make('span', '', 'mw-handoff-picker-title-wrap');
    headTitle.append(
      make('strong', '选择智能体与交接设置', 'mw-handoff-picker-title'),
      make('span', `已选 ${draft.targets.length}/5`, 'mw-handoff-picker-count'),
    );
    const headBtns = make('span', '', 'mw-handoff-picker-tool-btns');
    const clearBtn = btn('清空已选', () => {
      for (const t of [...draft.targets]) removeAutoMention(draft, t.label);
      draft.targets = [];
      draft._rerender?.();
      refreshPicker(session);
    });
    clearBtn.type = 'button';
    clearBtn.className = 'mw-handoff-picker-clear';
    clearBtn.disabled = draft.targets.length === 0;
    const closeIconBtn = btn('×', () => closePicker(draft, { focusComposer: true }));
    closeIconBtn.type = 'button';
    closeIconBtn.className = 'mw-handoff-picker-close';
    closeIconBtn.title = '关闭选择器（Esc）';
    closeIconBtn.setAttribute('aria-label', '关闭交接选择器');
    headBtns.append(clearBtn, closeIconBtn);
    headRow.append(headTitle, headBtns);

    const search = make('input', '', 'mw-handoff-picker-search');
    search.type = 'search';
    search.placeholder = '搜索会话名称、目录或 A2A 智能体…';
    search.value = draft.query;
    search.setAttribute('aria-label', '搜索交接目标');
    search.addEventListener('input', () => {
      draft.query = search.value;
      clearTimeout(draft._searchTimer);
      draft._searchTimer = setTimeout(() => {
        if (draft.pickerOpen) fetchTargetsThenRender(session.id, draft, { force: true });
      }, 160);
    });
    const toolRow = make('div', '', 'mw-handoff-picker-toolbar');
    toolRow.append(search);

    const groupsHost = make('div', '', 'mw-handoff-picker-groups');
    const cacheKey = `${session.id}|${draft.query}`;
    const cached = targetsCache.get(cacheKey);
    const allGroups = buildAllGroups(cached);
    const activeTab = draft.activeTab || 'all';

    // 左内两列：第一列智能体列表（纵向主栏），第二列会话列表（从栏）
    const agentColList = make('div', '', 'mw-handoff-agent-col-list');
    agentColList.setAttribute('role', 'tablist');
    agentColList.setAttribute('aria-orientation', 'vertical');
    agentColList.setAttribute('aria-label', '智能体列表');
    if (cached) {
      const tabs = [
        { tabKey: 'all', label: '全部智能体', count: allGroups.reduce((n, g) => n + g.items.length, 0), hasSelected: draft.targets.length > 0 },
        ...allGroups.map(g => ({
          tabKey: g.tabKey, label: TYPE_TAB_LABELS[g.tabKey] || g.tabKey, count: g.items.length,
          hasSelected: draft.targets.some(t => targetTabKey(t) === g.tabKey),
        })),
      ];
      for (const tb of tabs) {
        const tabBtn = btn('', () => {
          if ((draft.activeTab || 'all') === tb.tabKey) return;
          draft.activeTab = tb.tabKey;
          draft._activeIndex = 0;
          refreshPicker(session);
        });
        tabBtn.type = 'button';
        tabBtn.className = 'mw-handoff-agent-tab' + (activeTab === tb.tabKey ? ' is-active' : '');
        tabBtn.dataset.tabKey = tb.tabKey;
        tabBtn.setAttribute('role', 'tab');
        tabBtn.setAttribute('aria-selected', String(activeTab === tb.tabKey));
        tabBtn.title = tb.tabKey === 'all' ? '显示全部智能体的会话' : `只显示 ${tb.label} 的会话`;
        const iconWrap = make('span', '', 'mw-handoff-tab-icon');
        if (tb.tabKey === 'all') { iconWrap.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>'; }
        else iconWrap.append(agentLogo(tb.tabKey, { size: 18 }));
        const textCol = make('span', '', 'mw-handoff-tab-text');
        textCol.append(make('span', tb.label, 'mw-handoff-tab-label'), make('span', String(tb.count), 'mw-handoff-tab-count'));
        tabBtn.append(iconWrap, textCol);
        if (tb.hasSelected) tabBtn.append(make('span', '', 'mw-handoff-tab-dot'));
        agentColList.append(tabBtn);
      }
    }

    if (cached) {
      const groups = activeTab === 'all' ? allGroups : allGroups.filter(g => g.tabKey === activeTab);
      let renderedAny = false;
      for (const group of groups) {
        if (!group.items.length) continue;
        renderedAny = true;
        const groupEl = make('div', '', 'mw-handoff-group');
        const groupTitle = make('div', '', 'mw-handoff-group-title');
        const metaRight = make('span', '', 'mw-handoff-group-meta');
        const selectedInGroup = group.items.filter(it => draft.targets.some(t => handoffGroupKey(t) === handoffGroupKey(it))).length;
        metaRight.append(make('span', `共 ${group.items.length} 项`, 'mw-handoff-group-count'));
        if (selectedInGroup > 0) metaRight.append(make('span', `已选 ${selectedInGroup}`, 'mw-handoff-group-picked'));
        groupTitle.append(make('span', group.title), metaRight);
        groupEl.append(groupTitle);
        for (const item of group.items) {
          groupEl.append(optionRow(item, draft, session.id, () => {
            draft._rerender?.();
          }));
        }
        groupsHost.append(groupEl);
      }
      if (!renderedAny) {
        const emptyBox = make('div', '', 'mw-handoff-picker-empty-box');
        emptyBox.append(make('p', activeTab === 'all' ? '没有匹配的交接目标，可尝试清空搜索词或添加外部 A2A 智能体。' : '该智能体下暂无匹配的会话，可清空搜索词或切换左侧智能体。', 'muted mw-handoff-picker-empty'));
        if (activeTab !== 'all') {
          const showAllBtn = btn('查看全部智能体', () => { draft.activeTab = 'all'; draft._activeIndex = 0; refreshPicker(session); });
          showAllBtn.type = 'button';
          showAllBtn.className = 'mw-handoff-show-all-btn';
          emptyBox.append(showAllBtn);
        }
        groupsHost.append(emptyBox);
      }
    } else {
      groupsHost.append(make('p', '正在读取可选智能体与会话…', 'muted mw-handoff-picker-empty'));
    }

    const bodyGrid = make('div', '', 'mw-handoff-picker-body');
    const leftCol = make('div', '', 'mw-handoff-picker-col mw-handoff-picker-col-targets');
    const rightCol = make('div', '', 'mw-handoff-picker-col mw-handoff-picker-col-settings');

    // 左栏：搜索 + 候选列表 + A2A 折叠入口
    const leftFoot = make('div', '', 'mw-handoff-picker-foot');
    if (draft.a2aEditorOpen) {
      const editor = make('div', '', 'mw-handoff-a2a-editor');
      const a2aRow = make('div', '', 'mw-handoff-a2a-row');
      const a2aInput = make('input');
      a2aInput.type = 'url';
      a2aInput.placeholder = '外部 A2A 地址（Agent Card 或 RPC URL）';
      a2aInput.className = 'mw-handoff-a2a-url-input';
      a2aInput.value = draft.a2aUrl || '';
      a2aInput.setAttribute('aria-label', '外部 A2A 智能体地址');
      a2aInput.addEventListener('input', () => { draft.a2aUrl = a2aInput.value; });
      a2aInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); void addA2aByUrl(draft, a2aInput.value, rerenderAll); }
      });
      const a2aBtn = btn(draft.a2aBusy ? '连接中…' : '添加 A2A', () => addA2aByUrl(draft, a2aInput.value, rerenderAll));
      a2aBtn.type = 'button';
      a2aBtn.className = 'mw-handoff-a2a-add-btn';
      a2aBtn.disabled = draft.a2aBusy;
      a2aRow.append(a2aInput, a2aBtn);
      editor.append(a2aRow);

      const statusRow = make('div', '', 'mw-handoff-self-a2a-row muted');
      const selfLabel = make('span', '本机 Hub 支持被外部 A2A 调用（Agent Card）');
      const copySelfBtn = btn('复制本机 A2A 地址', async () => {
        try {
          const st = await call('mwA2aStatus');
          await call('mwCopyMessage', st.cardUrl || st.url);
          selfLabel.textContent = '已复制本机 A2A Card 地址：' + (st.cardUrl || st.url);
        } catch (error) { onError?.(error.message); }
      });
      copySelfBtn.type = 'button';
      copySelfBtn.className = 'mw-handoff-copy-a2a';
      statusRow.append(selfLabel, copySelfBtn);
      editor.append(statusRow);
      leftFoot.append(editor);
    }
    const leftFootMain = make('div', '', 'mw-handoff-picker-foot-main');
    const a2aToggle = btn(draft.a2aEditorOpen ? '收起 A2A 输入' : '＋ 添加外部 A2A', () => {
      draft.a2aEditorOpen = !draft.a2aEditorOpen;
      refreshPicker(session);
      if (draft.a2aEditorOpen) document.querySelector(`${livePickerSelector(session.id)} .mw-handoff-a2a-url-input`)?.focus();
    });
    a2aToggle.type = 'button';
    a2aToggle.className = 'mw-handoff-a2a-toggle';
    a2aToggle.setAttribute('aria-expanded', String(Boolean(draft.a2aEditorOpen)));
    leftFootMain.append(a2aToggle, make('span', '同智能体限选1个 · ↑↓ 移动 · Enter 勾选', 'muted mw-handoff-picker-hint'));
    leftFoot.append(leftFootMain);
    const targetSplit = make('div', '', 'mw-handoff-target-split');
    const agentCol = make('div', '', 'mw-handoff-agent-col');
    const agentColHead = make('div', '', 'mw-handoff-subcol-head');
    agentColHead.append(make('span', '智能体'), make('span', `${allGroups.length}`, 'mw-handoff-subcol-meta'));
    agentCol.append(agentColHead, agentColList);

    const sessionCol = make('div', '', 'mw-handoff-session-col');
    const sessionColHead = make('div', '', 'mw-handoff-subcol-head');
    const activeLabel = activeTab === 'all' ? '全部会话' : `${TYPE_TAB_LABELS[activeTab] || activeTab} 会话`;
    const pickedInView = activeTab === 'all' ? draft.targets.length : draft.targets.filter(t => targetTabKey(t) === activeTab).length;
    sessionColHead.append(make('span', activeLabel), make('span', pickedInView > 0 ? `已选 ${pickedInView}` : '点击勾选', `mw-handoff-subcol-meta${pickedInView > 0 ? ' is-picked' : ''}`));
    sessionCol.append(sessionColHead, groupsHost);

    targetSplit.append(agentCol, sessionCol);
    leftCol.append(toolRow, targetSplit, leftFoot);

    // 右栏：完整交接设置（同一张卡片内展示，消除右侧空白与上下重复面板）
    const settingsBody = make('div', '', 'mw-handoff-picker-settings-body');
    settingsBody.append(buildOptionsSection(session, draft, rerenderAll));
    const rightFoot = make('div', '', 'mw-handoff-picker-foot mw-handoff-picker-settings-foot');
    const doneBtn = btn('完成', () => closePicker(draft, { focusComposer: true }));
    doneBtn.type = 'button';
    doneBtn.className = 'mw-handoff-picker-cancel';
    doneBtn.title = '关闭选择器（Esc 同效），保留已选目标与交接设置';
    rightFoot.append(make('span', '选好目标后在输入框补充任务说明再派发', 'muted mw-handoff-picker-hint'), doneBtn);
    rightCol.append(settingsBody, rightFoot);

    bodyGrid.append(leftCol, rightCol);
    panel.append(headRow, bodyGrid);
    return { panel, search };
  }

  function mountPickerPortal(session, anchorEl, draft, { checkFresh = false } = {}) {
    const prevActive = document.activeElement;
    const prevSearch = prevActive?.classList?.contains('mw-handoff-picker-search')
      ? { start: prevActive.selectionStart, end: prevActive.selectionEnd }
      : null;
    const prevOptAria = prevActive?.closest?.('.mw-handoff-options') ? prevActive.getAttribute('aria-label') : null;
    const prevTabKey = prevActive?.closest?.('.mw-handoff-agent-tab') ? prevActive.dataset.tabKey : null;
    unmountPickerPortal();

    const { panel, search } = buildPickerPanel(session, draft);
    const positionPanel = () => {
      if (!anchorEl.isConnected) return;
      const rect = anchorEl.getBoundingClientRect();
      const pane = anchorEl.closest('.mw-agent-session-detail-pane') || document.querySelector('.mw-agent-session-detail-pane');
      const margin = 12;
      const gap = 8;
      const paneW = pane ? pane.clientWidth + 120 : 0;
      const desired = Math.min(1120, Math.max(960, rect.width || 0, paneW || 960));
      const maxW = Math.max(320, window.innerWidth - margin * 2);
      const width = Math.max(Math.min(700, maxW), Math.min(desired, maxW));
      const left = Math.max(margin, Math.min(rect.left || margin, window.innerWidth - width - margin));
      const maxHeight = Math.max(240, Math.min(540, (rect.top || 500) - gap - 56));
      panel.style.left = `${Math.round(left)}px`;
      panel.style.width = `${Math.round(width)}px`;
      panel.style.bottom = `${Math.round(window.innerHeight - rect.top + gap)}px`;
      panel.style.maxHeight = `${Math.round(maxHeight)}px`;
    };
    document.body.append(panel);
    positionPanel();
    applyHighlight(panel);

    const ac = new AbortController();
    const pane = anchorEl.closest('.mw-agent-session-detail-pane') || document.querySelector('.mw-agent-session-detail-pane');
    window.addEventListener('resize', positionPanel, { signal: ac.signal });
    pane?.addEventListener('scroll', positionPanel, { passive: true, signal: ac.signal });
    const obs = new MutationObserver(() => {
      if (!draft.pickerOpen || !anchorEl.isConnected) cleanup();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      ac.abort();
      obs.disconnect();
      panel.remove();
      if (activePopoverCleanup === cleanup) activePopoverCleanup = null;
    }
    activePopoverCleanup = cleanup;

    if (prevSearch) {
      search.focus();
      try {
        const len = search.value.length;
        search.setSelectionRange(Math.min(prevSearch.start ?? len, len), Math.min(prevSearch.end ?? len, len));
      } catch {}
    }

    if (prevOptAria) {
      const match = [...panel.querySelectorAll('.mw-handoff-options [aria-label]')].find(el => el.getAttribute('aria-label') === prevOptAria);
      if (match) { try { match.focus({ preventScroll: true }); } catch {} }
    }
    if (prevTabKey) {
      const tabMatch = [...panel.querySelectorAll('.mw-handoff-agent-tab')].find(el => el.dataset.tabKey === prevTabKey);
      if (tabMatch) { try { tabMatch.focus({ preventScroll: true }); } catch {} }
    }

    const cached = targetsCache.get(`${session.id}|${draft.query}`);
    if (!cached || (checkFresh && Date.now() - (draft._targetsAt || 0) > 3000)) {
      fetchTargetsThenRender(session.id, draft, { force: true });
    }
    return panel;
  }

  function refreshPicker(session) {
    const draft = getDraft(session.id);
    draft._sourceSessionId = session.id;
    draft._refreshPicker = () => refreshPicker(session);
    draft._barRenderSeq = (draft._barRenderSeq || 0) + 1;
    const bar = document.querySelector(liveBarSelector(session.id));
    if (bar) {
      bar.classList.toggle('is-picker-open', Boolean(draft.pickerOpen));
      bar.querySelector('.mw-handoff-mention-btn')?.classList.toggle('is-active', Boolean(draft.pickerOpen));
    }
    if (draft.pickerOpen && bar) mountPickerPortal(session, bar, draft, { checkFresh: false });
    else unmountPickerPortal();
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
        acceptTask: draft.acceptTask !== false,
      });
      draft.targets = [];
      draft._autoMentions?.clear();
      draft._triggerFromTextarea = false;
      draft.pickerOpen = false;
      onDone?.(result);
      return result;
    } finally {
      busy = false;
    }
  }

  return { getDraft, isBusy, targetCount, selectedLabels, renderBar, startHandoff, handleTextareaKeydown, closePicker, refreshPicker };
}
