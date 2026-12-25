// 从会话消息文本里提取本地/相对图片路径候选（支持 Path:、文件路径：、行内代码路径、独立路径行与文件名）
const EXT = '(?:png|jpe?g|webp|gif|svg)';
const EXT_RE = new RegExp(`\\.${EXT}$`, 'i');
const ABSISH_RE = new RegExp(`^(?:file://|\\/|~\\/|\\.\\.?\\/)[^\\n]*\\.${EXT}$`, 'i');

function cleanCandidate(raw) {
  let v = String(raw || '').trim();
  if ((v.startsWith('`') && v.endsWith('`')) || (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1).trim();
  }
  v = v.replace(/[。；，,;]+$/, '').trim();
  // 尾部闭合括号若在路径主体外（如「（详见 /a.png）」）剥掉一层
  if (v.endsWith('）') && EXT_RE.test(v.slice(0, -1))) v = v.slice(0, -1).trim();
  return v;
}

export function extractImagePaths(text, { max = 6 } = {}) {
  const out = [];
  const seen = new Set();
  const push = v => {
    const c = cleanCandidate(v);
    if (!c || c.length > 1024 || !EXT_RE.test(c)) return;
    const key = c.replace(/^file:\/\//i, '').replace(/\/+/g, '/');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  const s = String(text || '');
  // 1. 行内代码中的路径（如 文件路径：`/Users/.../山水图.svg`）
  for (const m of s.matchAll(/`([^`\n]{2,600})`/g)) push(m[1]);

  // 2. 标签前缀（Path: / 文件路径： / 图片路径： 等，可出现在行首或「xxx.png Path: ...」行中）
  for (const m of s.matchAll(/(?:文件路径|图片路径|保存路径|输出路径|图片地址|路径|Path|Image\s*path)\s*[*_]*\s*[:：]\s*([^\n]+)/gi)) {
    const rest = m[1];
    const code = rest.match(/`([^`]+)`/);
    if (code) { push(code[1]); continue; }
    const p = rest.match(new RegExp(`((?:file:\\/\\/|\\/|~\\/|\\.\\.?\\/)[^\\n\`"'<>，。；]*?\\.${EXT})(?=$|[\\s，。；)）])`, 'i'));
    if (p) push(p[1]);
    else push(rest);
  }

  // 3. 独立成行的图片路径或文件名（如单独一行「山水图.svg」或「/abs/a.png」）
  for (const line of s.split(/\r?\n/)) {
    const t = line.trim().replace(/^[-*•]\s+/, '').trim();
    if (!t || t.length > 1024) continue;
    if (ABSISH_RE.test(cleanCandidate(t))) push(t);
    else if (new RegExp(`^[^\\s/\\\\]{1,160}\\.${EXT}$`, 'i').test(t)) push(t);
  }


  return out.slice(0, max);
}
