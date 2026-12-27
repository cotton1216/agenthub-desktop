import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  buildHubRruleFromSchedule,
  describeRrule,
  nextRunFromRrule,
  parseRrule,
  scheduleFromRrule,
} from '../src/schedule-rrule.mjs';
import { parseAutomationToml, setCodexAutomationStatus, listCodexAutomations } from '../src/automations-codex.mjs';
import { openDatabase } from '../src/mw/database.mjs';
import { createContext } from '../src/mw/context.mjs';
import { createScheduledTasks } from '../src/mw/scheduled-tasks.mjs';
import { createAutomationService } from '../src/automation-service.mjs';
import { createMobileRpcInvoker, MOBILE_RPC_METHODS } from '../src/remote/rpc-policy.mjs';

const TEST_UUID = '11111111-2222-4333-8444-555555555555';

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-autom-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}

function sampleToml(status = 'ACTIVE') {
  return [
    'version = 1',
    `id = "${TEST_UUID}"`,
    'kind = "heartbeat"',
    'name = "测试 \\"定时\\" 任务"',
    'prompt = "第一行\\n第二行 \\"引用\\""',
    'model_prompt_sha256 = "abc123def456"',
    `status = "${status}"`,
    'rrule = "FREQ=MINUTELY;INTERVAL=5"',
    `target_thread_id = "01a2ad3d-15a9-79a0-b40e-fe6bcc104485"`,
    'created_at = 1798209832425',
    'updated_at = 1798265867023',
    '',
  ].join('\n');
}

test('RRULE 解析、下次触发时间与中文描述', () => {
  assert.deepEqual(buildHubRruleFromSchedule({ freq: 'MINUTELY', interval: 5 }), 'FREQ=MINUTELY;INTERVAL=5');
  assert.deepEqual(buildHubRruleFromSchedule({ freq: 'DAILY', hour: 23, minute: 30 }), 'FREQ=DAILY;INTERVAL=1;BYHOUR=23;BYMINUTE=30');
  assert.deepEqual(
    buildHubRruleFromSchedule({ freq: 'WEEKLY', weekdays: ['WE', 'MO', 'MO', 'FR'], hour: 9, minute: 5 }),
    'FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=5',
  );
  assert.throws(() => buildHubRruleFromSchedule({ freq: 'MINUTELY', interval: 0 }), /分钟间隔/);
  assert.throws(() => buildHubRruleFromSchedule({ freq: 'WEEKLY', weekdays: [] }), /至少选择/);
  assert.throws(() => buildHubRruleFromSchedule({ freq: 'YEARLY' }), /仅支持/);

  assert.equal(describeRrule('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0'), '每周一、三 09:00');
  assert.equal(describeRrule('FREQ=DAILY;BYHOUR=23;BYMINUTE=30'), '每天 23:30');
  assert.equal(describeRrule('FREQ=MINUTELY;INTERVAL=5'), '每 5 分钟');

  // MINUTELY anchor 网格：10:00:10 每 5 分钟 -> 10:05:00（以 10:00 为 anchor）
  const anchor = new Date(2026, 11, 27, 10, 0, 0, 0).getTime();
  assert.equal(nextRunFromRrule('FREQ=MINUTELY;INTERVAL=5', anchor + 10_000, { anchorMs: anchor }), anchor + 5 * 60_000);

  // DAILY 当天未过 -> 今天；已过 -> 明天
  const t1 = new Date(2026, 11, 27, 20, 0, 0, 0).getTime();
  assert.equal(nextRunFromRrule('FREQ=DAILY;BYHOUR=23;BYMINUTE=30', t1), new Date(2026, 11, 27, 23, 30, 0, 0).getTime());
  const t2 = new Date(2026, 11, 27, 23, 45, 0, 0).getTime();
  assert.equal(nextRunFromRrule('FREQ=DAILY;BYHOUR=23;BYMINUTE=30', t2), new Date(2026, 11, 28, 23, 30, 0, 0).getTime());

  // WEEKLY 2026-12-27 是周日，BYDAY=MO -> 12-28 09:00
  const wNext = nextRunFromRrule('FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0', t1);
  assert.equal(new Date(wNext).getDay(), 1);
  assert.equal(new Date(wNext).getHours(), 9);

  // UNTIL 已过 -> null
  assert.equal(nextRunFromRrule('FREQ=MINUTELY;INTERVAL=5;UNTIL=20200101T000000Z', t1), null);
  const back = scheduleFromRrule('FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=8;BYMINUTE=15');
  assert.deepEqual(back.weekdays, ['MO', 'WE']);
  assert.equal(back.hour, 8);
  assert.equal(parseRrule('garbage'), null);
});

