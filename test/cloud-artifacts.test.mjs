import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRelayServer } from '../relay/server.mjs';
import { createCloudHttpClient, pushLocalSessionsToCloud } from '../src/cloud/cloud-client.mjs';
import { prepareSessionCloudAssets, readSafeLocalFile, CLOUD_ASSET_VERSION } from '../src/cloud/cloud-assets.mjs';
import { renderCloudMessageHtml } from '../src/cloud/cloud-markdown.mjs';
import { CLOUD_CONSOLE_JS, CLOUD_CONSOLE_CSS } from '../src/cloud/cloud-console-assets.mjs';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
export function makeTestPng(width, height, [r, g, b] = [101, 84, 232]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const off = 1 + x * 3;
      const stripe = Math.floor(x / Math.max(1, width / 8)) % 2 === 0 ? 24 : 0;
      row[off] = Math.min(255, r + stripe); row[off + 1] = Math.min(255, g + stripe); row[off + 2] = b;
    }
    rows.push(row);
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(Buffer.concat(rows))), pngChunk('IEND', Buffer.alloc(0))]);
}

test('资产准备：data:image、本地图片与正文本地产物上传并改写，隐藏/敏感文件与代码围栏跳过', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-assets-unit-'));
  try {
    const projectDir = join(dir, 'demo-project');
    mkdirSync(join(projectDir, 'out'), { recursive: true });
    const png1 = makeTestPng(320, 180, [255, 90, 90]);
    const png2 = makeTestPng(200, 120, [90, 200, 120]);
    writeFileSync(join(projectDir, 'out', 'chart.png'), png1);
    const mdText = '# 季度交付报告\n\n| 指标 | 数值 |\n|---|---|\n| 完成度 | 98% |\n\n密钥内容 api_key = "sk-1234567890abcdefghijklmnop"\n<script>alert(1)</script>\n';
    writeFileSync(join(projectDir, 'out', 'report.md'), mdText);
    writeFileSync(join(projectDir, '.env'), 'SECRET_TOKEN=super_secret_value_123456');
    const hiddenDir = join(projectDir, '.private');
    mkdirSync(hiddenDir, { recursive: true });
    writeFileSync(join(hiddenDir, 'note.md'), 'hidden note content 123456');

    const detail = {
      session: { cwd: projectDir },
      messages: [
        { seq: 1, role: 'user', body: '请生成图表与报告', at: 1000 },
        {
          seq: 2, role: 'assistant', at: 2000,
          body: '完成：\n![图表](out/chart.png)\n\n详见 [季度报告](out/report.md) 与配置 [.env](.env) 以及 [私有](.private/note.md)\n\n```md\n[示例](out/report.md)\n```',
          meta: {
            images: [
              { src: 'data:image/png;base64,' + png2.toString('base64'), mime: 'image/png' },
              { src: 'https://cdn.example.com/already.png', name: 'already.png' },
            ],
          },
        },
      ],
    };
    const uploaded = new Map();
    const assetRes = await prepareSessionCloudAssets({
      detail, cwd: projectDir, redactEnabled: true,
      uploadBlob: async (sha, buffer, mime) => { uploaded.set(sha, { buffer, mime }); return { sha256: sha }; },
    });
    assert.equal(assetRes.complete, true);
    assert.equal(uploaded.size, 3, '本地产物文件 + 本地 Markdown 图片 + data:image 共 3 个新 blob');
    for (const { buffer } of uploaded.values()) {
      assert.ok(!buffer.toString('utf8').includes('sk-1234567890abcdefghijklmnop'), '文本产物中的密钥必须脱敏');
    }

    const b2 = assetRes.bodyBySeq.get(2);
    assert.match(b2, /!\[图表\]\(cloud-blob:[a-f0-9]{64}\)/);
    assert.match(b2, /\[季度报告\]\(cloud-blob:[a-f0-9]{64}\)/);
    assert.ok(b2.includes('[.env](.env)'), '.env 隐藏文件不得改写为云端附件');
    assert.ok(b2.includes('[私有](.private/note.md)'), '隐藏目录文件不得改写');
    assert.ok(b2.includes('```md\n[示例](out/report.md)\n```'), '代码围栏内示例链接保持原文不改写');

    const mt2 = assetRes.metaBySeq.get(2);
    assert.equal(mt2.images.length, 2);
    assert.match(mt2.images[0].src, /^cloud-blob:[a-f0-9]{64}$/);
    assert.equal(mt2.images[0].mime, 'image/png');
    assert.equal(mt2.images[1].src, 'https://cdn.example.com/already.png');
    assert.equal(assetRes.artifacts.length, 3);
    assert.ok(assetRes.artifacts.some(a => a.kind === 'markdown' && a.name === 'report.md'));

    // 预算耗尽：complete=false 且不伪造引用
    const smallBudget = { usedBytes: 0, maxBytes: 10, quotaFull: false };
    const partial = await prepareSessionCloudAssets({
      detail, cwd: projectDir, redactEnabled: true,
      uploadBlob: async () => { throw new Error('不应上传'); },
      budget: smallBudget,
    });
    assert.equal(partial.complete, false);
    assert.equal(partial.bodyBySeq.size, 0, '预算不足时不改写为不存在的云端引用');
    assert.equal(readSafeLocalFile('.env', projectDir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('资产准备：dataDir/mobile-uploads 托管目录内的隐藏路径图片可上云，其他隐藏目录与凭据文件仍拒绝', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-assets-managed-'));
  try {
    const home = join(dir, 'home');
    const dataDir = join(home, '.compere'); // 与真实 ~/.compere 一致，本身是隐藏目录
    const uploads = join(dataDir, 'mobile-uploads', '789d75aa');
    const projectDir = join(dir, 'demo-project');
    const otherHidden = join(projectDir, '.private');
    mkdirSync(uploads, { recursive: true });
    mkdirSync(otherHidden, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    const png = makeTestPng(160, 90, [10, 200, 90]);
    writeFileSync(join(uploads, 'shot.jpg'), png); // 手机上传，扩展名 jpg 但内容为 PNG，魔数嗅探可识别
    writeFileSync(join(otherHidden, 'secret.png'), png);
    writeFileSync(join(uploads, 'id_rsa'), Buffer.from('-----BEGIN RSA PRIVATE KEY-----\nxxxxxxxx\n'));

    const uploadsMap = new Map();
    const detail = {
      session: { cwd: projectDir },
      messages: [{
        seq: 10, role: 'user', body: '图里有什么', at: 1798537746000,
        meta: { images: [{ src: join(uploads, 'shot.jpg'), name: '图片-1798537746722.jpg', mime: 'image/jpeg' }] },
      }],
    };

    // 1) 不传 dataDir：维持默认严格策略，.compere 隐藏段导致读不到，不改写 meta
    const strict = await prepareSessionCloudAssets({
      detail, cwd: projectDir, uploadBlob: async () => { throw new Error('不应上传'); },
    });
    assert.equal(strict.metaBySeq.size, 0, '默认策略下隐藏目录中的手机图片不上传');

    // 2) 传入 dataDir：托管目录放行并上传改写为 cloud-blob
    const uploaded = new Map();
    const ready = await prepareSessionCloudAssets({
      detail, cwd: projectDir, dataDir,
      uploadBlob: async (sha, buffer, mime) => { uploaded.set(sha, { buffer, mime }); return { sha256: sha }; },
    });
    assert.equal(uploaded.size, 1, 'mobile-uploads 内图片上传 1 个 blob');
    const mt = ready.metaBySeq.get(10);
    assert.ok(mt, 'seq10 meta 被改写');
    assert.match(mt.images[0].src, /^cloud-blob:[a-f0-9]{64}$/);
    assert.equal(mt.images[0].name, '图片-1798537746722.jpg');
    assert.equal(ready.artifacts.length, 1);

    // 3) 会话 cwd 下的其他隐藏目录不因托管根而放行
    const detail2 = {
      session: { cwd: projectDir },
      messages: [{ seq: 1, role: 'user', body: '', meta: { images: [{ src: join(otherHidden, 'secret.png') }] } }],
    };
    const again = await prepareSessionCloudAssets({
      detail: detail2, cwd: projectDir, dataDir,
      uploadBlob: async () => { throw new Error('不应上传其他隐藏目录'); },
    });
    assert.equal(again.metaBySeq.size, 0, '非托管隐藏目录仍拒绝');

    // 4) readSafeLocalFile：显式 allowedRoots 放行托管目录；凭据命名即使在托管目录内仍拦截
    assert.equal(readSafeLocalFile(join(uploads, 'shot.jpg'), projectDir), null, '无 allowedRoots 默认拒绝隐藏段');
    const allowed = readSafeLocalFile(join(uploads, 'shot.jpg'), projectDir, { allowedRoots: [join(dataDir, 'mobile-uploads')] });
    assert.ok(allowed && allowed.name === 'shot.jpg', 'allowedRoots 放行托管图片');
    assert.equal(
      readSafeLocalFile(join(uploads, 'id_rsa'), projectDir, { allowedRoots: [join(dataDir, 'mobile-uploads')] }),
      null,
      '凭据命名文件仍被拦截'
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('端到端 HTTP 推送：产物与图片上服务器、增量跳过、账号隔离、预览安全与静态资源约束', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-assets-http-'));
  const relay = createRelayServer({ hostKey: 'cloud-assets-test', publicDir: null, cloudSync: { dir }, log: () => {} });
  try {
    const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
    const base = `http://127.0.0.1:${port}`;
    const token = 'ahcs_assets_test_' + 'a'.repeat(40);
    const otherToken = 'ahcs_assets_test_other_' + 'c'.repeat(40);
    relay.cloudStore.issueToken({ accountId: 'acc-A', token, label: '账号A' });
    relay.cloudStore.issueToken({ accountId: 'acc-B', token: otherToken, label: '账号B' });

    const cwd = join(dir, 'ws-demo');
    mkdirSync(join(cwd, 'build'), { recursive: true });
    writeFileSync(join(cwd, 'build', 'demo-report.md'), '# 演示报告标题\n\n这是 **正文加粗** 与表格：\n\n| 列A | 列B |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror=alert(1)>\n');
    writeFileSync(join(cwd, 'build', 'pixel.png'), makeTestPng(240, 140, [110, 90, 255]));

    const fakeMessages = [
      { seq: 1, role: 'user', kind: 'chat', body: '请生成演示报告和图片', at: Date.now() - 2000 },
      {
        seq: 2, role: 'assistant', kind: 'chat', at: Date.now() - 1000,
        body: '产物已就绪：\n![像素图](build/pixel.png)\n\n[下载演示报告](build/demo-report.md)',
        meta: { images: [{ src: 'data:image/png;base64,' + makeTestPng(120, 80, [80, 200, 100]).toString('base64') }] },
      },
    ];
    const settings = new Map();
    const fixedNow = Date.now();
    const mw = {
      agentSessions: () => ({ sessions: [{ id: 'codex:sess-assets-1', agent_type: 'codex', external_id: 'ext-1', title: '演示产物会话', cwd, preview: '产物已就绪', updated_at: fixedNow, message_count: 2, pinned: 0, unread: 0, last_read_seq: 0, created_at: fixedNow - 5000 }] }),
      agentSession: ({ id }) => ({ session: { id, title: '演示产物会话', cwd }, messages: fakeMessages }),
      getAgentSetting: k => settings.get(k) || null,
      setAgentSetting: (k, v) => settings.set(k, v),
    };
    const client = createCloudHttpClient({ baseUrl: base, token, fetchImpl: fetch });
    const device = { deviceId: 'dev-mac-demo', name: '演示 Mac', platform: 'darwin' };

    // 第一次推送：上传 blob + 会话正文/图片引用 + 产物索引
    const first = await pushLocalSessionsToCloud({ mw, client, device });
    assert.equal(first.pushedSessionsCount, 1);
    assert.ok(first.uploadedAssetBytes > 0, '首次推送确实上传了字节到服务器');
    const savedState = JSON.parse(settings.get('cloud_push_state:codex:sess-assets-1'));
    assert.equal(savedState.assetV, CLOUD_ASSET_VERSION);
    assert.equal(savedState.assetDone, true);

    // 第二次推送（源数据未变）：应完全跳过，不上传任何字节
    const second = await pushLocalSessionsToCloud({ mw, client, device });
    assert.equal(second.pushedSessionsCount, 0);
    assert.equal(second.skippedClean, 1);
    assert.equal(second.uploadedAssetBytes, 0);

    const authH = { Authorization: 'Bearer ' + token };
    const sessionsRes = await (await fetch(base + '/cloud/v1/sessions', { headers: authH })).json();
    assert.equal(sessionsRes.sessions.length, 1);
    assert.ok(sessionsRes.sessions[0].artifactCount >= 3, '会话列表应带产物数量');

    const msgRes = await (await fetch(base + '/cloud/v1/messages?deviceId=dev-mac-demo&originId=codex%3Asess-assets-1', { headers: authH })).json();
    const m2 = msgRes.messages.find(m => m.seq === 2);
    assert.match(m2.body, /!\[像素图\]\(cloud-blob:[a-f0-9]{64}\)/);
    assert.match(m2.html, /class="md-img md-blob-img[^"]*" data-blob-sha="[a-f0-9]{64}"/);
    assert.ok(!m2.html.includes('src="cloud-blob:'), '图片 HTML 绝不直接输出 cloud-blob: 到 src 属性');
    assert.ok(!m2.html.includes('/Users/'), '同步正文已改写为云端引用，不残留本机绝对路径图片链接');

    const artsRes = await (await fetch(base + '/cloud/v1/artifacts', { headers: authH })).json();
    assert.equal(artsRes.ok, true);
    assert.ok(artsRes.total >= 3);
    assert.equal(artsRes.artifacts[0].sessionTitle, '演示产物会话');
    assert.equal(artsRes.artifacts[0].cwd, cwd);

    const mdArt = artsRes.artifacts.find(a => a.name === 'demo-report.md');
    assert.ok(mdArt, 'demo-report.md 已进入产物库索引');
    const prevRes = await (await fetch(base + '/cloud/v1/artifact-preview?sha=' + mdArt.sha256, { headers: authH })).json();
    assert.equal(prevRes.kind, 'markdown');
    assert.match(prevRes.html, /<h1>演示报告标题<\/h1>/);
    assert.match(prevRes.html, /<strong>正文加粗<\/strong>/);
    assert.ok(!prevRes.html.includes('<script'), '预览 Markdown 绝不执行原始脚本');
    assert.ok(prevRes.html.includes('&lt;img src=x onerror=alert(1)&gt;') || !prevRes.html.includes('onerror='));

    // 带 Bearer 拉取图片 blob 字节与本地一致
    const imgArt = artsRes.artifacts.find(a => a.kind === 'image' && a.name === 'pixel.png');
    const blobRes = await fetch(base + '/cloud/v1/blobs/' + imgArt.sha256, { headers: authH });
    assert.equal(blobRes.status, 200);
    const blobBuf = Buffer.from(await blobRes.arrayBuffer());
    assert.equal(blobBuf[0], 0x89, '服务端取回的是真实 PNG 字节');
    assert.ok(!String(blobRes.headers.get('content-security-policy') || '').includes('unsafe-inline'));

    // 账号隔离与未认证拦截
    const otherArts = await (await fetch(base + '/cloud/v1/artifacts', { headers: { Authorization: 'Bearer ' + otherToken } })).json();
    assert.equal(otherArts.total, 0, '其它账号看不到本账号产物列表');
    const otherPrev = await fetch(base + '/cloud/v1/artifact-preview?sha=' + mdArt.sha256, { headers: { Authorization: 'Bearer ' + otherToken } });
    assert.equal(otherPrev.status, 404, '其它账号不能预览本账号 blob');
    const unauthBlob = await fetch(base + '/cloud/v1/blobs/' + mdArt.sha256);
    assert.equal(unauthBlob.status, 401, '未带 Bearer 不能读取私有 blob');

    // 指向不存在 blob 的 artifacts 条目被服务端拒绝
    const fakeSha = 'f'.repeat(64);
    relay.cloudStore.pushSessions({
      accountId: 'acc-A', device: { deviceId: 'dev-mac-demo' },
      sessions: [{ originId: 'codex:sess-assets-1', agentType: 'codex', title: '演示产物会话', updatedAt: Date.now(), fullSnapshot: true, messages: [], artifacts: [{ sha256: fakeSha, name: 'fake.md', kind: 'markdown' }] }],
    });
    const afterFake = await (await fetch(base + '/cloud/v1/artifacts', { headers: authH })).json();
    assert.ok(!afterFake.artifacts.some(a => a.sha256 === fakeSha), '不存在的 blob 不会进入产物库');

    // 网页静态资源约束：CSP、JS 语法、灯箱与产物库结构
    assert.doesNotThrow(() => new vm.Script(CLOUD_CONSOLE_JS));
    assert.ok(CLOUD_CONSOLE_JS.includes('ArrowLeft') && CLOUD_CONSOLE_JS.includes('ArrowRight'));
    assert.ok(CLOUD_CONSOLE_JS.includes('artifactsBtn') && CLOUD_CONSOLE_JS.includes('fetchBlobInfo'));
    assert.ok(!/\sonclick\s*=/.test(CLOUD_CONSOLE_JS));
    assert.match(CLOUD_CONSOLE_CSS, /\.md-lb-stage/);
    assert.match(CLOUD_CONSOLE_CSS, /\.art-group\b/);
    const page = await fetch(base + '/cloud/');
    const pageText = await page.text();
    assert.ok(pageText.includes('id="artifactsBtn"') && pageText.includes('id="artifactsView"'));
    // 产物库内容区必须有常驻返回入口，并支持 hash 路由/浏览器后退，避免“进得去出不来”
    assert.ok(pageText.includes('id="artBackBtn"'), '产物库顶部必须有返回会话库按钮');
    assert.ok(CLOUD_CONSOLE_JS.includes('artBackBtn'), '返回按钮已绑定点击事件');
    assert.ok(CLOUD_CONSOLE_JS.includes("addEventListener('hashchange'") && CLOUD_CONSOLE_JS.includes('#/artifacts'), '支持 hash 路由与浏览器前进后退');
    assert.match(CLOUD_CONSOLE_CSS, /\.art-back-bar\s*\{[^}]*position:\s*sticky/, '返回条在产物滚动时吸顶常驻');
  } finally {
    await relay.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cloud-markdown：cloud-blob 附件引用安全渲染，畸形 sha 与 XSS 载荷不产出有效引用', () => {
  const sha = '0123456789abcdef'.repeat(4);
  const ok = renderCloudMessageHtml(`![图](cloud-blob:${sha})\n\n[需求文档](cloud-blob:${sha})`);
  assert.ok(ok.includes('<img class="md-img md-blob-img') && ok.includes('data-blob-sha="' + sha + '"'));
  assert.ok(ok.includes('class="md-art-link" role="button" tabindex="0" data-blob-sha="' + sha + '"'));
  assert.ok(!/<a [^>]*cloud-blob:/.test(ok));

  const bad = renderCloudMessageHtml('![x](cloud-blob:short)\n[x](cloud-blob:bad "onclick=alert(1)")\n[ftp](cloud-blob:../etc/passwd)');
  assert.ok(!bad.includes('data-blob-sha='), '非法 sha 绝不带 data-blob-sha');
  assert.ok(!/<a\s|<img\s|<script/i.test(bad) && !/onclick\s*=\s*["']?alert/i.test(bad.replace('&quot;', '')) || !/<a\s/i.test(bad));
  assert.ok(!/<a\s|<img\s|<script/i.test(bad));
});
