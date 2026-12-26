import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { openMw } from '../src/mw.mjs';
import { createWecomChannel } from '../src/wecom-channel.mjs';
import { createWecomLocalServer } from '../src/wecom-local-server.mjs';
import { createWecomDelivery } from '../src/wecom-delivery.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agenthub-wecom-'));
  const mw = openMw(join(dir, 'agenthub.sqlite'));
  t.after(() => { mw.close(); rmSync(dir, { recursive: true, force: true }); });
  const a = mw.upsertExternalSession({ agentType: 'codex', externalId: 'session-A', title: '会话 A' });
  const b = mw.upsertExternalSession({ agentType: 'codex', externalId: 'session-B', title: '会话 B' });
  return { mw, a, b };
}

function frame(id, token, { chat = 'chat', user = 'owner', text, quote } = {}) {
  return { body: { msgid: id, chatid: chat, chattype: 'group', from: { userid: user }, msgtype: 'text',
    text: { content: text ?? `@助手 #${token} 已确认` }, ...(quote ? { quote } : {}) } };
}

class FakeClient extends EventEmitter {
  static last;
  constructor() { super(); FakeClient.last = this; this.replies = []; }
  connect() { this.emit('authenticated'); return this; }
  disconnect() { this.disconnected = true; }
  async replyStream(_frame, id, text) { this.replies.push({ id, text }); }
}

const token = 'a'.repeat(48);
const env = { AGENTHUB_WECOM_WEBHOOK: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=example',
  AGENTHUB_WECOM_BOT_ID: 'bot', AGENTHUB_WECOM_BOT_SECRET: 'secret', AGENTHUB_WECOM_CHAT_ID: 'chat', AGENTHUB_WECOM_USER_ID: 'owner' };

test('会话编号准确路由，重复与冲突消息不投递', async t => {
  const { mw, a, b } = fixture(t);
  const sent = [];
  const channel = createWecomChannel({ mw, env, Client: FakeClient,
    fetcher: async (_url, options) => { sent.push(JSON.parse(options.body)); return { ok: true, json: async () => ({ errcode: 0 }) }; } });
  const ma = await channel.send({ sessionId: a.id, body: 'A 的进度' });
  const mb = await channel.send({ sessionId: b.id, body: 'B 的待办' });
  assert.notEqual(ma.id, mb.id);
  assert.equal(sent.length, 2);
  await channel.start();
  const bot = FakeClient.last;
  bot.emit('message.text', frame('wrong-chat', ma.id, { chat: 'other' }));
  bot.emit('message.text', frame('wrong-user', ma.id, { user: 'other' }));
  bot.emit('message.text', frame('ambiguous', ma.id, { text: `@助手 #${ma.id} #${mb.id} 冲突` }));
  bot.emit('message.text', frame('a-1', ma.id));
  bot.emit('message.text', frame('a-1', ma.id));
  bot.emit('message.text', frame('b-1', mb.id, { text: '@助手 不同意', quote: { msgtype: 'text', text: { content: `消息 #${mb.id}` } } }));
  const ai = mw.wecomInbox({ sessionId: a.id });
  const bi = mw.wecomInbox({ sessionId: b.id });
  assert.equal(ai.replies.length, 1);
  assert.equal(bi.replies.length, 1);
  assert.equal(bi.replies[0].body, '不同意');
  assert.deepEqual(mw.wecomInbox({ sessionId: a.id, after: ai.nextAfter }).replies, []);
  assert.equal(mw.wecomMessage(ma.id).replyCount, 1);
  channel.stop();
});

