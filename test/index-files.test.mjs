import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listIndexFiles, readIndex, saveIndex } from '../src/project-root.mjs';
import { openMw } from '../src/mw.mjs';

test('扫描 index.md 与 index/ Markdown，限制路径并保护并发保存', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-index-files-')));
  const root = join(home, 'workspace');
  const outside = join(home, 'outside');
  mkdirSync(join(root, 'index', 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.md'), '# 外部');
  writeFileSync(join(root, 'index.md'), '# 空间索引\n');
  writeFileSync(join(root, 'index', 'repos.md'), '# 仓库\n');
  writeFileSync(join(root, 'index', 'tasks.md'), '');
  writeFileSync(join(root, 'index', 'sub', 'guide.md'), '# 拆分\n');
  writeFileSync(join(root, 'index', 'ignore.txt'), '不扫描');
  writeFileSync(join(root, 'index', '.hidden.md'), '# 隐藏');
  symlinkSync(join(root, 'index.md'), join(root, 'index', 'link.md'));
  symlinkSync(outside, join(root, 'index', 'linked'));
  writeFileSync(join(root, 'index', 'huge.md'), Buffer.alloc(256 * 1024 + 1));
  const db = openMw(join(home, 'db.sqlite'));
  try {
    const listed = listIndexFiles(root);
    assert.equal(listed.directory, true);
    assert.deepEqual(listed.files.map(file => [file.relative, file.state]), [
      ['index.md', 'ok'],
      ['index/huge.md', 'invalid'],
      ['index/repos.md', 'ok'],
      ['index/sub/guide.md', 'ok'],
      ['index/tasks.md', 'empty'],
    ]);
    const read = readIndex(root, 'index/repos.md');
    assert.equal(read.text, '# 仓库\n');
    const saved = saveIndex(root, 'index/repos.md', { revision: read.revision, text: '# 仓库索引\n' });
    assert.equal(readFileSync(join(root, 'index', 'repos.md'), 'utf8'), '# 仓库索引\n');
    assert.equal(saved.text, '# 仓库索引\n');
    assert.throws(() => saveIndex(root, 'index/repos.md', { revision: read.revision, text: '过期草稿' }), /外部修改/);
    assert.throws(() => readIndex(root, '../AGENTS.md'), /只允许访问/);
    assert.throws(() => readIndex(root, 'index/../AGENTS.md'), /只允许访问/);
    assert.throws(() => readIndex(root, 'index/linked/secret.md'), /上级目录/);
    assert.throws(() => saveIndex(root, 'index.md', { revision: '错误', text: 'x' }), /外部修改/);
    assert.throws(() => readIndex(root, 'index/huge.md'), /256 KiB/);
    assert.throws(() => readIndex(root, 'index/ignore.txt'), /只允许访问/);

    const { id } = db.create({ name: '规则索引', root });
    const snapshot = db.get(id);
    assert.equal(snapshot.indexDirectory, true);
    assert.deepEqual(snapshot.indexFiles.map(file => [file.relative, file.state]), listed.files.map(file => [file.relative, file.state]));

    const onlyEntry = join(home, 'entry-only');
    mkdirSync(onlyEntry);
    writeFileSync(join(onlyEntry, 'index.md'), '# 只有入口\n');
    const noDir = listIndexFiles(onlyEntry);
    assert.equal(noDir.directory, false);
    assert.deepEqual(noDir.files.map(file => file.relative), ['index.md']);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
