import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mentionToken, activeAtTrigger, insertHandoffMention, removeHandoffMention, hasHandoffTaskText,
} from '../desktop/mw/handoff-mentions.mjs';

test('交接 @ 提及：识别光标前的触发段', () => {
  assert.deepEqual(activeAtTrigger('@', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(activeAtTrigger('你好 @ach', 7), { start: 3, end: 7, query: 'ach' });
  assert.deepEqual(activeAtTrigger('请看一下（@移', 7), { start: 5, end: 7, query: '移' });
  assert.equal(activeAtTrigger('邮箱 a@b.com', 8), null, '行内邮箱中的 @ 不视为触发');
  assert.equal(activeAtTrigger('@名称 已经选完', 9), null, '已经插入并越过空格后不触发');
});

test('交接 @ 提及：输入框只有裸 @ 时选中替换为 @名称 并把光标放到末尾', () => {
  const r = insertHandoffMention('@', 1, 'ach移动端');
  assert.equal(r.text, '@ach移动端 ');
  assert.equal(r.caret, '@ach移动端 '.length);
  assert.equal(r.token, '@ach移动端');
});

test('交接 @ 提及：替换带过滤词的触发段且保留前后正文', () => {
  const before = '背景 @ach\n第二行';
  const caret = before.indexOf('ach') + 3;
  const r = insertHandoffMention(before, caret, 'ach移动端');
  assert.equal(r.text, '背景 @ach移动端 \n第二行');
  assert.equal(r.caret, '背景 @ach移动端 '.length);
});

test('交接 @ 提及：按钮打开选择器无触发段时在光标处插入并按需补空格', () => {
  assert.deepEqual(insertHandoffMention('', 0, '新建 Codex 会话'), {
    text: '@新建 Codex 会话 ', caret: '@新建 Codex 会话 '.length, token: '@新建 Codex 会话',
  });
  const r = insertHandoffMention('请修复这个问题', 2, 'ach移动端');
  assert.equal(r.text, '请修 @ach移动端 复这个问题');
  assert.equal(r.caret, '请修 @ach移动端 '.length);
  const append = insertHandoffMention('末尾无空格', 5, '如意助手');
  assert.equal(append.text, '末尾无空格 @如意助手 ');
});

test('交接 @ 提及：移除时只删完整 token 不误伤前缀相同名称', () => {
  const text = '@ach移动端2 保留，选中的 @ach移动端 去掉';
  const r = removeHandoffMention(text, 'ach移动端');
  assert.equal(r.removed, true);
  assert.equal(r.text, '@ach移动端2 保留，选中的 去掉');
  assert.equal(r.caret, text.indexOf('@ach移动端 '));
  assert.equal(removeHandoffMention('没有提及', 'ach移动端').removed, false);
});

test('交接任务正文校验：拒绝只有 @ 目标的空任务，允许带正文或邮箱', () => {
  assert.equal(hasHandoffTaskText('@ach移动端 ', ['ach移动端']), false);
  assert.equal(hasHandoffTaskText('@新建 Codex 会话', ['新建 Codex 会话']), false);
  assert.equal(hasHandoffTaskText('@ach移动端 帮我核对列表', ['ach移动端']), true);
  assert.equal(hasHandoffTaskText('联系 a@b.com 确认账号', ['ach移动端']), true);
});

test('mentionToken 折叠多余空白', () => {
  assert.equal(mentionToken('  ADP |  QA  '), '@ADP | QA');
});

test('buildMentionRegex 仅匹配已选目标 token 且不误伤前缀更长名称', async () => {
  const { buildMentionRegex } = await import('../desktop/mw/components/mention-highlight.mjs');
  const re = buildMentionRegex(['新建 Codex 会话', 'Codex']);
  assert.ok(re);
  const text = '@新建 Codex 会话 与 @Codex，手动 @未选目标 不高亮';
  const hits = [...text.matchAll(re)].map(m => m[1]);
  assert.deepEqual(hits, ['@新建 Codex 会话', '@Codex']);
  assert.equal(buildMentionRegex([]), null);
});
