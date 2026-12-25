import test from 'node:test';
import assert from 'node:assert/strict';
import { openManual } from '../src/manual.mjs';
import { parseDoubao } from '../src/doubao.mjs';

const response={type:'result',subtype:'success',is_error:false,session_id:'123',result:{type:'text',content:'样例输出'},tool_calls:[],tool_calls_truncated:false};

test('只接收成功且未调用工具的纯文本 CLI 结果',()=>{
  assert.deepEqual(parseDoubao(JSON.stringify(response)),{session:'123',text:'样例输出'});
  assert.throws(()=>parseDoubao('不合法'),{status:502});
  for (const invalid of [{is_error:true},{tool_calls:[{}]},{tool_calls_truncated:true},{result:{type:'text',content:''}}])
    assert.throws(()=>parseDoubao(JSON.stringify({...response,...invalid})),{status:502});
});

test('自动派发防重、异常恢复后可手动 fallback、验收卡保留原始回传',t=>{
  const store=openManual(':memory:');
  t.after(()=>store.close());
  const task=store.create({title:'样例',scope:'纯文本检查',criteria:'返回 A'});
  let item=store.transition({...task,action:'auto-start'});
  assert.throws(()=>store.transition({...task,action:'forward-doubao'}),{status:409});
  store.recover();
  item=store.get(task.id);
  assert.equal(item.state,'doubao_check');
  assert.throws(()=>store.transition({...item,action:'auto-start'}),{status:409});
  item=store.transition({...item,action:'auto-reset'});
  assert.match(store.card(item.id),/人工转发/);
  item=store.transition({...item,action:'auto-start'});
  item=store.transition({...item,action:'auto-result',summary:'会话 123',evidence:'原始输出 A'});
  assert.equal(item.state,'review_ready');
  assert.match(store.card(item.id),/WorkBuddy 独立验收[\s\S]*原始输出 A/);
});
