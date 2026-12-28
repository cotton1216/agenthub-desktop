import MarkdownIt from 'markdown-it';

/**
 * 云端网页控制台专用消息富文本渲染器（纯 Node、无 DOM、可打包进单文件中继）。
 * 安全原则：
 * - html:false：消息中的原始 HTML / <script> / 事件属性一律转义成文本，不进入 DOM；
 * - 自定义 link_open / image / cloud_img 渲染规则：再次校验 URL 协议白名单（链接仅 http/https/mailto，
 *   图片仅 https 或 raster data:image），外链强制 target=_blank + rel=noopener noreferrer nofollow；
 * - 所有自定义 token 渲染只拼接固定标签 + escapeHtml 后的文本，绝不把原始输入当作 HTML 拼入；
 * - 客户端只需把返回的 html 插入 .bubble-body，并依靠事件委托实现复制代码与图片放大（零内联脚本，兼容严格 CSP）。
 */

const escHtml = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function isSafeHref(href) {
  const raw = String(href || '').trim();
  if (!raw) return false;
  // 去除可能用来绕过检测的控制字符/空白再判协议
  const compact = raw.replace(/[\u0000-\u0020]+/g, '');
  if (/^(?:javascript|vbscript|data|file|blob):/i.test(compact)) return false;
  if (/^(?:https?:\/\/|mailto:)/i.test(raw)) return true;
  return false;
}

const CLOUD_BLOB_RE = /^cloud-blob:([a-f0-9]{64})$/;
const TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export function isSafeImageSrc(src) {
  const raw = String(src || '').trim();
  if (!raw) return false;
  if (CLOUD_BLOB_RE.test(raw)) return true; // 云端私有附件，前端通过带 Bearer 的 fetch 转 blob: objectURL 展示
  const compact = raw.replace(/[\u0000-\u0020]+/g, '');
  if (/^https:\/\//i.test(compact) && !/[<>"]/.test(raw)) return true;
  // 仅允许常见光栅 base64 data URI（明确拒绝 SVG / HTML）
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(raw) && raw.length <= 3_500_000) return true;
  return false;
}

