import assert from 'node:assert/strict';
import test from 'node:test';
import { checkVisual, documentToMarkdown, markdownToDocument, renderMarkdownPreview, sourceValue } from '../desktop/components/markdown-format.mjs';
import { renderMarkdownMessage } from '../desktop/components/markdown-preview.mjs';

test('常用 Markdown 以结构编辑并序列化为等价 Markdown',()=>{
  const original='# 项目规范\n\n使用 **粗体** 与 *斜体*。\n\n- 第一项\n- 第二项\n\n> 注意\n\n```sh\necho example\n```';
  const {doc,reason}=checkVisual(original);
  assert.equal(reason,undefined);
  assert.equal(doc.firstChild.type.name,'heading');
  assert.deepEqual(doc.toJSON(),markdownToDocument(documentToMarkdown(doc)).toJSON());
});

test('暂不支持的 Markdown 源码保留，不经可视化格式转换',()=>{
  for(const [text,reason] of [
    ['<!-- keep this -->','HTML 或注释'],
    ['---\ntitle: demo\n---\n\n# Title','文档头元数据'],
    ['[link][a]\n\n[a]: https://example.com','引用式链接定义'],
    ['- [ ] item','任务清单'],
    ['![pic](https://example.com/external.svg)','图片'],
  ]) assert.equal(checkVisual(text).reason,reason,text);
  assert.equal(checkVisual('```html\n<!-- 这是代码 -->\n```').reason,undefined);
  assert.equal(sourceValue('# 文档\r\n第二行\r\n','# 文档\n第二行\n'),'# 文档\r\n第二行\r\n');
  assert.equal(sourceValue('# 文档\r\n','# 修订\n下一行'),'# 修订\r\n下一行');
});

test('表格与单元格内换行以可视化结构编辑并保留对齐',()=>{
  const original='# 索引\n\n| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| a<br>b | **粗** | `c` |\n';
  const {doc,reason}=checkVisual(original);
  assert.equal(reason,undefined);
  const table=doc.child(1);
  assert.equal(table.type.name,'table');
  assert.equal(table.firstChild.firstChild.type.name,'table_header');
  assert.equal(table.firstChild.firstChild.attrs.align,'left');
  assert.equal(table.firstChild.child(1).attrs.align,'center');
  assert.equal(table.child(1).child(0).child(1).type.name,'hard_break');
  const markdown=documentToMarkdown(doc);
  assert.match(markdown,/\| 左 \| 中 \| 右 \|\n\| :--- \| :---: \| ---: \|/);
  assert.match(markdown,/a<br>b \| \*\*粗\*\* \| `c`/);
  assert.deepEqual(markdownToDocument(markdown).toJSON(),doc.toJSON());
});

test('只读预览显示表格，不生成活动链接、图片或原始 HTML',()=>{
  const html=renderMarkdownPreview('| A | B |\n| --- | --- |\n| a | b |\n\n<a href="https://example.com">原始 HTML</a>\n\n[链接](https://example.com) ![图](https://example.com/p.png)');
  assert.match(html,/<table>/);
  assert.match(html,/&lt;a href=/);
  assert.doesNotMatch(html,/<(?:a|img)\b/);
});

test('会话消息富文本保留换行，同时禁用活动链接、图片与原始 HTML',()=>{
  const html=renderMarkdownMessage('**粗体**\n下一行\n\n- 列表项\n\n[链接](https://example.com)\n\n<script>alert(1)</script>\n\n![图](https://example.com/p.png)\n\n| A |\n| --- |\n| 1 |');
  assert.match(html,/<strong>粗体<\/strong>/);
  assert.match(html,/<br>/);
  assert.match(html,/<li>列表项<\/li>/);
  assert.match(html,/<table>/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/markdown-preview-link/);
  assert.match(html,/图片：图/);
  assert.match(html,/mw-md-image-slot/);
  assert.match(html,/data-image-src="https:\/\/example\.com\/p\.png"/);
  assert.doesNotMatch(html,/<(?:a|img|script)\b/);
  assert.doesNotMatch(renderMarkdownPreview('![图](https://example.com/p.png)'),/mw-md-image-slot/);
});
