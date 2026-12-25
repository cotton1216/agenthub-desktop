(() => {
  const $=id=>document.getElementById(id);
  const api=window.agentHub;
  const ui=$('mwDialog');
  const form=$('mwForm');
  let current, filter, selected, busy=false, thread;
  const chat=$('mwChat');
  const chatForm=$('mwChatForm');
  const sessionName=id=>id?session(id)?.name??'未知会话':'我（本机操作者）';
  const timestamp=at=>new Date(at).toLocaleString();
  const msgLabel=m=>m.phase?'【'+m.phase+'｜'+(current.wp.find(w=>w.id===m.wp)?.title??'WP')+'】':'';
  function chatStatus(text){
    $('mwChatStatus').hidden=!text;$('mwChatStatus').textContent=text;
  }
  function messageRow(m,copy=false) {
    const label=sessionName(m.sender)+' → '+sessionName(m.recipient)+' · '+timestamp(m.at);
    const row=make('li','','mw-message');
    row.append(make('small',label),make('p',msgLabel(m)+m.body,'content'));
    if(copy) row.append(btn('复制转发',async()=>{
      try {await call('mwCopyMessage',label+'\n'+msgLabel(m)+m.body);chatStatus('已复制。尚未发送给真实会话。');}
      catch(e){chatStatus(e.message);}
    }));
    return row;
  }
  async function loadThread(target,before) {
    const rows=await call('mwMessages',{id:target.id,a:target.a,b:target.b,before});
    if(thread!==target || !chat.open) return;
    const list=$('mwChatHistory');
    if(!before){list.replaceChildren();target.latest=rows[0]?.seq??0;}
    list.prepend(...rows.slice().reverse().map(m=>messageRow(m,true)));
    if(!rows.length && !before)list.append(make('li','暂无消息，可从任一端记录第一条。','muted'));
    target.before=rows.at(-1)?.seq;
    $('mwChatOlder').hidden=rows.length<50;
    if(!before)list.parentElement.scrollTop=list.parentElement.scrollHeight;
  }
  function openChat(a,b) {
    const target=thread={id:current.id,a,b};
    $('mwChatTitle').textContent=sessionName(a)+' ↔ '+sessionName(b);
    const select=chatForm.elements.sender;
    select.replaceChildren();
    for(const id of [a,b]){
      const opt=make('option',sessionName(id));opt.value=id??'';select.append(opt);
    }
    chatForm.elements.body.value='';
    $('mwChatHistory').replaceChildren();
    $('mwChatOlder').hidden=true;
    chatStatus('');
    chat.showModal();
    loadThread(target).catch(e=>chatStatus(e.message));
  }
  let chatPolling=false;
  setInterval(async()=>{
    const target=thread;
    if(!chat.open || !target || chatPolling)return;
    chatPolling=true;
    try {
      const rows=await call('mwMessages',{id:target.id,a:target.a,b:target.b});
      if(target===thread && chat.open && rows[0]?.seq>(target.latest??0)){
        const list=$('mwChatHistory');
        if(!target.latest)list.replaceChildren();
        list.append(...rows.filter(m=>m.seq>(target.latest??0)).reverse().map(m=>messageRow(m,true)));
        if(!target.before){
          target.before=rows.at(-1)?.seq;
          $('mwChatOlder').hidden=rows.length<50;
        }
        target.latest=rows[0].seq;
      }
    }catch{}finally{chatPolling=false;}
  },2000);
  $('mwChatClose').onclick=()=>chat.close();
  $('mwChatOlder').onclick=async()=>{
    const button=$('mwChatOlder'),target=thread,before=target.before;
    button.disabled=true;
    try{if(before)await loadThread(target,before);}catch(e){chatStatus(e.message);}finally{button.disabled=false;}
  };
  chatForm.onsubmit=async event=>{
    event.preventDefault();
    const button=chatForm.querySelector('button[type=submit]');
    if(button.disabled)return;
    const target=thread,sender=chatForm.elements.sender.value||null,body=chatForm.elements.body.value;
    button.disabled=true;
    try {
      await call('mwMessage',{id:target.id,sender,recipient:sender===target.a?target.b:target.a,body});
      if(target===thread && chat.open){
        chatForm.elements.body.value='';
        chatStatus('已保存；已接入的会话可主动读取。');
        await loadThread(target);
      }
    } catch(e){if(target===thread && chat.open)chatStatus(e.message);}
    finally{button.disabled=false;}
  };

  const state={planned:'待派发',active:'已分配',handoff:'待接手',review:'待验收',done:'已验收'};
  const eventNames={assign:'派发',offer:'发起交接',accept:'接受交接',return:'退回交接',submit:'提交验收',approve:'验收通过',rework:'退回整改'};
  const make=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
  const btn=(text,fn)=>{const b=make('button',text);b.type='button';b.onclick=fn;return b;};
  async function call(name,arg) {const r=await api[name](arg);if(r.error)throw Error(r.error);return r.data;}
  function notify(message){$('mwStatus').hidden=!message;$('mwStatus').textContent=message;}
  async function run(fn) {if(busy)return;busy=true;notify('');try{await fn();}catch(e){notify(e.message);}finally{busy=false;}}
  const session=id=>current.sessions.find(s=>s.id===id);
  const managers=()=>current.sessions.filter(s=>s.kind==='master');
  const agentKey=agent=>agent.trim().normalize('NFKC').toLowerCase();
  const sameTeam=(a,b)=>agentKey(a.agent)===agentKey(b.agent);
  const choices=sessions=>sessions.map(s=>[s.id,s.name+' · '+s.agent]);
  const pickManager=sessions=>sessions.length>1?[['','请选择管理会话'],...choices(sessions)]:choices(sessions);
  const agentsDialog=$('agentsDialog'),agentsText=$('agentsText'),agentsSave=$('agentsSave');
  let agentsFile;
  function agentsStatus(message) {
    const status=$('agentsStatus');
    status.hidden=!message;status.textContent=message;
  }
  function loadAgents(id,file) {
    agentsFile={...file,id};
    $('agentsPath').textContent=file.path;
    agentsText.value=file.text;
    agentsFile.editorText=agentsText.value;
    $('agentsDiscard').hidden=true;
    agentsSave.disabled=file.revision!==null;
    agentsSave.textContent=file.revision===null?'创建 AGENTS.md':'保存到原文件';
    agentsStatus(file.revision===null?'根目录尚无 AGENTS.md。点击「创建」后才写入磁盘。':'');
  }
  async function openAgents() {
    const id=current.id;
    loadAgents(id,await call('mwReadAgents',id));
    agentsDialog.showModal();
  }
  agentsText.oninput=()=>{
    agentsSave.disabled=agentsFile.revision!==null && agentsText.value===agentsFile.editorText;
    $('agentsDiscard').hidden=true;
  };
  agentsSave.onclick=async()=>{
    if(agentsSave.disabled)return;
    agentsSave.disabled=true;agentsText.readOnly=true;
    try{
      const {id,revision,text:original}=agentsFile;
      const text=original.includes('\r\n')&&!original.replaceAll('\r\n','').includes('\n')
        ?agentsText.value.replaceAll('\n','\r\n'):agentsText.value;
      loadAgents(id,await call('mwSaveAgents',{id,revision,text}));
      agentsStatus('已保存到本机原文件。');
    }catch(e){agentsStatus(e.message);agentsSave.disabled=false;}
    finally{agentsText.readOnly=false;}
  };
  function closeAgents(){
    if(agentsText.readOnly)return;
    if(agentsText.value!==agentsFile.editorText){
      $('agentsDiscard').hidden=false;
      agentsStatus('还有未保存的更改，可继续编辑、保存或主动放弃。');
    }else agentsDialog.close();
  }
  $('agentsClose').onclick=closeAgents;
  $('agentsDiscard').onclick=()=>{if(!agentsText.readOnly)agentsDialog.close();};
  agentsDialog.oncancel=e=>{e.preventDefault();closeAgents();};
  function fields(title,definitions,submit,{values={},submitLabel='确认'}={}) {
    $('mwDialogTitle').textContent=title;
    const feedback=make('p','','notice');feedback.hidden=true;feedback.setAttribute('role','status');
    form.replaceChildren(feedback);
    for(const [name,label,options] of definitions) {
      const field=make('label',label,['long','root'].includes(options)?'mw-long':'');
      let control;
      if(Array.isArray(options)){
        control=make('select');
        for(const [v,t] of options){const op=make('option',t);op.value=v;control.append(op);}
      }else if(options==='long') {
        control=make('textarea');control.rows=4;control.maxLength=name==='text'?80000:3000;
      }else if(options==='root'){
        control=make('input');control.readOnly=true;control.placeholder='尚未选择根目录';
      }else{control=make('input');control.maxLength=120;}
      if(Object.hasOwn(values,name))control.value=values[name];
      control.name=name;control.required=!Array.isArray(options)||options[0]?.[1]==='请选择管理会话';
      field.append(control);
      if(options==='root')field.append(btn('选择根目录…',async()=>{
        try{const path=await call('mwChooseRoot');if(path)control.value=path;}
        catch(e){feedback.hidden=false;feedback.textContent=e.message;}
      }));
      form.append(field);
    }
    const save=make('button',submitLabel);save.type='submit';$('mwFooter').replaceChildren(save);save.setAttribute('form','mwForm');
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy)return;
      busy=true;feedback.hidden=true;save.disabled=true;
      try {await submit(Object.fromEntries(new FormData(form)));ui.close();}
      catch(e){feedback.hidden=false;feedback.textContent=e.message;}
      finally{busy=false;save.disabled=false;}
    };
    ui.showModal();
  }
  async function refresh() {
    const spaces=await call('mwList');
    $('mwSpaces').replaceChildren(...spaces.map(s=>{
      const b=btn(s.name,()=>run(async()=>{filter=null;selected=null;current=await call('mwGet',s.id);await refresh();}));
      if(s.id===current?.id)b.setAttribute('aria-current','true');
      return b;
    }));
    render();
  }
  function createSpace() {
    fields('新建项目集空间',[['name','项目集名称'],['root','项目集根目录（本机必选）','root']],async data=>{
      current=await call('mwCreate',data);filter=null;selected=null;await refresh();
    });
  }
  async function update(name,data) {
    current=await call(name,{id:current.id,...data});
    render();
  }
  function move(w,actor,action,target,note) {
    return update('mwMove',{wp:w.id,revision:w.revision,actor,action,target,note});
  }
  function graph() {
    const box=make('section','','mw-topology');
    const head=make('div','','bar');
    const register=kind=>{
      const isManager=kind==='master',name=isManager?'项目管理':'工作';
      fields('登记'+name+'会话',[
        ['name',name+'会话名'],['agent','所在 Agent（与同组会话使用同一名称）']
      ],data=>update(isManager?'mwManager':'mwWorker',data));
    };
    const controls=make('div','','actions');
    controls.append(btn('＋ 登记项目管理会话',()=>register('master')),btn('＋ 登记 Worker',()=>register('worker')));
    head.append(make('h2','Agent 团队 · Master / Worker 拓扑'),controls);
    box.append(head);
    if(!current.sessions.length)box.append(make('p','暂未登记会话。可以先整理需求或 WBS，准备实施时再登记会话。','muted'));
    const card=s=>{
      const count=current.wp.filter(w=>w.owner===s.id && w.state!=='done').length;
      const pending=current.wp.filter(w=>w.target===s.id && w.state==='handoff').length;
      const b=btn((s.kind==='master'?'项目管理 · ':'Worker · ')+s.name,()=>{
        filter=filter===s.id?null:s.id;selected=null;render();
      });
      b.className='mw-session';
      b.setAttribute('aria-pressed',String(filter===s.id));
      b.append(make('small',s.agent+' · '+count+' 项在手'+(pending?' · '+pending+' 项待接手':'')));
      const node=make('div','','mw-node');
      const actions=make('div','','actions mw-node-actions');
      actions.append(btn('与我对话',()=>openChat(null,s.id)),btn('编辑会话',()=>fields('编辑会话',[
        ['name','会话名'],['agent','所在 Agent（修改后会移动到对应组）']
      ],data=>update('mwEditSession',{session:s.id,...data}),{values:s,submitLabel:'保存'})));
      actions.append(btn('复制会话 ID',()=>run(async()=>{
        await call('mwCopyMessage',s.id);notify('已复制会话 ID（不是凭据）。');
      })));
      const teamManagers=managers().filter(m=>sameTeam(s,m));
      if(s.kind==='worker' && teamManagers.length)actions.append(btn('与本 Agent 管理者对话',()=>{
        if(teamManagers.length===1)openChat(s.id,teamManagers[0].id);
        else fields('选择管理会话',[['manager','管理会话',pickManager(teamManagers)]],async data=>{
          ui.close();openChat(s.id,data.manager);
        });
      }));
      node.append(b,actions);
      return node;
    };
    const teams=new Map();
    for(const s of current.sessions){
      const key=agentKey(s.agent);
      if(!teams.has(key))teams.set(key,[]);
      teams.get(key).push(s);
    }
    for(const members of teams.values()){
      const team=make('div','','mw-team');
      const leads=members.filter(s=>s.kind==='master'),workers=members.filter(s=>s.kind==='worker');
      team.append(make('h3',members[0].agent),make('p','项目管理会话','muted'));
      const primary=make('div','','mw-master');
      primary.append(...leads.map(card));
      if(!leads.length)primary.append(make('p','本 Agent 尚未登记项目管理会话。','muted'));
      team.append(primary,make('p','↓  分工、协调与进度反馈','mw-flow'),make('p','工作会话','muted'));
      const lane=make('div','','mw-workers');
      lane.append(...workers.map(card));
      if(!workers.length)lane.append(make('p','暂无 Worker，项目管理会话也可执行 WP。','muted'));
      team.append(lane);
      box.append(team);
    }
    const handoffs=current.wp.filter(w=>w.state==='handoff');
    if(handoffs.length){
      const links=make('div','','actions mw-handoffs');
      links.append(make('span','待接手'));
      for(const w of handoffs) links.append(btn(
        session(w.owner).name+' → '+session(w.target).name+' · '+w.title,
        ()=>{filter=null;selected=w.id;render();}
      ));
      box.append(links);
    }
    return box;
  }
  function inbox() {
    const box=make('details','','mw-inbox');
    box.append(make('summary','项目管理 · 进度收件箱'));
    const select=make('select');
    select.setAttribute('aria-label','筛选收件会话');
    for(const [id,name] of [['','所有管理会话'],...choices(managers())]){
      const option=make('option',name);option.value=id;select.append(option);
    }
    const list=make('ol');
    box.append(select,list);
    const load=async()=>{
      if(!box.open)return;
      list.replaceChildren(make('li','正在读取……','muted'));
      try{
        const rows=await call('mwInbox',{id:current.id,recipient:select.value||null});
        list.replaceChildren(...rows.map(m=>{
          const row=messageRow(m);
          row.append(btn('查看 WP',()=>{filter=null;selected=m.wp;render();$('mwBody').querySelector('.mw-detail')?.scrollIntoView({block:'nearest'});}),
            btn('打开对话',()=>openChat(m.recipient,m.sender)));
          return row;
        }));
        if(!rows.length)list.append(make('li','暂无 Worker 上报。','muted'));
      }catch(e){list.replaceChildren(make('li',e.message));}
    };
    box.ontoggle=select.onchange=load;
    return box;
  }
  function taskDetail(w) {
    const box=make('section','','mw-detail');box.append(make('h2',w.title+' · '+state[w.state]));
    const from=session(w.owner),to=session(w.target),lead=session(w.manager);
    box.append(make('p','执行归属：'+(from?.name||'未分配')+(to?' → '+to.name+'（待确认）':'')+' · WP 负责人：'+(lead?.name??'未派发'),'muted'),
      make('p','工作范围：'+w.scope,'content'),make('p','验收标准：'+w.criteria,'content'));
    const actions=make('div','','actions');
    const options=current.sessions.map(s=>[s.id,s.name+' · '+s.agent]);
    if(w.state==='planned' && !managers().length)
      box.append(make('p','已可整理 WP；派发前请在拓扑中登记项目管理会话。','muted'));
    if(w.state==='planned' && managers().length) actions.append(btn('派发 WP',()=>fields('由项目管理会话派发 WP',[
      ['manager','派发 / 验收负责人',pickManager(managers())],
      ['target','执行会话（可选管理会话自己）',options]
    ],data=>move(w,data.manager,'assign',data.target))));
    if(w.state==='active') {
      const recipients=managers().filter(m=>m.id===w.manager || sameTeam(m,from));
      if(from.kind==='worker' && recipients.length)actions.append(btn('向管理会话上报',()=>fields('上报阶段进度 · '+from.name,[
        ['recipient','收件管理会话',pickManager(recipients)],
        ['phase','上报类型',[['进展','进展'],['阻塞','阻塞'],['里程碑','里程碑']]],
        ['body','本轮已完成、下一步、风险或证据','long']
      ],async data=>{
        await call('mwMessage',{id:current.id,wp:w.id,revision:w.revision,sender:from.id,...data});
        render();
        notify('上报已保存：对应管理会话可读取。');
      })));
      const receivers=options.filter(([id])=>id!==w.owner);
      if(receivers.length) actions.append(btn('交给其他会话',()=>fields(from.name+' 发起交接',[
        ['target','接手会话',receivers],['note','已完成 / 待完成 / 风险 / 分支和 SHA 或证据','long']
      ],data=>move(w,w.owner,'offer',data.target,data.note))));
      actions.append(btn('登记提交验收',()=>fields(from.name+' 提交验收',[
        ['note','交付说明及可核对的证据','long']
      ],data=>move(w,w.owner,'submit',null,data.note))));
    }
    if(w.state==='handoff'){
      actions.append(btn('登记接手',()=>run(()=>move(w,w.target,'accept'))),
        btn('登记退回',()=>fields(to.name+' 退回交接',[['note','退回原因','long']],data=>move(w,w.target,'return',null,data.note))));
    }
    if(w.state==='review' && lead) for(const [action,label] of [['approve','登记验收通过'],['rework','登记退回整改']])
      actions.append(btn(label,()=>fields('记录验收结论 · '+lead.name,[['note','核对结论与依据','long']],data=>move(w,lead.id,action,null,data.note))));
    if(['active','handoff'].includes(w.state)) actions.append(btn(w.target?'复制交接卡':'复制任务卡',()=>run(async()=>{
      await call('mwCopyTask',{id:current.id,wp:w.id,revision:w.revision});
      notify('已复制，请核对内容后发给对应会话。Hub 未自动发送。');
    })));
    if(w.state==='review' && w.owner===w.manager)
      box.append(make('p','这是管理会话自办的 WP；此处仅登记自验，不代表独立验收。','muted'));
    box.append(actions);
    const progress=make('ol');
    box.append(make('h2','阶段进度'),progress);
    call('mwProgress',{id:current.id,wp:w.id}).then(rows=>{
      progress.replaceChildren(...rows.map(m=>messageRow(m)));
      if(!rows.length)progress.append(make('li','尚无进度上报。','muted'));
    }).catch(e=>progress.replaceChildren(make('li',e.message)));
    const history=make('ol');
    for(const e of current.events.filter(e=>e.wp===w.id)) {
      history.append(make('li',session(e.actor)?.name+' · '+eventNames[e.action]+
        (e.target?' → '+session(e.target)?.name:'')+' · '+new Date(e.at).toLocaleString()+(e.note?'\n'+e.note:''),'content'));
    }
    box.append(make('h2','流转记录'),history);
    return box;
  }
  function plan() {
    const area=make('div','','mw-plan');
    const box=make('section');
    const header=make('div','','bar');
    const scope=make('h2','WBS / WP '+(filter?' · '+session(filter).name:''));
    header.append(scope,btn('全部 WP',()=>{filter=null;render();}));
    box.append(header);
    const controls=make('div','','actions');
    controls.append(
      btn('＋ WBS',()=>fields('新建 WBS',[['title','WBS 名称'],['parent','上级 WBS',[['','顶层'],...current.wbs.map(w=>[w.id,w.title])]]],data=>update('mwWbs',data))),
      btn('导入 WBS / WP',()=>fields('粘贴 Master 提供的 JSON 方案',[['text','JSON 方案','long']],data=>update('mwImport',data))),
      btn('准备本轮拆解',()=>fields('准备本轮拆解',[
        ['requirements','本轮需求、目标与限制','long']
      ],async data=>{
        await call('mwCopyBrief',{id:current.id,...data});notify('已复制本轮拆解指令，可交给管理会话。不会自动启动会话。');
      },{submitLabel:'复制拆解指令'}))
    );
    if(current.wbs.length)controls.append(btn('＋ WP',()=>fields('新建工作包',[['wbs','所属 WBS',current.wbs.map(w=>[w.id,w.title])],
      ['title','WP 标题'],['scope','工作范围','long'],['criteria','验收标准','long']],data=>update('mwWp',data))));
    box.append(controls);
    const wpNodes=current.wp.filter(w=>!filter||w.owner===filter||w.target===filter||w.manager===filter);
    const seen=new Set();
    function branch(parent){
      const list=make('ul','','mw-tree');
      for(const wbs of current.wbs.filter(w=>w.parent===parent)){
        if(seen.has(wbs.id))continue;seen.add(wbs.id);
        const item=make('li');
        item.append(make('strong',wbs.title));
        for(const w of wpNodes.filter(w=>w.wbs===wbs.id)){
          const b=btn(w.title+' · '+state[w.state],()=>{selected=w.id;render();});
          b.className='mw-wp';b.setAttribute('aria-pressed',String(selected===w.id));item.append(b);
        }
        const sub=branch(wbs.id);if(sub.children.length)item.append(sub);
        list.append(item);
      }
      return list;
    }
    if(!current.wbs.length)box.append(make('p','尚无 WBS。可把需求交给 Master 分析，再导入拆解结果。','muted'));
    box.append(branch(null));area.append(box);
    const active=current.wp.find(w=>w.id===selected);
    if(active)area.append(taskDetail(active));
    else area.append(make('section','选择一个 WP，查看范围、验收标准、交接和历史。','muted'));
    return area;
  }
  function render() {
    const body=$('mwBody');
    if(!current){body.replaceChildren(make('h1','项目集空间'),make('p','项目集可包含多个 Agent 团队，每个团队可登记多位项目管理会话与工作会话。'),btn('新建项目集空间',createSpace));return;}
    const head=make('div','','bar');
    head.append(make('h1',current.name),make('span','本机记录 · 人工确认','badge'));
    const intro=make('section');
    const root=make('div','','mw-root');
    const rootBar=make('div','','bar');
    rootBar.append(make('h2','项目集根目录'),current.root?
      btn('查看 / 编辑 AGENTS.md',()=>run(openAgents)):
      btn('绑定根目录',()=>fields('绑定现有项目集根目录',[['root','选择一个本机根目录','root']],data=>update('mwSetRoot',data))));
    root.append(rootBar,make('p',current.root||'此项目集尚未绑定本机根目录；任务和历史已保留。','content muted'));
    if(current.root)root.append(make('p','Master、Worker 从这里找到项目集规则；具体实施仍按任务指定的仓库或工作树。','muted'));
    intro.append(root);
    if(current.goal){
      const legacy=make('details');
      legacy.append(make('summary','查看创建时的历史需求'),make('p',current.goal,'content'));
      intro.append(legacy);
    }
    intro.append(make('h2','关联的本机项目目录'),make('p',current.directories.join('\n')||'尚未关联目录','content muted'),
      btn('添加项目目录',()=>run(async()=>{const path=await call('chooseWorkspace');if(path)await update('mwDirectory',{path});})));
    body.replaceChildren(head,intro,graph(),inbox(),plan());
  }
  $('mwNew').onclick=createSpace;
  $('mwClose').onclick=()=>ui.close();
  for (const [button,show] of [['openMw',true],['openDrill',false]]) $(button).onclick=()=>{
    $('mwLayout').hidden=!show;$('drillLayout').hidden=show;
    $('openMw').setAttribute('aria-pressed',String(show));$('openDrill').setAttribute('aria-pressed',String(!show));
  };
  run(async()=>{const [first]=await call('mwList');if(first)current=await call('mwGet',first.id);await refresh();});
})();