/** 与桌面端 isImageLinkSource 对齐：识别指向图片本身的链接（含火山 ~tplv 参数） */
export function isImageLinkSource(src) {
  const raw = String(src || '').trim();
  if (!raw || /^(?:javascript|vbscript|mailto|tel|data):/i.test(raw)) return false;
  const base = raw.split(/[?#]/)[0];
  let decoded = base;
  try { decoded = decodeURIComponent(base); } catch {}
  return /\.(?:png|jpe?g|webp|gif)$/i.test(decoded) || /\.(?:png|jpe?g|webp|gif)~[^/]*$/i.test(decoded);
}

const KEYWORDS = {
  javascript: new Set('as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch throw try typeof void while with yield interface type enum implements readonly namespace declare abstract private protected public true false null undefined this'.split(' ')),
  typescript: null, // 初始化时指向 javascript 超集
  python: new Set('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self cls match case'.split(' ')),
  bash: new Set('if then else elif fi for in do done while until case esac function select time coproc local export readonly declare return break continue shift set unset trap echo cd'.split(' ')),
  json: new Set('true false null'.split(' ')),
  java: new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while record var true false null'.split(' ')),
  sql: new Set('select from where group by order having limit offset insert into values update set delete create table alter drop index join left right inner outer full on as and or not null is in exists between like union all distinct count sum avg max min case when then else end begin commit rollback'.split(' ')),
  yaml: new Set('true false null yes no on off'.split(' ')),
  css: new Set('important inherit initial unset var calc rgba url media supports keyframes from to and or not only screen'.split(' ')),
  go: new Set('break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var nil true false string int int64 int32 uint bool error'.split(' ')),
  rust: new Set('as break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return static struct super trait true type unsafe use where while self Self Option Some None Result Ok Err'.split(' ')),
  kotlin: new Set('package import fun class object interface val var when if else for while do try catch finally throw return break continue in is as out vararg override private public protected internal companion data sealed abstract open final init constructor this super null true false Unit String Int Boolean'.split(' ')),
  html: new Set('script style div span p a img table thead tbody tr td th ul ol li h1 h2 h3 h4 h5 h6 section article header footer button input form label nav main code pre blockquote'.split(' ')),
  cpp: new Set('auto bool break case catch char class const constexpr continue default delete do double else enum explicit export extern false float for friend goto if inline int long mutable namespace new nullptr operator private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while'.split(' ')),
};
KEYWORDS.typescript = new Set([...KEYWORDS.javascript, 'interface', 'type', 'enum', 'implements', 'readonly', 'namespace', 'declare', 'abstract', 'private', 'protected', 'public']);

const LANG_ALIAS = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  py: 'python', python3: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash',
  kt: 'kotlin', kts: 'kotlin', yml: 'yaml', rs: 'rust', golang: 'go',
  c: 'cpp', 'c++': 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp',
  html: 'html', xml: 'html', vue: 'html', svg: 'html', scss: 'css', jsonc: 'json',
};

export function normalizeLang(lang) {
  const k = String(lang || '').trim().toLowerCase().replace(/^language-/, '');
  return LANG_ALIAS[k] || k;
}

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeWith(s) { return String(s).replace(/[&<>"']/g, ch => ESC_MAP[ch]); }

/**
 * 轻量安全语法高亮：先按 token 边界切分，每段只做 escapeHtml 后包裹固定 span class，
 * 绝不在已转义的 HTML 实体上做正则替换，避免破坏 &quot; 等实体。
 */
export function highlightCode(code, langRaw) {
  const text = String(code ?? '');
  const lang = normalizeLang(langRaw);
  if (text.length > 200_000 || !KEYWORDS[lang]) return escapeWith(text);
  const kw = KEYWORDS[lang];
  let tokenRe;
  if (lang === 'python' || lang === 'bash' || lang === 'yaml') {
    tokenRe = /(#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d[\w.]*\b)|([A-Za-z_][A-Za-z0-9_]*)/gm;
  } else if (lang === 'sql') {
    tokenRe = /(--.*$)|('(?:''|[^'])*')|(\b\d[\w.]*\b)|([A-Za-z_][A-Za-z0-9_]*)/gm;
  } else {
    tokenRe = /(\/\/.*$|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\b0x[\da-fA-F]+\b|\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)/gm;
  }
  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) out += escapeWith(text.slice(last, m.index));
    const val = m[0];
    if (m[1] !== undefined) out += '<span class="tok-com">' + escapeWith(val) + '</span>';
    else if (m[2] !== undefined) out += '<span class="tok-str">' + escapeWith(val) + '</span>';
    else if (m[3] !== undefined) out += '<span class="tok-num">' + escapeWith(val) + '</span>';
    else if (lang === 'json' && m[4] !== undefined) out += '<span class="tok-key">' + escapeWith(val) + '</span>';
    else if (kw.has(val)) out += '<span class="tok-kw">' + escapeWith(val) + '</span>';
    else if (m[4] !== undefined && /^\s*\(/.test(text.slice(m.index + val.length))) out += '<span class="tok-fn">' + escapeWith(val) + '</span>';
    else out += escapeWith(val);
    last = m.index + val.length;
    if (m.index === tokenRe.lastIndex) tokenRe.lastIndex++;
  }
  if (last < text.length) out += escapeWith(text.slice(last));
  return out;
}

/* ---------------- Codex 自动规划 / 心跳消息（与桌面 automation-format 同规则） ---------------- */

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tagValue(inner, tag) {
  const m = String(inner || '').match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

function isInsideCodeFence(textBefore) {
  const fences = String(textBefore || '').match(/^[ \t]*```/gm);
  return Boolean(fences && fences.length % 2 === 1);
}

export function parseAutomationMessage(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('<external_automation_run>') && raw.endsWith('</external_automation_run>')) {
    const inner = raw.slice('<external_automation_run>'.length, -'</external_automation_run>'.length);
    const instructions = tagValue(inner, 'instructions');
    return instructions ? { kind: 'instruction', instructions } : null;
  }
  if (!raw.includes('<heartbeat>') || !raw.endsWith('</heartbeat>')) return null;
  const re = /<heartbeat>([\s\S]*?)<\/heartbeat>/g;
  let m;
  let found = null;
  while ((m = re.exec(raw)) !== null) {
    const linePrefix = raw.slice(raw.lastIndexOf('\n', m.index - 1) + 1, m.index);
    if (linePrefix.trim() !== '') continue;
    if (raw.slice(m.index + m[0].length).trim() !== '') continue;
    if (isInsideCodeFence(raw.slice(0, m.index))) continue;
    const decision = tagValue(m[1], 'decision');
    const message = tagValue(m[1], 'message');
    if (!decision || !message) continue;
    found = { kind: 'heartbeat', before: raw.slice(0, m.index).trim(), decision, message };
  }
  return found;
}

function decisionBadge(decision) {
  const upper = String(decision || '').trim().toUpperCase();
  if (upper === 'DONT_NOTIFY') return '<span class="md-auto-pill is-silent">静默</span>';
  if (upper === 'NOTIFY') return '<span class="md-auto-pill is-notify">需通知</span>';
  return '<span class="md-auto-pill">' + escHtml(decision || '已记录') + '</span>';
}

function createMarkdown() {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: false,
  });

  // markdown-it 的 validateLink 同时供链接与图片前置过滤使用：放宽到安全图片，链接在下方 link_open 再收紧回 http/https/mailto
  md.validateLink = url => isSafeHref(url) || isSafeImageSrc(url);

  // 链接：强制新窗口 + 严格 rel，非法协议降级为普通 span（close 同步配对）
  md.renderer.rules.link_open = function(tokens, idx, options, env, self) {
    const t = tokens[idx];
    const href = t.attrGet('href') || '';
    if (!isSafeHref(href)) {
      t.meta = Object.assign({}, t.meta, { badLink: true });
      return '<span class="md-text-link">';
    }
    t.attrSet('target', '_blank');
    t.attrSet('rel', 'noopener noreferrer nofollow');
    return self.renderToken(tokens, idx, options);
  };
  md.renderer.rules.link_close = function(tokens, idx, options, env, self) {
    if (tokens[idx].meta && tokens[idx].meta.badLink) return '</span>';
    return self.renderToken(tokens, idx, options);
  };

  function renderImg(src, alt) {
    const raw = String(src || '').trim();
    const blobM = CLOUD_BLOB_RE.exec(raw);
    if (blobM) {
      return '<img class="md-img md-blob-img is-blob-loading" data-blob-sha="' + blobM[1] + '" src="' + TRANSPARENT_PX +
        '" alt="' + escHtml(alt || '云端图片') + '" title="' + escHtml(alt || '') + '" loading="lazy" referrerpolicy="no-referrer">';
    }
    if (!isSafeImageSrc(raw)) return '<span class="md-image-alt">图片：' + escHtml(alt || src) + '</span>';
    return '<img class="md-img" src="' + escHtml(raw) + '" alt="' + escHtml(alt || '图片') + '" title="' + escHtml(alt || '') + '" loading="lazy" referrerpolicy="no-referrer">';
  }

  md.renderer.rules.image = (tokens, idx) => {
    const t = tokens[idx];
    const src = t.attrGet('src') || '';
    const alt = tokens[idx].content || t.attrGet('alt') || '';
    return renderImg(src, alt);
  };

  // 自定义 token：图片卡片（支持 [Image](url) 链接与 <image url="..."> 标签统一输出 <img>）
  md.renderer.rules.cloud_img = (tokens, idx) => {
    const t = tokens[idx];
    return renderImg(t.meta?.src || '', t.meta?.alt || '');
  };

  // 自定义 token：云端附件芯片（点击由网页端 JS 事件委托预览或下载）
  md.renderer.rules.cloud_file = (tokens, idx) => {
    const t = tokens[idx];
    const sha = escHtml(t.meta?.sha || '');
    const label = escHtml(t.meta?.label || t.content || '云端附件');
    return '<span class="md-art-link" role="button" tabindex="0" data-blob-sha="' + sha + '" title="点击预览或下载云端附件"><span class="md-art-clip">附件</span>' + label + '</span>';
  };

  // 自定义 token：任务清单勾选框（纯 CSS 小方框，无表单控件）
  md.renderer.rules.task_box = (tokens, idx) => tokens[idx].meta?.checked
    ? '<span class="md-task-box is-checked" aria-label="已完成">✓</span>'
    : '<span class="md-task-box" aria-label="未完成"></span>';

  // 代码块：语言标签 + 复制按钮（按钮文案固定，复制逻辑在 app.js 事件委托中读取 pre code 文本）
  md.renderer.rules.fence = (tokens, idx) => {
    const t = tokens[idx];
    const info = String(t.info || '').trim();
    const rawLang = info ? info.split(/\s+/)[0] : '';
    const lang = normalizeLang(rawLang);
    if (lang === 'math' || lang === 'latex' || lang === 'tex') {
      return '<div class="md-math-block">' + escHtml(t.content.replace(/\n$/, '')) + '</div>\n';
    }
    const codeHtml = highlightCode(t.content.replace(/\n$/, ''), lang);
    const langLabel = escHtml(rawLang || 'text');
    return '<div class="md-code"><div class="md-code-head"><span class="md-code-lang">' + langLabel + '</span>' +
      '<button type="button" class="md-copy-btn">复制代码</button></div>' +
      '<pre class="md-pre"><code>' + codeHtml + '</code></pre></div>\n';
  };

  // 表格横向滚动容器
  md.renderer.rules.table_open = () => '<div class="md-table-wrap"><table class="md-table">\n';
  md.renderer.rules.table_close = () => '</table></div>\n';

  // 数学公式：放在 backticks 之后（避免吃掉行内代码里的 $），emphasis 之前（避免 a_1 被解析成斜体）
  md.inline.ruler.after('backticks', 'cloud_math', (state, silent) => {
    const src = state.src;
    if (src[state.pos] !== '$') return false;
    if (src[state.pos + 1] === '$') {
      const end = src.indexOf('$$', state.pos + 2);
      if (end < 0) return false;
      const content = src.slice(state.pos + 2, end).trim();
      if (!content || content.length > 20_000) return false;
      if (!silent) {
        const tok = state.push('math_block_inline', 'code', 0);
        tok.content = content;
      }
      state.pos = end + 2;
      return true;
    }
    const rest = src.slice(state.pos + 1);
    const m = rest.match(/^([^\s$][^\n$]*?[^\s$]|[^\s$])\$/);
    if (!m) return false;
    if (!silent) {
      const tok = state.push('math_inline', 'code', 0);
      tok.content = m[1];
    }
    state.pos += m[1].length + 2;
    return true;
  });
  md.renderer.rules.math_inline = (tokens, idx) => '<code class="md-math-inline">' + escHtml(tokens[idx].content) + '</code>';
  md.renderer.rules.math_block_inline = (tokens, idx) => '<code class="md-math-block">' + escHtml(tokens[idx].content) + '</code>';

  // <image url="https://..."/> / <image src='...'/> 标签（豆包 / 如意附件语法；代码块与行内代码不会走到这里）
  md.inline.ruler.after('cloud_math', 'cloud_image_tag', (state, silent) => {
    if (!state.src.startsWith('<image', state.pos)) return false;
    const tail = state.src.slice(state.pos, state.pos + 600);
    const m = tail.match(/^<image\s+[^<>]*?(?:url|src)\s*=\s*("([^"]+)"|'([^']+)')[^<>]*?\/?\s*>/i);
    if (!m) return false;
    const url = m[2] || m[3] || '';
    if (!isSafeImageSrc(url)) return false;
    if (!silent) {
      const tok = state.push('cloud_img', 'img', 0);
      tok.meta = { src: url, alt: '图片' };
    }
    state.pos += m[0].length;
    return true;
  });

  // 核心后处理：同步坏链接配对闭标签；[Image](https://...png) 转图片 token；列表首项 [ ]/[x] 转任务框
  md.core.ruler.push('cloud_post_tokens', state => {
    for (const blockTok of state.tokens) {
      if (blockTok.type !== 'inline' || !blockTok.children) continue;
      const kids = blockTok.children;
      const linkStack = [];
      for (const t of kids) {
        if (t.type === 'link_open') linkStack.push(Boolean(t.meta && t.meta.badLink));
        else if (t.type === 'link_close') {
          const bad = linkStack.pop();
          if (bad) t.meta = Object.assign({}, t.meta, { badLink: true });
        }
      }
      for (let i = 0; i < kids.length; i++) {
        if (kids[i].type === 'link_open') {
          const href = kids[i].attrGet('href') || '';
          let closeIdx = -1;
          let depth = 1;
          for (let j = i + 1; j < kids.length; j++) {
            if (kids[j].type === 'link_open') depth++;
            else if (kids[j].type === 'link_close') { depth--; if (depth === 0) { closeIdx = j; break; } }
          }
          if (closeIdx > i) {
            const innerText = kids.slice(i + 1, closeIdx).map(x => x.content || '').join('').trim();
            const blobM = CLOUD_BLOB_RE.exec(href);
            if (blobM) {
              const fileTok = new state.Token('cloud_file', '', 0);
              fileTok.meta = { sha: blobM[1], label: innerText || '云端附件' };
              fileTok.content = innerText || '云端附件';
              kids.splice(i, closeIdx - i + 1, fileTok);
            } else if (isImageLinkSource(href) || (/^(?:image|screenshot|photo|picture|图片|截图)$/i.test(innerText) && isSafeImageSrc(href))) {
              const imgTok = new state.Token('cloud_img', '', 0);
              imgTok.meta = { src: href, alt: innerText || '图片' };
              kids.splice(i, closeIdx - i + 1, imgTok);
            } else if (!isSafeHref(href)) {
              kids[i].meta = Object.assign({}, kids[i].meta, { badLink: true });
              kids[closeIdx].meta = Object.assign({}, kids[closeIdx].meta, { badLink: true });
            }
          }
        }
      }
      // 任务列表检测：inline 前紧邻的是 paragraph_open（或直接是 list_item_open）
      const parentIdx = state.tokens.indexOf(blockTok);
      let listOpenIdx = -1;
      for (let back = 1; back <= 3 && parentIdx - back >= 0; back++) {
        const t = state.tokens[parentIdx - back];
        if (t.type === 'list_item_open') { listOpenIdx = parentIdx - back; break; }
        if (t.type !== 'paragraph_open') break;
      }
      if (listOpenIdx >= 0 && kids[0] && kids[0].type === 'text') {
        const m = kids[0].content.match(/^\[([ xX])\]\s+/);
        if (m) {
          const box = new state.Token('task_box', 'span', 0);
          box.meta = { checked: m[1].toLowerCase() === 'x' };
          kids[0].content = kids[0].content.slice(m[0].length);
          kids.unshift(box);
          state.tokens[listOpenIdx].attrJoin('class', 'md-task-item');
        }
      }
    }
  });

  return md;
}

const md = createMarkdown();

/**
 * 渲染单条云端消息为安全富文本 HTML。
 * @param {string} body 消息正文（Markdown / 普通文本 / 含附件标签或心跳块）
 */
export function renderCloudMessageHtml(body) {
  const text = String(body ?? '');
  if (!text) return '';
  const parsed = parseAutomationMessage(text);
  if (!parsed) return md.render(text);

  if (parsed.kind === 'instruction') {
    return '<section class="md-auto md-auto-instruction"><div class="md-auto-head"><span class="md-auto-title">自动规划指令</span></div>' +
      '<div class="md-auto-content">' + md.render(parsed.instructions) + '</div></section>';
  }
  const blockHtml = '<section class="md-auto md-auto-result"><div class="md-auto-head"><span class="md-auto-title">自动规划</span>' +
    decisionBadge(parsed.decision) + '</div><div class="md-auto-content">' + md.render(parsed.message) + '</div></section>';
  if (!parsed.before) return blockHtml;
  return md.render(parsed.before) + '<div class="md-auto-foot">' + blockHtml + '</div>';
}