test('本机入口鉴权、会话过滤、重启持久化及发送未知状态', async t => {
  const { mw, a, b } = fixture(t);
  const channel = createWecomChannel({ mw, env, Client: FakeClient,
    fetcher: async () => ({ ok: true, json: async () => ({ errcode: 0 }) }) });
  const server = createWecomLocalServer({ mw, channel, token, port: 0 });
  const port = await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${port}`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  assert.equal((await fetch(base + '/wecom/status')).status, 401);
  const sent = await fetch(base + '/wecom/send', { method: 'POST', headers, body: JSON.stringify({ sessionId: a.id, body: '请确认' }) });
  assert.equal(sent.status, 201);
  const item = await sent.json();
  mw.wecomRoute(frame('m1', item.id), { chatId: 'chat', userId: 'owner' });
  const inboxA = await (await fetch(base + `/wecom/inbox?sessionId=${encodeURIComponent(a.id)}`, { headers })).json();
  const inboxB = await (await fetch(base + `/wecom/inbox?sessionId=${encodeURIComponent(b.id)}`, { headers })).json();
  assert.equal(inboxA.replies.length, 1);
  assert.equal(inboxB.replies.length, 0);
  assert.equal((await fetch(base + '/wecom/inbox?sessionId=codex:other', { headers })).status, 404);
  assert.equal((await fetch(base + '/wecom/status', { headers: { ...headers, origin: 'https://example.com' } })).status, 403);
});

test('回复投递到来源 Codex 会话，忙碌排队且不同会话独立', async t => {
  const { mw, a, b } = fixture(t);
  const ma = mw.wecomDraft({ sessionId: a.id, body: 'A 的问题' });
  const mb = mw.wecomDraft({ sessionId: b.id, body: 'B 的问题' });
  mw.wecomMarkSent(ma.id);
  mw.wecomMarkSent(mb.id);
  mw.wecomRoute(frame('reply-a', ma.id), { chatId: 'chat', userId: 'owner' });
  mw.wecomRoute(frame('reply-b', mb.id), { chatId: 'chat', userId: 'owner' });
  const sent = [];
  let busy = true;
  const delivery = createWecomDelivery({ mw, intervalMs: 50000,
    codexBus: { isThreadBusy: id => busy && id === a.external_id },
    agentChat: { isBusy: () => false, sendMessage: async data => { sent.push(data); } } });
  delivery.start();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, b.id);
  assert.equal(mw.wecomInbox({ sessionId: a.id }).replies[0].deliveryStatus, 'queued');
  busy = false;
  delivery.wake();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].id, a.id);
  assert.match(sent[1].body, /原消息：A 的问题/);
  assert.equal(mw.wecomInbox({ sessionId: a.id }).replies[0].deliveryStatus, 'delivered');
  await delivery.stop();
});

test('跨进程重开数据库仍保持消息与来源会话映射', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agenthub-wecom-reopen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'agenthub.sqlite');
  let mw = openMw(db);
  const session = mw.upsertExternalSession({ agentType: 'codex', externalId: 'persisted-session', title: '持久会话' });
  const outbound = mw.wecomDraft({ sessionId: session.id, body: '记录需要保留' });
  mw.wecomMarkSent(outbound.id);
  mw.wecomRoute(frame('persisted-reply', outbound.id), { chatId: 'chat', userId: 'owner' });
  mw.close();
  mw = openMw(db);
  assert.equal(mw.wecomMessage(outbound.id).sessionId, session.id);
  assert.equal(mw.wecomInbox({ sessionId: session.id }).replies[0].body, '已确认');
  mw.close();
});

test('上次中断的投递标为待核对，避免重启重复执行', t => {
  const { mw, a } = fixture(t);
  const msg = mw.wecomDraft({ sessionId: a.id, body: '检查结果' });
  mw.wecomMarkSent(msg.id);
  const routed = mw.wecomRoute(frame('restart-reply', msg.id), { chatId: 'chat', userId: 'owner' });
  assert.equal(mw.wecomClaimDelivery(routed.seq), true);
  assert.equal(mw.wecomRecoverDelivery(), 1);
  assert.equal(mw.wecomInbox({ sessionId: a.id }).replies[0].deliveryStatus, 'failed');
  assert.equal(mw.wecomPendingDelivery().length, 0);
});
