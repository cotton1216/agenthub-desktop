/**
 * 将 Codex exec --json 与豆包 --output-format stream-json 的逐行 JSON 事件
 * 归一化为实时进度快照：当前正在生成的文本、工具调用步骤、最终回复文本。
 * 不依赖外部模型或网络，纯本地解析。
 */

function compact(text, max = 240) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function toolInputSummary(input) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.description === 'string' && input.description) return compact(input.description, 120);
  if (typeof input.command === 'string') return compact(input.command, 180);
  if (typeof input.file_path === 'string') return compact(input.file_path, 180);
  if (typeof input.path === 'string') return compact(input.path, 180);
  if (typeof input.query === 'string') return compact(input.query, 140);
  try { return compact(JSON.stringify(input), 180); } catch { return ''; }
}

function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(b => (typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
  }
  return '';
}

export function createTurnStreamState() {
  return {
    sessionId: '',
    textBlocks: new Map(),
    thoughtTexts: new Map(),
    steps: [],
    stepIndex: new Map(),
    resultText: '',
    forked: false,
    forkThreadId: '',
    isError: false,
    errorMessage: '',
    sawEvent: false,
  };
}

function upsertStep(state, key, patch) {
  let idx = state.stepIndex.get(key);
  if (idx === undefined) {
    idx = state.steps.length;
    state.stepIndex.set(key, idx);
    state.steps.push({ key });
  }
  Object.assign(state.steps[idx], patch);
}

