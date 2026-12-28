import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('桌面安装包打包配置完整且入口/图标资源存在', () => {
  assert.ok(pkg.version && /^\d+\.\d+\.\d+/.test(pkg.version), 'package.json 需声明合法版本号供安装包命名');
  assert.equal(pkg.main, 'desktop/main.mjs');
  assert.ok(pkg.devDependencies['electron-builder'], '需声明 electron-builder 依赖');
  assert.equal(pkg.build.productName, 'Compere');
  assert.equal(pkg.productName, 'Compere');
  // 应用 ID 迁移期保持不变，避免已安装桌面端无法覆盖升级
  assert.equal(pkg.build.appId, 'com.cotton1216.agenthub');
  assert.deepEqual(pkg.build.mac.target, ['dmg', 'zip']);
  assert.deepEqual(pkg.build.win.target, ['nsis']);
  assert.ok(pkg.build.files.includes('desktop/**') && pkg.build.files.includes('src/**'), '必须打入主进程源码与前端资源');
  assert.ok(pkg.build.files.includes('build/icon.png'), '窗口图标需打入包内供 Windows 使用');

  for (const script of ['dist', 'dist:mac', 'dist:win']) {
    assert.ok(pkg.scripts[script]?.includes('npm run build'), `${script} 必须先执行 npm run build 生成 desktop/generated`);
  }

  const iconPath = join(root, 'build/icon.png');
  assert.ok(existsSync(iconPath), '缺少 build/icon.png');
  const icon = readFileSync(iconPath);
  assert.equal(icon.toString('ascii', 1, 4), 'PNG');
  assert.ok(icon.readUInt32BE(16) >= 512 && icon.readUInt32BE(20) >= 512, '图标尺寸至少 512x512 才能转出高清 icns/ico');
  assert.ok(existsSync(join(root, pkg.main)), '主进程入口文件必须存在');
});

test('GitHub Actions 双平台 workflow 配置存在且覆盖 mac/win 与手动触发', () => {
  const wfPath = join(root, '.github/workflows/desktop-release.yml');
  assert.ok(existsSync(wfPath), '缺少 .github/workflows/desktop-release.yml');
  const wf = readFileSync(wfPath, 'utf8');
  assert.match(wf, /workflow_dispatch:/, '支持手动触发以节省私有库 macOS 10 倍计费分钟');
  assert.match(wf, /macos-latest/);
  assert.match(wf, /windows-latest/);
  assert.match(wf, /--mac --arm64 --x64/);
  assert.match(wf, /--win --x64/);
  assert.match(wf, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/, '默认产出未签名测试包，避免 runner 无证书时失败');
  assert.match(wf, /npm ci/);
  assert.match(wf, /node --test test\/desktop-packaging-config\.test\.mjs/, 'Windows 门禁须运行跨平台打包配置单测');
  assert.match(wf, /if: matrix\.platform == 'win'/, '打包配置单测须绑定 win 矩阵分支');

  const releaseSection = wf.slice(wf.indexOf('  release:'));
  const checkoutIndex = releaseSection.indexOf('actions/checkout@');
  const downloadIndex = releaseSection.indexOf('actions/download-artifact@');
  assert.ok(checkoutIndex >= 0, 'Release 任务必须检出代码，供 gh release --generate-notes 读取 Git 历史');
  assert.ok(downloadIndex >= 0 && checkoutIndex < downloadIndex, 'Release 任务须先检出代码再下载产物');
  assert.match(releaseSection, /fetch-depth: 0/, 'Release 任务需完整历史以生成发布说明');
  assert.match(releaseSection, /GH_REPO: \$\{\{ github\.repository \}\}/, 'Release 任务需显式指定 GitHub 仓库');
});
