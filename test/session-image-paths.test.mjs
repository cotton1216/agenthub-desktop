import assert from 'node:assert/strict';
import test from 'node:test';
import { extractImagePaths } from '../desktop/mw/components/session-image-paths.mjs';

test('文本图片路径提取：支持 Path/文件路径、反引号行内路径、独立行与裸文件名，去重且不误伤普通文本', () => {
  const body = [
    '我重画了一版山水图 SVG，构图和质感都比上一版更丰富：',
    '文件路径：`/Users/demo/artifacts/山水图.svg` 。用浏览器打开后可看到动画效果。',
    '',
    '山水图.svg',
    'Path: /Users/demo/artifacts/山水图.svg',
    '',
    '参考另一张截图 /tmp/other/screen.png。',
  ].join('\n');
  const paths = extractImagePaths(body);
  assert.equal(paths.filter(p => p === '/Users/demo/artifacts/山水图.svg').length, 1, '同一路径多处提及去重');
  assert.ok(paths.includes('山水图.svg'), '独立裸文件名可作为会话目录相对候选');
  assert.ok(!paths.some(p => p.includes('other/screen.png')), '句中提及但不单独成行的普通路径不自动转图');
  assert.deepEqual(extractImagePaths('普通对话内容，没有任何图片文件。'), []);
  assert.deepEqual(extractImagePaths('**Path**: /tmp/a.png。'), ['/tmp/a.png']);
});