export function ingestTurnLine(state, adapter, line) {
  const raw = String(line || '').trim();
  if (!raw) return;
  let ev = null;
  try { ev = JSON.parse(raw); } catch { return; }
  if (!ev || typeof ev !== 'object') return;
  state.sawEvent = true;

  if (adapter === 'codex') {
    if (ev.type === 'thread.started' && ev.thread_id) state.sessionId = String(ev.thread_id);
    if (ev.type === 'thread.started' && ev.forkThreadId) { state.forked = true; state.forkThreadId = String(ev.forkThreadId); }
    if (ev.type === 'turn.started') upsertStep(state, 'turn', { kind: 'status', name: '轮次', title: 'Codex 开始处理本轮请求', status: 'running' });
    if (ev.type === 'turn.completed') upsertStep(state, 'turn', { kind: 'status', name: '轮次', title: 'Codex 完成本轮处理', status: 'done' });
    const item = ev.item;
    if (item && typeof item === 'object' && item.type) {
      const key = item.id || `item-${state.steps.length}`;
      const isDone = ev.type === 'item.completed' || item.status === 'completed';
      if (ev.type === 'item.delta' && item.type === 'agent_message' && typeof ev.delta === 'string') {
        state.textBlocks.set(key, (state.textBlocks.get(key) || '') + ev.delta);
        return;
      }
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        state.textBlocks.set(key, item.text);
        if (isDone) state.textBlocks.set(key, item.text);
      } else if (item.type === 'reasoning') {
        const text = item.text || blockText(item.summary) || '';
        if (text.trim()) upsertStep(state, key, { kind: 'thinking', name: '思考', title: compact(text, 220), status: isDone ? 'done' : 'running' });
      } else if (item.type === 'command_execution') {
        upsertStep(state, key, {
          kind: 'tool', name: '命令', title: compact(item.command || '执行命令', 200),
          detail: item.aggregated_output ? compact(item.aggregated_output, 260) : '',
          status: item.status === 'failed' || item.exit_code > 0 ? 'failed' : (isDone ? 'done' : 'running'),
        });
      } else if (item.type === 'file_change') {
        upsertStep(state, key, { kind: 'tool', name: '文件变更', title: compact(blockText(item.changes) || item.path || '修改文件', 200), status: isDone ? 'done' : 'running' });
      } else if (item.type !== 'todo_list') {
        upsertStep(state, key, { kind: 'tool', name: String(item.type), title: compact(item.tool || item.name || item.type, 160), status: isDone ? 'done' : 'running' });
      }
    }
    return;
  }

  if (adapter === 'doubao-acp' || adapter === 'dsh-acp') {
    if (ev.sessionId) state.sessionId = String(ev.sessionId);
    if (ev.acpFallbackNote) {
      upsertStep(state, 'acp-fallback', { kind: 'status', name: '通道', title: compact(String(ev.acpFallbackNote), 200), status: 'done' });
      return;
    }
    const update = ev.update;
    if (!update || typeof update !== 'object') {
      // dsh headless 兜底通道的 NDJSON 事件：session / status / final / error。
      if (adapter === 'dsh-acp') {
        if (ev.type === 'session') return;
        if (ev.type === 'status' && ev.phase) {
          upsertStep(state, 'dsh-status', {
            kind: 'status', name: '状态',
            title: compact('dsh ' + ev.phase + (ev.turn ? ` #${ev.turn}` : '') + (ev.step ? ` step ${ev.step}` : ''), 160),
            status: ev.phase === 'turn_end' ? 'done' : 'running',
          });
          return;
        }
        if (ev.type === 'final') {
          if (typeof ev.text === 'string' && ev.text) state.textBlocks.set('dsh-final', ev.text);
          if (ev.reason?.kind === 'error' || ev.reason?.error) {
            state.isError = true;
            state.errorMessage = String(ev.reason?.error?.message || ev.reason?.message || 'dsh headless 执行失败');
          }
          return;
        }
        if (ev.type === 'error') {
          state.isError = true;
          state.errorMessage = String(ev.message || 'dsh headless 执行失败');
          return;
        }
      }
      // 非 ACP update 行（含 type 字段）按下方豆包 stream-json 解析，供未入 ACP 索引会话回退 runCliTurn 时使用。
      if (!ev.type) return;
    } else {
    const kind = update.sessionUpdate;
    const textOf = c => (typeof c === 'string' ? c : (c && typeof c.text === 'string' ? c.text : blockText(c)));
    const finishThinking = () => {
      for (const step of state.steps) if (step.kind === 'thinking' && step.status === 'running') step.status = 'done';
    };
    if (kind === 'agent_message_chunk') {
      const text = textOf(update.content);
      if (text) {
        finishThinking();
        const key = 'acp:' + (update.messageId || 'main');
        state.textBlocks.set(key, (state.textBlocks.get(key) || '') + text);
      }
      return;
    }
    if (kind === 'agent_thought_chunk') {
      const text = textOf(update.content);
      if (text.trim()) {
        const key = String(update.messageId || 'main');
        const next = (state.thoughtTexts.get(key) || '') + text;
        state.thoughtTexts.set(key, next);
        upsertStep(state, 'acp-think:' + key, { kind: 'thinking', name: '思考', title: compact(next, 220), status: 'running' });
      }
      return;
    }
    if (kind === 'tool_call') {
      finishThinking();
      const toolCallId = String(update.toolCallId || state.steps.length);
      const status = update.status === 'completed' ? 'done' : update.status === 'failed' ? 'failed' : 'running';
      const label = update.kind === 'execute' ? '命令' : update.kind === 'read' || update.kind === 'edit' || update.kind === 'write' ? '文件' : update.kind === 'search' ? '搜索' : '工具';
      const patch = { kind: 'tool', name: label, title: compact(update.title || toolInputSummary(update.rawInput) || '工具调用', 200), status };
      const summary = toolInputSummary(update.rawInput);
      if (summary) patch.detail = summary;
      upsertStep(state, 'tool:' + toolCallId, patch);
      return;
    }
    if (kind === 'tool_call_update') {
      const toolCallId = String(update.toolCallId || '');
      const patch = {};
      if (update.status) patch.status = update.status === 'completed' ? 'done' : update.status === 'failed' ? 'failed' : 'running';
      const output = textOf(update.content) || (typeof update.rawOutput === 'string' ? update.rawOutput : '');
      if (output.trim()) patch.detail = compact(output, 280);
      if (Object.keys(patch).length) upsertStep(state, 'tool:' + toolCallId, patch);
      return;
    }
    return;
    }
  }

  // 豆包 stream-json
  if (ev.session_id && !state.sessionId) state.sessionId = String(ev.session_id);
  if (ev.type === 'system' && ev.subtype === 'init') {
    state.sessionId = String(ev.session_id || state.sessionId || '');
    return;
  }
  if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta') {
    const delta = ev.event.delta || {};
    const index = Number(ev.event.index) || 0;
    const key = `${ev.message_id || 'msg'}:${index}`;
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      state.textBlocks.set(key, (state.textBlocks.get(key) || '') + delta.text);
    }
    return;
  }
  if (ev.type === 'assistant' && ev.message) {
    const msgId = ev.message.id || `${state.steps.length}`;
    const content = Array.isArray(ev.message.content) ? ev.message.content : [];
    content.forEach((block, i) => {
      if (!block || typeof block !== 'object') return;
      if (block.type === 'text' && typeof block.text === 'string') {
        state.textBlocks.set(`${msgId}:${i}`, block.text);
      } else if (block.type === 'tool_use') {
        const cmd = block.name === 'Bash' && block.input?.command ? compact(block.input.command, 200) : '';
        upsertStep(state, `tool:${block.id || i}`, {
          kind: 'tool',
          name: String(block.name || '工具'),
          title: cmd || toolInputSummary(block.input) || String(block.name || '工具调用'),
          status: 'running',
        });
      } else if (block.type === 'thinking' || block.type === 'reasoning') {
        const text = block.thinking || block.text || '';
        if (String(text).trim()) upsertStep(state, `think:${msgId}:${i}`, { kind: 'thinking', name: '思考', title: compact(text, 220), status: 'done' });
      }
    });
    return;
  }
  if (ev.type === 'user' && ev.message) {
    const content = Array.isArray(ev.message.content) ? ev.message.content : [];
    for (const block of content) {
      if (block?.type === 'tool_result') {
        const detail = blockText(block.content);
        upsertStep(state, `tool:${block.tool_use_id}`, {
          detail: compact(detail, 280),
          status: block.is_error ? 'failed' : 'done',
        });
      }
    }
    return;
  }
  if (ev.type === 'result') {
    if (ev.session_id) state.sessionId = String(ev.session_id);
    if (ev.is_error === false || ev.subtype === 'success') {
      state.resultText = typeof ev.result === 'string' ? ev.result : String(ev.result?.content ?? '').trim();
    } else {
      state.isError = true;
      state.errorMessage = String(ev.errors?.[0] || ev.error?.message || (typeof ev.result === 'string' ? ev.result : ev.subtype) || '执行失败');
    }
  }
}

