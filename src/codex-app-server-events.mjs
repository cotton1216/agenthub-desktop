/**
 * 将 Codex app-server JSON-RPC 通知转换为 Codex exec --json 风格事件对象，
 * 供 createLiveTurnTracker / ingestTurnLine 复用同一套实时进度解析与 Markdown 渲染。
 * 纯函数、无副作用；不认识的 method 返回 null。
 */

function reasoningText(item) {
  if (typeof item?.text === 'string' && item.text.trim()) return item.text;
  if (Array.isArray(item?.summary)) {
    return item.summary
      .map(entry => (typeof entry === 'string' ? entry : (entry?.text || '')))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

function commandText(command) {
  if (typeof command === 'string' && command.trim()) return command;
  if (Array.isArray(command)) return command.join(' ');
  if (command && typeof command === 'object') return command.command || command.text || JSON.stringify(command);
  return '执行命令';
}

export function appServerItemToExecItem(item, completed) {
  if (!item || typeof item !== 'object') return null;
  const status = completed ? 'completed' : (item.status || 'in_progress');
  const id = item.id || undefined;
  switch (item.type) {
    case 'agentMessage':
      return { id, type: 'agent_message', text: typeof item.text === 'string' ? item.text : '', status };
    case 'reasoning':
      return { id, type: 'reasoning', text: reasoningText(item), status };
    case 'commandExecution':
    case 'command_execution':
      return {
        id,
        type: 'command_execution',
        command: commandText(item.command),
        aggregated_output: item.aggregatedOutput ?? item.aggregated_output ?? '',
        exit_code: item.exitCode ?? item.exit_code ?? (item.status === 'failed' ? 1 : 0),
        status,
      };
    case 'fileChange':
    case 'file_change': {
      const paths = Array.isArray(item.changes)
        ? item.changes.map(c => (typeof c === 'string' ? c : (c?.path || c?.kind || ''))).filter(Boolean).join(', ')
        : '';
      return { id, type: 'file_change', path: paths || item.path || '修改文件', status };
    }
    default:
      return { ...item, id, status };
  }
}

export function appServerNotificationToTurnLine(method, params) {
  if (!params || typeof params !== 'object') return null;
  if (method === 'thread/started') {
    const threadId = params.threadId || params.thread?.id;
    return threadId ? { type: 'thread.started', thread_id: String(threadId) } : null;
  }
  if (method === 'turn/started') return { type: 'turn.started' };
  if (method === 'turn/completed') return { type: 'turn.completed' };
  if (method === 'item/agentMessage/delta' && params.itemId && typeof params.delta === 'string') {
    return { type: 'item.delta', item: { id: params.itemId, type: 'agent_message' }, delta: params.delta };
  }
  if (method === 'item/started' || method === 'item/completed') {
    const item = appServerItemToExecItem(params.item, method === 'item/completed');
    return item ? { type: method, item } : null;
  }
  return null;
}