test('TOML 解析与 Codex 开关写入（临时目录 + 真实 SQLite 主库）', t => {
  const home = tmpDir(t);
  const id = TEST_UUID;
  const dir = path.join(home, 'automations', id);
  fs.mkdirSync(dir, { recursive: true });
  const origToml = sampleToml('ACTIVE');
  fs.writeFileSync(path.join(dir, 'automation.toml'), origToml);

  const dbDir = path.join(home, 'sqlite');
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, 'codex.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE automations (id TEXT PRIMARY KEY, status TEXT NOT NULL, next_run_at INTEGER, next_run_nominal_at INTEGER, last_run_at INTEGER, updated_at INTEGER, account_id TEXT)`);
  db.prepare('INSERT INTO automations(id,status,next_run_at,updated_at) VALUES(?,?,?,?)').run(id, 'ACTIVE', Date.now() + 10000, 1);
  db.close();

  const parsed = parseAutomationToml(origToml);
  assert.equal(parsed.name, '测试 "定时" 任务');
  assert.equal(parsed.prompt, '第一行\n第二行 "引用"');
  assert.equal(parsed.model_prompt_sha256, 'abc123def456');

  // PAUSED：TOML 与 DB 同步、prompt 哈希与 prompt 原样不动
  const paused = setCodexAutomationStatus({ id, status: 'PAUSED', codexHome: home, nowMs: 1800000000000 });
  assert.equal(paused.enabled, false);
  assert.equal(paused.status, 'PAUSED');
  assert.equal(paused.nextRunAt, null);
  const textAfterPause = fs.readFileSync(path.join(dir, 'automation.toml'), 'utf8');
  assert.match(textAfterPause, /status = "PAUSED"/);
  assert.match(textAfterPause, /model_prompt_sha256 = "abc123def456"/);
  assert.equal(parseAutomationToml(textAfterPause).prompt, parsed.prompt);
  assert.equal(fs.readdirSync(dir).some(f => f.includes('.tmp-')), false, '不应残留临时文件');

  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  const rowPaused = checkDb.prepare('SELECT status,next_run_at FROM automations WHERE id=?').get(id);
  assert.equal(rowPaused.status, 'PAUSED');
  assert.equal(rowPaused.next_run_at, null);
  checkDb.close();

  // ACTIVE：恢复启用并重新计算 next_run_at
  const active = setCodexAutomationStatus({ id, status: 'ACTIVE', codexHome: home, nowMs: 1800000000000 });
  assert.equal(active.enabled, true);
  assert.ok(active.nextRunAt > 1800000000000);

  const list = listCodexAutomations({ codexHome: home, nowMs: 1800000000000 });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);

  // 非法 ID / 不存在抛错，绝不越界路径
  assert.throws(() => setCodexAutomationStatus({ id: '../../evil', status: 'PAUSED', codexHome: home }), /不存在或 ID 非法/);
});

