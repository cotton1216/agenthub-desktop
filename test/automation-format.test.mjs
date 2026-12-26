import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAutomationMessage, isAutomationMessage, renderMessageHtml } from '../desktop/components/automation-format.mjs';

const autoId = 'ca45b6cd-1c29-4058-bc19-fdb7c5d8151c';
const instructionRaw = `<external_automation_run><heartbeat>\n  <automation_id>${autoId}</automation_id>\n  <current_time_iso>2026-12-26T03:57:58.334Z</current_time_iso>\n  <instructions>每5分钟统筹 ADP 至用户叫停或核实真实100%。无变化静默。</instructions>\n</heartbeat>\n</external_automation_run>`;
const hbSilent = `<heartbeat>\n  <automation_id>${autoId}</automation_id>\n  <decision>DONT_NOTIFY</decision>\n  <message>整体进度仍为 30/37，暂无新增回执。</message>\n</heartbeat>`;

test('用户规划指令提取 instructions，隐藏外壳 XML 与 automation_id', () => {
  const p = parseAutomationMessage(instructionRaw);
  assert.equal(p?.kind, 'instruction');
  assert.match(p.instructions, /每5分钟统筹 ADP/);
  const html = renderMessageHtml(instructionRaw);
  assert.ok(html.includes('自动规划指令'));
  assert.ok(html.includes('每5分钟统筹 ADP'));
  assert.ok(!html.includes('<heartbeat>') && !html.includes('external_automation_run') && !html.includes(autoId));
});

test('纯心跳 DONT_NOTIFY 渲染为静默胶囊与正文', () => {
  const p = parseAutomationMessage(hbSilent);
  assert.equal(p?.kind, 'heartbeat');
  assert.equal(p.before, '');
  assert.equal(p.decision, 'DONT_NOTIFY');
  const html = renderMessageHtml(hbSilent);
  assert.ok(html.includes('ah-auto-pill is-silent'));
  assert.ok(html.includes('>静默</span>'));
  assert.ok(html.includes('整体进度仍为 30/37'));
  assert.ok(!html.includes(autoId) && !html.includes('<decision>') && !html.includes('<message>'));
});

test('正文 + 末尾 NOTIFY 心跳块：正文保留，末尾转为需通知结论块', () => {
  const raw = `**两项治理工具均已通过独立验收。**\n\n建议正式启用。\n\n<heartbeat>\n<automation_id>${autoId}</automation_id>\n<decision>NOTIFY</decision>\n<message>双仓只读预检工具已交付，13 项自测通过。</message>\n</heartbeat>`;
  const p = parseAutomationMessage(raw);
  assert.equal(p?.kind, 'heartbeat');
  assert.match(p.before, /两项治理工具均已通过独立验收/);
  const html = renderMessageHtml(raw);
  assert.ok(html.includes('<strong>两项治理工具均已通过独立验收。</strong>'));
  assert.ok(html.includes('ah-auto-foot') && html.includes('is-notify') && html.includes('双仓只读预检工具已交付'));
  assert.ok(!html.includes('<heartbeat>') && !html.includes('<decision>'));
});

test('普通聊天提及 heartbeat 或代码块内 XML 不误判', () => {
  assert.equal(isAutomationMessage('请问 `<heartbeat>` 标签是什么意思？'), false);
  const fenced = '示例格式：\n\n```xml\n<heartbeat>\n<decision>NOTIFY</decision>\n<message>code</message>\n</heartbeat>\n```';
  assert.equal(parseAutomationMessage(fenced), null);
  const middle = `<heartbeat>\n<decision>NOTIFY</decision>\n<message>不是末尾</message>\n</heartbeat>\n后面还有正文`;
  assert.equal(parseAutomationMessage(middle), null);
  assert.equal(isAutomationMessage('普通回复正文'), false);
});

test('message 内嵌 HTML 标签经 markdown-it 转义不执行脚本', () => {
  const raw = `<heartbeat>\n<automation_id>${autoId}</automation_id>\n<decision>DONT_NOTIFY</decision>\n<message>检查 <script>alert(1)</script> &lt;b&gt;标签&lt;/b&gt;</message>\n</heartbeat>`;
  const html = renderMessageHtml(raw);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});
