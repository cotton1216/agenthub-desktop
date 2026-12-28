import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRelayServer } from '../relay/server.mjs';
import { renderCloudMessageHtml, isSafeHref, isSafeImageSrc, highlightCode } from '../src/cloud/cloud-markdown.mjs';
import { CLOUD_CONSOLE_JS, CLOUD_CONSOLE_CSS } from '../src/cloud/cloud-console-assets.mjs';

function assertNoActiveXss(html) {
  assert.ok(!/<script\b/i.test(html), '不得输出 script 标签: ' + html);
  assert.ok(!/<(?:iframe|object|embed|form|svg|style|link|meta)\b/i.test(html), '不得输出危险 HTML 标签');
  assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), '真实 HTML 标签不得携带 on* 事件属性: ' + html);
  assert.ok(!/href\s*=\s*["']\s*(?:javascript|vbscript|data):/i.test(html), '链接不得使用危险协议');
  assert.ok(!/src\s*=\s*["']\s*javascript:/i.test(html), 'src 不得使用 javascript 协议');
  assert.ok(!/<button[^>]*\sonclick/i.test(html), '按钮不得带内联 onclick');
}

test('富文本：标题/加粗/斜体/删除线/行内代码/列表/引用/分割线/表格对齐完整渲染', () => {
  const md = [
    '## 二级标题',
    '',
    '这里有 **重点**、*斜体*、~~已废弃~~ 和 `const a = 1 < 2`。',
    '',
    '1. 第一步',
    '   - 子项 A',
    '   - 子项 B',
    '',
    '- [x] 已验证登录',
    '- [ ] 待补充文档',
    '',
    '> 注意：生产变更前先备份',
    '',
    '---',
    '',
    '| 模块 | 通过率 | 备注 |',
    '| :--- | ---: | :---: |',
    '| 云端 | 100% | **全绿** |',
  ].join('\n');
  const html = renderCloudMessageHtml(md);
  assertNoActiveXss(html);
  assert.match(html, /<h2>二级标题<\/h2>/);
  assert.match(html, /<strong>重点<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<s>已废弃<\/s>/);
  assert.match(html, /<code>const a = 1 &lt; 2<\/code>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<ul>/);
  assert.equal((html.match(/class="md-task-item"/g) || []).length, 2);
  assert.match(html, /md-task-box is-checked/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<div class="md-table-wrap"><table class="md-table">/);
  assert.match(html, /<th style="text-align:right">通过率<\/th>/);
  assert.ok(!html.includes('[x] 已验证登录'), '任务前缀符号不应残留为裸文本');
});

test('富文本：代码块带语言标签、复制按钮与多语言语法高亮，代码内部 HTML 被转义', () => {
  const md = '```javascript\nconst s = "<script>alert(1)</script>"; // 注释\nfunction run(n) { return n + 1; }\n```\n\n```python\ndef f(x):\n    return "ok" if x else None\n```';
  const html = renderCloudMessageHtml(md);
  assertNoActiveXss(html);
  assert.match(html, /<span class="md-code-lang">javascript<\/span><button type="button" class="md-copy-btn">复制代码<\/button>/);
  assert.match(html, /<span class="tok-kw">const<\/span>/);
  assert.match(html, /<span class="tok-com">\/\/ 注释<\/span>/);
  assert.match(html, /<span class="tok-fn">run<\/span>/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.match(html, /class="tok-kw">return<\/span>/);

  // 高亮切分后只做一次 HTML 转义：去掉 span 再解码一次应与原始代码逐字一致
  const rawCode = 'const a = "&quot;\\""; // <b>注释</b>';
  const hl = highlightCode(rawCode, 'js');
  const roundTrip = hl.replace(/<\/?span[^>]*>/g, '')
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  assert.equal(roundTrip, rawCode);
});

test('富文本：外链自动识别 + 安全属性，危险协议链接降级为文本', () => {
  assert.equal(isSafeHref('https://example.com'), true);
  assert.equal(isSafeHref('http://example.com'), true);
  assert.equal(isSafeHref('mailto:a@example.com'), true);
  assert.equal(isSafeHref('javascript:alert(1)'), false);
  assert.equal(isSafeHref('  java\nscript:alert(1)'), false);
  assert.equal(isSafeHref('data:text/html,<script>alert(1)</script>'), false);

  const html = renderCloudMessageHtml('看 [文档](https://example.com/docs) 或 https://example.org/a?x=1 ，坏链接 [点我](javascript:alert(1)) 与 [坏](vbscript:msgbox(1))');
  assertNoActiveXss(html);
  const links = html.match(/<a [^>]*>/g) || [];
  assert.equal(links.length, 2);
  for (const l of links) {
    assert.match(l, /target="_blank"/);
    assert.match(l, /rel="noopener noreferrer nofollow"/);
    assert.match(l, /href="https:\/\//);
  }
  assert.ok(html.includes('点我'), '坏链接文本保留可读');
  assert.ok(!/<span class="md-text-link">[^<]*<\/a>/.test(html), '坏链接降级 span 时必须用 </span> 闭合');
});

test('富文本：Markdown 图片、[Image] 链接与 <image url> 附件标签渲染，非安全图源拒绝', () => {
  assert.equal(isSafeImageSrc('https://cdn.example.com/a.png'), true);
  assert.equal(isSafeImageSrc('http://cdn.example.com/a.png'), false);
  assert.equal(isSafeImageSrc('data:image/svg+xml;base64,PHN2Zz4='), false);

  const html = renderCloudMessageHtml([
    '![示例图](https://cdn.example.com/a.png)',
    '[Image](https://cdn.example.com/b.png~tplv-pc.png)',
    '<image url="https://cdn.example.com/c.webp" />',
    '![非https图](http://cdn.example.com/d.png)',
    '![坏图](javascript:alert(1))',
  ].join('\n\n'));
  assertNoActiveXss(html);
  assert.equal((html.match(/<img class="md-img"/g) || []).length, 3);
  assert.match(html, /referrerpolicy="no-referrer"/);
  assert.match(html, /md-image-alt/);
  assert.ok(!html.includes('<img src="javascript:'), 'javascript 图片协议绝不进入 img');

  // 行内代码与代码围栏里的 <image ...> 绝不能被解析成图片
  const codeHtml = renderCloudMessageHtml('`<image url="https://evil.com/x.png">`\n\n```text\n<image url="https://evil.com/y.png">\n```');
  assert.equal((codeHtml.match(/<img /g) || []).length, 0);
});

test('富文本：数学公式保留 LaTeX 源码不被下划线/星号误解析为强调', () => {
  const html = renderCloudMessageHtml('公式 $a_1 + b_2 = c$ 以及块级 $$\\sum_{i=1}^{n} x_i$$\n\n`$code_not_math$`');
  assertNoActiveXss(html);
  assert.match(html, /<code class="md-math-inline">a_1 \+ b_2 = c<\/code>/);
  assert.ok(html.includes('class="md-math-block"'));
  assert.ok(!html.includes('<em>1 + b</em>'));
  assert.match(html, /<code>\$code_not_math\$<\/code>/);
});

test('富文本：Codex 自动规划指令与心跳回执卡片化，代码内 XML 不误判', () => {
  const instr = renderCloudMessageHtml('<external_automation_run><automation_id>secret-id</automation_id><heartbeat>beat</heartbeat><instructions>请检查 **状态** 并输出表格</instructions></external_automation_run>');
  assertNoActiveXss(instr);
  assert.match(instr, /自动规划指令/);
  assert.match(instr, /<strong>状态<\/strong>/);
  assert.ok(!instr.includes('automation_id'));

  const hb = renderCloudMessageHtml('前置说明文字\n\n<heartbeat><decision>NOTIFY</decision><message>发现 **异常**，请查看</message></heartbeat>');
  assertNoActiveXss(hb);
  assert.match(hb, /前置说明文字/);
  assert.match(hb, /需通知/);
  assert.match(hb, /<strong>异常<\/strong>/);

  const silent = renderCloudMessageHtml('<heartbeat><decision>DONT_NOTIFY</decision><message>一切正常</message></heartbeat>');
  assert.match(silent, /静默/);

  const inCode = renderCloudMessageHtml('```xml\n<heartbeat><decision>NOTIFY</decision><message>示例</message></heartbeat>\n```');
  assert.ok(inCode.includes('md-code'), '代码块中的 heartbeat 必须保持代码原样');
});

test('富文本：大量 XSS 载荷全部被中和，不留可执行标签或属性', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="https://evil.com"></iframe>',
    '<a href="javascript:alert(1)" onclick="alert(2)">x</a>',
    '[click](javascript:alert(1))',
    '[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '![x](data:image/svg+xml,<svg onload=alert(1)>)',
    '"><script>alert(1)</script>',
    '<div style="background:url(javascript:alert(1))">t</div>',
  ].join('\n\n');
  const html = renderCloudMessageHtml(payloads);
  assertNoActiveXss(html);
});

test('网页静态资源：JS 语法编译通过、零内联事件属性，样式含富文本排版', () => {
  assert.doesNotThrow(() => new vm.Script(CLOUD_CONSOLE_JS));
  assert.ok(CLOUD_CONSOLE_JS.includes("classList") || CLOUD_CONSOLE_JS.includes('md-copy-btn'));
  assert.ok(CLOUD_CONSOLE_JS.includes('openLightbox'));
  assert.ok(!/\sonclick\s*=/.test(CLOUD_CONSOLE_JS));
  assert.ok(!/<script\b/i.test(CLOUD_CONSOLE_JS));
  assert.match(CLOUD_CONSOLE_CSS, /\.md-table-wrap/);
  assert.match(CLOUD_CONSOLE_CSS, /\.bubble-body\s*\{\s*white-space:normal/);
});

test('HTTP 集成：/cloud/v1/messages 同时返回原始 body 与安全 html，严格 CSP 不变', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-cloud-md-test-'));
  const relay = createRelayServer({ hostKey: 'cloud-md-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  try {
    const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
    const base = `http://127.0.0.1:${port}`;
    const token = 'ahcs_cloud_md_test_' + 'b'.repeat(40);
    relay.cloudStore.issueToken({ accountId: 'md-user', token, label: 'md 测试' });
    relay.cloudStore.pushSessions({
      accountId: 'md-user',
      device: { deviceId: 'dev-md-1', name: '测试Mac' },
      sessions: [{
        originId: 'sess-md-1', agentType: 'codex', title: '富文本测试会话', updatedAt: Date.now(),
        messages: [
          { seq: 1, role: 'user', body: '请给出 **对比表** 与代码' },
          { seq: 2, role: 'assistant', body: '| 项 | 值 |\n| - | - |\n| A | 1 |\n\n```js\nconst x = 1;\n```\n<script>alert(1)</script>' },
        ],
      }],
    });
    const r = await fetch(`${base}/cloud/v1/messages?deviceId=dev-md-1&originId=sess-md-1`, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.messages.length, 2);
    assert.equal(data.messages[0].body, '请给出 **对比表** 与代码', '原始 body 保持不变供下载导出');
    assert.match(data.messages[0].html, /<strong>对比表<\/strong>/);
    assert.match(data.messages[1].html, /<div class="md-table-wrap">/);
    assert.match(data.messages[1].html, /<button type="button" class="md-copy-btn">/);
    assertNoActiveXss(data.messages[1].html);

    for (const p of ['/cloud/', '/cloud/app.js', '/cloud/styles.css']) {
      const sr = await fetch(base + p);
      assert.equal(sr.status, 200);
      const csp = sr.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src 'self'/);
      const scriptPart = csp.split(';').find(s => s.trim().startsWith('script-src')) || '';
      assert.ok(!scriptPart.includes('unsafe-inline'), 'script-src 绝不能放宽 unsafe-inline');
    }
  } finally {
    await relay.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