export function streamStateSnapshot(state) {
  const texts = [...state.textBlocks.values()].map(t => String(t || '').trim()).filter(Boolean);
  const currentText = texts.length ? texts[texts.length - 1] : '';
  const runningTool = [...state.steps].reverse().find(s => s.kind === 'tool' && s.status === 'running');
  return {
    sessionId: state.sessionId,
    currentText,
    steps: state.steps.slice(-40).map(s => ({ kind: s.kind, name: s.name, title: s.title || '', detail: s.detail || '', status: s.status || 'done' })),
    stepCount: state.steps.length,
    runningTool: runningTool ? `${runningTool.name}：${runningTool.title}` : '',
    forked: Boolean(state.forked),
    forkThreadId: state.forkThreadId || '',
  };
}

export function liveProgressMarkdown(state) {
  const snap = streamStateSnapshot(state);
  const recentTools = state.steps.filter(s => s.kind === 'tool').slice(-8);
  const lines = [];
  if (recentTools.length) {
    for (const s of recentTools) {
      const mark = s.status === 'running' ? '⏳' : s.status === 'failed' ? '✗' : '✓';
      lines.push(`- ${mark} \`${s.name}\` ${s.title}${s.detail ? `\n  > ${s.detail}` : ''}`);
    }
    lines.push('');
  }
  if (snap.currentText) lines.push(snap.currentText);
  else if (!lines.length) lines.push('正在通过本机 CLI 思考与执行…');
  lines.push('', '---', `*实时同步中${snap.stepCount ? ` · 已执行 ${snap.stepCount} 个过程事件` : ''}，可随时点击「打断」停止*`);
  return lines.join('\n').slice(0, 18000);
}
