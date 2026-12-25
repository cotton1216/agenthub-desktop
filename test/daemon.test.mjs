import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createDaemon } from '../src/daemon.mjs';

const credentials = {operator:'o'.repeat(40), workers:{author:'a'.repeat(40),reviewer:'b'.repeat(40),other:'c'.repeat(40)}};

test('两个 Worker 协作：原子领取、隔离消息、回执与重启恢复', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'agenthub-test-'));
  let daemon;
  async function start() {
    daemon = createDaemon({filename:join(folder,'db.sqlite'),credentials});
    daemon.listen(0,'127.0.0.1');
    await once(daemon,'listening');
  }
  async function stop() {
    if (daemon?.listening) {
      const closed = once(daemon,'close');
      daemon.close();
      await closed;
    }
  }
  t.after(async () => { await stop(); await rm(folder,{recursive:true,force:true}); });
  await start();
  async function call(path, name, body, options = {}) {
    const token = name === 'operator' ? credentials.operator : credentials.workers[name];
    const response = await fetch('http://127.0.0.1:' + daemon.address().port + path, {
      method:body === undefined ? 'GET' : 'POST',
      headers:{authorization:'Bearer '+token, 'content-type':'application/json', ...options},
      body:body === undefined ? undefined : JSON.stringify(body)
    });
    return {status:response.status, data:await response.json()};
  }
  assert.equal((await call('/inbox','unknown')).status,401);
  assert.equal((await call('/inbox','author',undefined,{origin:'https://example.test'})).status,403);
  const {status,data:task} = await call('/tasks','operator',{title:'交付验收样例',assignee:'author',participants:['reviewer']});
  assert.equal(status,201);
  const route = '/tasks/' + task.id;
  assert.equal((await call(route,'other')).status,404);
  assert.equal((await call('/claim','reviewer',{})).data,null);
  const claims = await Promise.all([call('/claim','author',{}),call('/claim','author',{})]);
  assert.equal(claims.filter(item=>item.data).length,1);
  const attempt = claims.find(item=>item.data).data.attempt;
  assert.equal((await call(route+'/heartbeat','author',{attempt})).status,200);
  const ask = {id:randomUUID(),to:'author',body:'哪个环境验证？'};
  assert.equal((await call(route+'/messages','other',ask)).status,404);
  assert.equal((await call(route+'/messages','reviewer',ask)).status,200);
  assert.equal((await call(route+'/messages','reviewer',ask)).status,200);
  assert.equal((await call(route+'/messages','reviewer',{...ask,body:'修改内容'})).status,409);
  await stop();
  await start();
  assert.equal((await call(route,'author')).data.attempt,attempt);
  const inbox = (await call('/inbox','author')).data;
  assert.equal(inbox.length,1);
  assert.equal(inbox[0].body,ask.body);
  assert.equal((await call('/inbox/ack','reviewer',{id:ask.id})).status,404);
  assert.equal(typeof (await call('/inbox/ack','author',{id:ask.id})).data.ack,'number');
  assert.equal((await call('/inbox','author')).data.length,0);
  await call(route+'/messages','author',{id:randomUUID(),to:'reviewer',body:'本地临时验收环境'});
  assert.equal((await call('/inbox','reviewer')).data.length,1);
  assert.equal((await call(route+'/submit','reviewer',{attempt,evidence:'越权提交'})).status,409);
  assert.equal((await call(route+'/submit','author',{attempt,evidence:'验证说明'})).data.state,'review');
});

test('过期执行进入待核对，拒绝迟到回报且不会重新派发', async t => {
  const {openStore} = await import('../src/store.mjs');
  let now = 100;
  const store = openStore(':memory:',{now:()=>now,leaseMs:1000});
  t.after(()=>store.close());
  const task = store.create({title:'检查租约',assignee:'author',participants:[]});
  const {attempt} = store.claim('author');
  now += 1000;
  assert.equal(store.claim('author'),null);
  assert.equal(store.get(task.id).state,'needs_check');
  assert.throws(()=>store.submit(task.id,'author',attempt,'晚到'),{status:409});
});
