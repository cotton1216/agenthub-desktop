const el = id => document.getElementById(id);
const api = window.agentHub;
const stages = {doubao_running:'豆包自动执行中',doubao_check:'豆包执行待核对',ready:'待转发给豆包',await_doubao:'待回填豆包结果',review_ready:'待转发给 WorkBuddy',await_workbuddy:'待回填 WorkBuddy 验收',done:'已验收'};
const actionNames = {'auto-start':'启动豆包 CLI 新任务','auto-result':'自动回收豆包结果','auto-failed':'自动执行未完成','auto-reset':'人工确认恢复派发','forward-doubao':'登记已人工转发给豆包', 'doubao-result':'人工回填豆包结果',
  'forward-workbuddy':'登记已人工转发给 WorkBuddy', pass:'人工回填验收通过', return:'人工回填验收退回'};
let item, preview, draftWorkspace = null, busy = false;
const workspaceLabel = path => path || '独立演练（不关联项目目录）';
function showDraftWorkspace(path) {
  draftWorkspace = path;
  el('newWorkspace').textContent = workspaceLabel(path);
  el('clearWorkspace').hidden = !path;
}
const node = (tag,text) => {const n = document.createElement(tag);if(text)n.textContent=text;return n;};
const button = (text,fn) => {const b=node('button',text);b.type='button';b.onclick=fn;return b;};
const notice = text => {el('notice').textContent=text;el('notice').hidden=!text;};
const value = async promise => {const result=await promise;if(result.error)throw Error(result.error);return result.data;};
const run = async action => {
  if (busy) return;
  busy=true; notice('');
  try { await action(); }
  catch (error) {notice(error.message);}
  finally {busy=false;}
};
async function renderList() {
  const items = await value(api.list());
  el('tasks').replaceChildren(...items.map(t=>{
    const b=button(t.title,()=>run(async()=>show(await value(api.get(t.id)))));
    b.append(node('small',stages[t.state]));
    if (t.state==='doubao_running') b.dataset.running='';
    if (t.id===item?.id) b.setAttribute('aria-current','true');
    return b;
  }));
}
async function show(task) {
  item = task;
  el('title').textContent = task?.title || '新建演练任务';
  el('state').textContent = task ? stages[task.state] : '';
  el('state').hidden = !task;
  el('detail').hidden = !task;
  if (task) {
    el('taskWorkspace').textContent=workspaceLabel(task.workspace);
    el('changeWorkspace').hidden=task.state!=='ready';
    el('detachWorkspace').hidden=task.state!=='ready' || !task.workspace;
    el('scope').textContent=task.scope;
    el('criteria').textContent=task.criteria;
    el('history').replaceChildren(...task.history.map(e=>node('li',new Date(e.created).toLocaleString()+' · '+actionNames[e.action]+
      (e.summary?'\n结论：'+e.summary+'\n证据：'+e.evidence:''))));
    renderStage(task);
  } else {el('create').reset();showDraftWorkspace(null);}
  await renderList();
  el('create').hidden = Boolean(task);
}
async function transition(t,action,data={}) {
  await show(await value(api.transition({id:t.id,revision:t.revision,action,...data})));
  notice('已保存本机记录。');
}
function renderStage(t) {
  const pane=el('current');
  pane.replaceChildren(node('h2','当前步骤'));
  const forward=t.state==='ready'?'forward-doubao':t.state==='review_ready'?'forward-workbuddy':'';
  const waiting=['await_doubao','await_workbuddy'].includes(t.state);
  if (forward || waiting) {
    pane.append(node('p',forward?'复制任务卡，粘贴到对应客户端，确认人工转发后再登记。复制本身不代表送达。':'请从对应客户端获取回复，再人工回填结论和证据。'));
    const actions=node('div'); actions.className='actions';
    const copy=button('复制任务卡',()=>run(async()=>{await value(api.copyCard(t.id));notice('已复制。请手动粘贴到对应客户端。');}));
    copy.id='copy'; actions.append(copy);
    if (t.state === 'ready') {
      const auto = button('自动派发给豆包',()=>run(async()=>{
        preview=await value(api.previewDoubao(t.id));
        el('dispatchWorkspace').textContent='任务关联：'+workspaceLabel(preview.workspace)+
          '\n实际运行：在 '+preview.runRoot+' 下新建独立空目录（不是上述关联目录）。';
        el('dispatchPrompt').textContent=preview.prompt;
        el('dispatch').showModal();
      }));
      auto.id='autoDispatch';
      actions.prepend(auto);
    }
    if (forward) actions.append(button('登记已转发',()=>run(()=>transition(t,forward))));
    pane.append(actions);
  }
  if (t.state === 'doubao_running') pane.append(node('p','正在等待豆包 CLI 回传。此时不会重复派发，也不会退出中台。'));
  if (t.state === 'doubao_check') pane.append(node('p','请先确认豆包侧的上次任务已结束或未启动。确认后可重试或改用手动转发。'),
    button('已核对，恢复派发',()=>run(()=>transition(t,'auto-reset'))));
  if (waiting) {
    const form=node('form');
    for (const [name,title] of [['summary','结论'],['evidence','可核对的证据']]) {
      const label=node('label',title), input=node('textarea'); input.name=name; input.required=true; input.maxLength=1800; input.rows=2;
      label.append(input); form.append(label);
    }
    for (const [action,label] of t.state==='await_doubao'?[['doubao-result','保存豆包结果']]:[['pass','通过验收'],['return','退回整改']]) {
      const submit=node('button',label); submit.type='submit';submit.value=action;form.append(submit);
    }
    form.onsubmit=event=>{event.preventDefault();const fields=Object.fromEntries(new FormData(form));run(()=>transition(t,event.submitter.value,fields));};
    pane.append(form);
  }
  if (t.state==='done') pane.append(node('p','独立验收已经回填。可在下方核对各阶段记录。'));
}
el('chooseWorkspace').onclick=()=>run(async()=>{
  const path=await value(api.chooseWorkspace());
  if (path) showDraftWorkspace(path);
});
el('clearWorkspace').onclick=()=>showDraftWorkspace(null);
el('changeWorkspace').onclick=()=>run(async()=>{
  const path=await value(api.chooseWorkspace());
  if (path) await show(await value(api.changeWorkspace({id:item.id,revision:item.revision,workspace:path})));
});
el('detachWorkspace').onclick=()=>run(async()=>{
  await show(await value(api.changeWorkspace({id:item.id,revision:item.revision,workspace:null})));
});
el('new').onclick=()=>run(()=>show(null));
el('create').onsubmit=event=>{event.preventDefault();const fields=Object.fromEntries(new FormData(event.currentTarget));run(async()=>show(await value(api.create({...fields,workspace:draftWorkspace}))));};
run(async()=>{const [first]=await value(api.list());await show(first ? await value(api.get(first.id)) : null);});

el('dispatchCancel').onclick=()=>el('dispatch').close();
el('dispatchConfirm').onclick=()=>run(async()=>{
  el('dispatch').close();
  const {id,revision}=preview;
  await show(await value(api.dispatchDoubao({id,revision})));
});
setInterval(()=>{
  if (busy) return;
  if (item?.state==='doubao_running') run(async()=>{
    const updated=await value(api.get(item.id));
    if(updated.revision!==item.revision) await show(updated);
  });
  else if (el('tasks').querySelector('[data-running]')) run(renderList);
},900);
