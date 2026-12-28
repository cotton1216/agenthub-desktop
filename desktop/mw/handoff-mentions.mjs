// 会话交接 @ 提及的正文插入/替换/移除纯函数，供选择器组件与页面输入框共用

export function mentionToken(label) {
  const clean = String(label || '').trim().replace(/\s+/g, ' ');
  return clean ? '@' + clean : '';
}

// 光标前是否处于 @ 触发段（行首或空白/左括号后的 @ + 非空白过滤词），返回 { start, end, query } 或 null
export function activeAtTrigger(text, caret) {
  const value = String(text || '');
  const pos = Math.max(0, Math.min(Number(caret ?? value.length), value.length));
  const before = value.slice(0, pos);
  const match = /(?:^|[\s(（，,])@([^\s@]{0,60})$/.exec(before);
  if (!match) return null;
  const start = match.index + match[0].lastIndexOf('@');
  return { start, end: pos, query: match[1] };
}

// 选中目标：有触发段则把 @触发词 替换为 @名称 + 空格，否则在光标处插入 @名称（按需补空格），返回新文本与新光标
export function insertHandoffMention(text, caret, label) {
  const value = String(text || '');
  const token = mentionToken(label);
  if (!token) return { text: value, caret: Math.min(value.length, Math.max(0, Number(caret ?? value.length))), token: '' };
  const pos = Math.max(0, Math.min(Number(caret ?? value.length), value.length));
  const trigger = activeAtTrigger(value, pos);
  if (trigger) {
    const snippet = token + ' ';
    return {
      text: value.slice(0, trigger.start) + snippet + value.slice(trigger.end),
      caret: trigger.start + snippet.length,
      token,
    };
  }
  const lead = pos > 0 && !/\s/.test(value[pos - 1]) ? ' ' : '';
  const tail = pos < value.length && /\s/.test(value[pos]) ? '' : ' ';
  const snippet = lead + token + tail;
  return {
    text: value.slice(0, pos) + snippet + value.slice(pos),
    caret: pos + snippet.length,
    token,
  };
}

// 取消选择/移除胶囊：删除最后一次插入的完整 token（按空白边界匹配，避免误伤前缀相同的更长名称），返回删除位置或 -1
export function removeHandoffMention(text, label) {
  const value = String(text || '');
  const token = mentionToken(label);
  if (!token) return { text: value, removed: false, index: -1, caret: value.length };
  let found = -1;
  let from = 0;
  while (from <= value.length) {
    const idx = value.indexOf(token, from);
    if (idx < 0) break;
    const beforeOk = idx === 0 || /\s/.test(value[idx - 1]);
    const afterIdx = idx + token.length;
    const afterChar = value[afterIdx];
    const afterOk = afterIdx >= value.length || /\s/.test(afterChar);
    if (beforeOk && afterOk) found = idx;
    from = idx + 1;
  }
  if (found < 0) return { text: value, removed: false, index: -1, caret: value.length };
  const tokenEnd = found + token.length;
  const end = value[tokenEnd] === ' ' ? tokenEnd + 1 : tokenEnd;
  let start = found;
  if (end === tokenEnd && start > 0 && value[start - 1] === ' ') start -= 1;
  const next = value.slice(0, start) + value.slice(end);
  return { text: next, removed: true, index: start, caret: Math.min(start, next.length) };
}

// 校验交接正文是否除 @ 目标/提及外还包含真实任务说明
export function hasHandoffTaskText(text, labels = []) {
  let value = String(text || '');
  for (const label of labels) {
    const token = mentionToken(label);
    if (token) value = value.split(token).join(' ');
  }
  return value.replace(/@[^\s@]+/g, ' ').trim().length > 0;
}