test('Hub 定时任务 CRUD、调度到点投递、休眠顺延、立即执行与移动端白名单', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const store = createScheduledTasks(createContext(db));
  const nowRef = { value: new Date(2026, 11, 27, 10, 0, 0, 0).getTime() };
  const sessions = new Map([
    ['doubao:s1', { id: 'doubao:s1', title: '豆包测试会话', agent_type: 'doubao', external_id: 's1' }],
    ['wb:s2', { id: 'wb:s2', title: 'WorkBuddy 会话', agent_type: 'workbuddy', external_id: 's2' }],
  ]);
  const sent = [];
  const mw = {
    ...store,
    agentSession: ({ id }) => sessions.has(id) ? { session: sessions.get(id) } : (() => { throw new Error('会话不存在'); })(),
    findAgentSessionByExternal: ({ externalId }) => {
      const s = [...sessions.values()].find(x => x.external_id === externalId);
      return s ? { id: s.id, title: s.title, agentType: s.agent_type, externalId } : null;
    },
    agentSessions: () => ({ sessions: [...sessions.values()] }),
  };
  const service = createAutomationService({
    mw,
    agentChat: { sendMessage: async opts => { sent.push(opts); return { ok: true }; } },
    now: () => nowRef.value,
  });

  assert.throws(() => service.createHub({ title: '测试', sessionId: 'wb:s2', body: 'hi', schedule: { freq: 'MINUTELY', interval: 5 } }), /暂不支持定时发送/);
  const created = service.createHub({
    title: '早报提醒',
    sessionId: 'doubao:s1',
    body: '整理今日 AI 早报并发给我',
    schedule: { freq: 'MINUTELY', interval: 5 },
  });
  assert.equal(created.task.enabled, true);
  assert.equal(created.task.nextRunAt, nowRef.value + 5 * 60_000);

  // 未到点 tick 不触发
  await service.tickOnce();
  assert.equal(sent.length, 0);

  // 推进到 5 分钟后，tick 触发并推进 next_run_at
  nowRef.value += 5 * 60_000 + 1000;
  await service.tickOnce();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { id: 'doubao:s1', body: '整理今日 AI 早报并发给我', queue: true });
  const afterTick = service.listAll().hub.find(x => x.id === created.task.id);
  assert.equal(afterTick.lastStatus, 'sent');
  assert.ok(afterTick.nextRunAt > nowRef.value, 'next_run_at 应已推进到未来');

  // 模拟错过超过 10 分钟（休眠） -> 顺延不发送
  nowRef.value = afterTick.nextRunAt + 11 * 60_000;
  const sentBeforeSkip = sent.length;
  await service.tickOnce();
  assert.equal(sent.length, sentBeforeSkip, '超过宽限期的过期任务不应补发轰炸');
  const afterSkip = service.listAll().hub.find(x => x.id === created.task.id);
  assert.equal(afterSkip.lastStatus, 'skipped');

  // 暂停 / 恢复 / 立即执行
  service.toggleHub({ id: created.task.id, enabled: false });
  assert.equal(service.listAll().hub.find(x => x.id === created.task.id).nextRunAt, null);
  const manual = await service.runNowHub({ id: created.task.id });
  assert.equal(manual.ok, true);

  // 目标会话被删除 -> 自动暂停
  sessions.delete('doubao:s1');
  await service.runNowHub({ id: created.task.id });
  const afterDel = service.listAll().hub.find(x => x.id === created.task.id);
  assert.equal(afterDel.enabled, false);
  assert.equal(afterDel.targetExists, false);

  // 删除任务
  assert.equal(service.deleteHub({ id: created.task.id }).deleted, true);
  assert.equal(service.listAll().hub.length, 0);

  // 移动端 RPC 白名单与参数收敛
  const calls = [];
  const invoker = createMobileRpcInvoker({
    actions: {
      mwAutomationCodexToggle: async p => { calls.push(p); return { ok: true }; },
      mwAutomationHubCreate: async p => { calls.push(p); return { ok: true }; },
    },
  });
  for (const m of ['mwAutomationList', 'mwAutomationCodexToggle', 'mwAutomationHubCreate', 'mwAutomationHubUpdate', 'mwAutomationHubToggle', 'mwAutomationHubDelete', 'mwAutomationHubRunNow', 'mwAutomationTargetSessions']) {
    assert.ok(MOBILE_RPC_METHODS.has(m), `${m} 应在白名单`);
  }
  await assert.rejects(() => invoker('mwAutomationUnknown', {}), e => e.status === 403);
  await invoker('mwAutomationCodexToggle', { id: TEST_UUID, enabled: false, prompt: 'hack', path: '/etc' });
  assert.deepEqual(calls[0], { id: TEST_UUID, enabled: false });
  await invoker('mwAutomationHubCreate', { title: 'T', sessionId: 's', body: 'b', schedule: { freq: 'MINUTELY', interval: 3, evil: 'x' }, admin: true });
  assert.deepEqual(calls[1], { title: 'T', sessionId: 's', body: 'b', schedule: { freq: 'MINUTELY', interval: 3 }, enabled: true });
});
