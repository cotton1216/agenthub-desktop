(() => {
  const $=id=>document.getElementById(id);
  const api=window.agentHub;
  const ui=$('mwDialog');
  const form=$('mwForm');
  let current, filter, selected, busy=false, thread;
  let chatThread=null;
  const chatDrafts=new Map();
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
  const agentsPage=$('agentsPage'),agentsText=$('agentsText'),agentsSave=$('agentsSave');
  let agentsFile, pendingAgentsNavigation;
  function agentsStatus(message) {
    const status=$('agentsStatus');
    status.hidden=!message;status.textContent=message;
  }
  function loadAgents(id,file,path) {
    agentsFile={...file,id,projectPath:path};
    $('agentsTitle').title=file.path;
    agentsText.value=file.text;
    agentsFile.editorText=agentsText.value;
    pendingAgentsNavigation=undefined;
    $('agentsDiscard').hidden=true;
    agentsSave.disabled=file.revision!==null;
    agentsSave.textContent=file.revision===null?'创建 AGENTS.md':'保存';
    agentsStatus(file.revision===null?'当前目录尚无 AGENTS.md。点击「创建」后才写入磁盘。':'');
  }
  function showAgents(show) {
    agentsPage.hidden=!show;
    $('mwBody').hidden=show;
    indexTree();
    $('mwMain').scrollTop=0;
  }
  function leaveAgents(next=()=>{}) {
    if(agentsPage.hidden){next();return;}
    if(agentsText.readOnly)return;
    if(agentsText.value!==agentsFile.editorText){
      pendingAgentsNavigation=next;
      $('agentsDiscard').hidden=false;
      agentsStatus('还有未保存的更改。可以先保存，或点「放弃更改」后继续。');
      return;
    }
    showAgents(false);next();
  }
  function openAgents(path) {
    if(!agentsPage.hidden && agentsFile?.projectPath===path && agentsFile.id===current.id)return;
    leaveAgents(()=>run(async()=>{
      const id=current.id;
      loadAgents(id,await call('mwReadAgents',{id,path}),path);
      showAgents(true);
    }));
  }
  agentsText.oninput=()=>{
    agentsSave.disabled=agentsFile.revision!==null && agentsText.value===agentsFile.editorText;
    pendingAgentsNavigation=undefined;
    $('agentsDiscard').hidden=true;
  };
  agentsSave.onclick=async()=>{
    if(agentsSave.disabled)return;
    agentsSave.disabled=true;agentsText.readOnly=true;
    try{
      const {id,revision,projectPath}=agentsFile;
      const text=agentsText.value;
      loadAgents(id,await call('mwSaveAgents',{id,path:projectPath,revision,text}),projectPath);
      agentsStatus('已保存到本机原文件。');
    }catch(e){agentsStatus(e.message);agentsSave.disabled=false;}
    finally{agentsText.readOnly=false;}
  };
  $('agentsClose').onclick=()=>leaveAgents();
  $('agentsDiscard').onclick=()=>{
    if(agentsText.readOnly)return;
    const next=pendingAgentsNavigation;
    pendingAgentsNavigation=undefined;
    showAgents(false);
    next?.();
  };
  function fields(title,definitions,submit,{values={},submitLabel='确认'}={}) {
    $('mwDialogTitle').textContent=title;
    const feedback=make('p','','notice');feedback.hidden=true;feedback.setAttribute('role','status');
    form.replaceChildren(feedback);
    const markdown=new Map();
    const multiple=[];
    for(const [name,label,options] of definitions) {
      if(options?.paths||options?.items){
        const group=make('fieldset','','mw-long mw-path-options');
        group.append(make('legend',label));
        const items=options.items??options.paths.map(path=>[path,path]);
        for(const [value,label] of items){
          const row=make('label',label);
          const checkbox=make('input');checkbox.type='checkbox';checkbox.name=name;checkbox.value=value;
          checkbox.checked=options.selected?options.selected.includes(value):true;
          row.prepend(checkbox);group.append(row);
        }
        multiple.push(name);form.append(group);continue;
      }
      const field=make('label',label,['long','root','markdown','readonly'].includes(options)?'mw-long':'');
      let control;
      if(Array.isArray(options)){
        control=make('select');
        for(const [v,t] of options){const op=make('option',t);op.value=v;control.append(op);}
      }else if(options==='markdown'){
        control=make('markdown-editor');control.setAttribute('name',name);control.setAttribute('editor-label',label);
        markdown.set(name,control);
      }else if(options==='long'||options==='readonly') {
        control=make('textarea');control.rows=4;control.maxLength=name==='text'?80000:3000;control.readOnly=options==='readonly';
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
      try {
        const fields=new FormData(form),data=Object.fromEntries(fields);
        for(const [name,editor] of markdown)data[name]=editor.value;
        for(const name of multiple)data[name]=fields.getAll(name);
        await submit(data);ui.close();
      }
      catch(e){feedback.hidden=false;feedback.textContent=e.message;}
      finally{busy=false;save.disabled=false;}
    };
    ui.showModal();
  }
  async function refresh() {
    const spaces=await call('mwList');
    $('mwSpaces').replaceChildren(...spaces.map(s=>{
      const option=make('option',s.name);option.value=s.id;return option;
    }));
    $('mwSpaces').hidden=!spaces.length;
    $('mwSpaces').labels[0].hidden=!spaces.length;
    if(current)$('mwSpaces').value=current.id;
    render();
  }
  function createSpace() {
    fields('新建项目集空间',[['name','项目集名称'],['root','项目集根目录（本机必选）','root']],async data=>{
      current=await call('mwCreate',data);filter=null;selected=null;chatThread=null;page='requests';await refresh();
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
    controls.append(btn('邀请 Agent 自注册',()=>fields('邀请 Agent 自注册',[
      ['agent','所属 Agent'],['kind','限定角色',[['worker','工作会话'],['master','项目管理会话']]]
    ],async data=>{
      await call('mwInvite', {id:current.id,...data});
      notify('一次性邀请码已复制，15 分钟有效。仅交给对应 Agent，通过本机 POST /mw/register 完成登记。');
    },{submitLabel:'生成并复制邀请'})));
    controls.append(btn('＋ 登记项目管理会话',()=>register('master')),btn('＋ 登记 Worker',()=>register('worker')));
    head.append(make('h2','Agent 团队 · Master / Worker 拓扑'),controls);
    box.append(head);
    if(!current.sessions.length)box.append(make('p','暂未登记会话。可以先整理需求或 WBS，准备实施时再登记会话。','muted'));
    const card=s=>{
      const count=current.wp.filter(w=>w.owner===s.id && w.state!=='done').length;
      const pending=current.wp.filter(w=>w.target===s.id && w.state==='handoff').length;
      const b=btn((s.kind==='master'?'项目管理 · ':'Worker · ')+s.name,()=>{
        filter=s.id;selected=null;page='board';render();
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
      if(current.paired.includes(s.id))actions.append(btn('断开 Agent 接入',()=>fields('撤销 '+s.name+' 的自注册凭据',[],()=>update('mwRevokePair',{session:s.id}),{submitLabel:'撤销凭据'})));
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
        ()=>{filter=null;selected=w.id;page='plan';render();}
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
          row.append(btn('查看 WP',()=>{filter=null;selected=m.wp;page='plan';render();$('mwBody').querySelector('.mw-detail')?.scrollIntoView({block:'nearest'});}),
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
    actions.append(btn('打开 WP 会话',()=>run(()=>openProjectThread('wp',w.id))));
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
  function requirements() {
    const box=make('section');
    const head=make('div','','bar');
    head.append(make('h2','需求与交付'),btn('＋ 发布需求',()=>fields('发布项目集需求',[
      ['title','需求标题'],['body','需求、范围及验收目标','markdown']
    ],data=>update('mwPublish',data),{submitLabel:'发布'})));
    box.append(head);
    if(!current.requirements.length)box.append(make('p','先发布需求，再委派管理会话拆解；审核方案后才生成 WBS 与 WP。','muted'));
    const states={published:'待委派拆解',delegated:'待提交拆解',review:'待确认方案',planned:'已生成 WBS / WP'};
    for(const r of current.requirements){
      const row=make('article','','mw-demand');
      const title=make('div','','bar');
      title.append(make('h3',r.title),make('span',states[r.state],'badge'));row.append(title);
      const details=make('details');
      details.append(make('summary','查看需求正文'),make('p',r.body,'content'));
      row.append(details);
      if(r.planner)row.append(make('p','拆解会话：'+session(r.planner)?.name,'muted'));
      const actions=make('div','','actions');
      const data={requirement:r.id,revision:r.revision};
      actions.append(btn('打开需求会话',()=>run(()=>openProjectThread('requirement',r.id))));
      if(['published','delegated'].includes(r.state)){
        if(managers().length)actions.append(btn(r.planner?'更换拆解会话':'委派拆解',()=>fields('委派需求拆解',[
          ['planner','项目管理会话',pickManager(managers())]
        ],form=>update('mwDelegatePlan',{...form,...data}))));
        else actions.append(btn('登记或邀请管理会话',()=>{page='team';render();}));
      }
      if(r.state==='delegated')actions.append(
        btn('复制需求拆解指令',()=>run(async()=>{
          await call('mwCopyBrief',{id:current.id,requirements:r.title+'\n'+r.body});
          notify('已复制拆解指令，未启动外部会话。');
        })),
        btn('人工回填拆解',()=>fields('回填拆解方案',[['text','WBS / WP JSON','long']],form=>update('mwManualPlan',{...data,...form})))
      );
      if(r.state==='review')actions.append(
        btn('查看并确认方案',()=>run(async()=>{
          const result=await call('mwRequirement',{id:current.id,requirement:r.id});
          fields('确认拆解方案',[['text','WBS / WP JSON（只读）','readonly']],
            ()=>update('mwReviewPlan',{...data,accept:true}),{values:{text:result.plan},submitLabel:'确认并生成 WBS / WP'});
        })),
        btn('退回重做',()=>fields('退回拆解方案',[],()=>update('mwReviewPlan',{...data,accept:false}),{submitLabel:'确认退回'}))
      );
      if(r.state==='planned')actions.append(btn('打开 WBS / WP',()=>{filter=null;page='plan';render();}));
      row.append(actions);box.append(row);
    }
    return box;
  }
  function board() {
    const container=make('section');
    const head=make('div','','bar'),select=make('select');
    select.setAttribute('aria-label','按会话筛选任务');
    for(const [id,name] of [['','全部会话'],...choices(current.sessions)]){
      const option=make('option',name);option.value=id;select.append(option);
    }
    select.value=filter??'';
    select.onchange=()=>{filter=select.value||null;render();};
    head.append(make('h2','任务看板'),select);container.append(head);
    const columns=make('div','','mw-board');
    const visible=current.wp.filter(w=>!filter||[w.owner,w.target,w.manager].includes(filter));
    for(const [key,label] of Object.entries(state)){
      const matches=visible.filter(w=>w.state===key);
      const lane=make('div','','mw-board-lane');
      lane.append(make('h3',label+' · '+matches.length));
      if(!matches.length)lane.append(make('p','暂无 WP','muted'));
      for(const w of matches){
        const b=btn(w.title,()=>{selected=w.id;filter=null;page='plan';render();});
        b.append(make('small',session(w.owner)?.name??'未分配'));
        lane.append(b);
      }
      columns.append(lane);
    }
    container.append(columns,inbox());return container;
  }
  function indexTree(){
    const tree=$('mwTree');
    tree.replaceChildren();
    if(!current)return;
    const top=make('details','','mw-tree-root');top.open=true;
    top.append(make('summary','本机项目索引'));
    if(current.root){
      const rule=btn('AGENTS.md',()=>openAgents());
      rule.title=current.root+'/AGENTS.md';
      if(!agentsPage.hidden&&!agentsFile?.projectPath)rule.setAttribute('aria-current','true');
      top.append(rule);
    }
    const groups=new Map();
    const grouped=(parent,label,key)=>{
      if(groups.has(key))return groups.get(key);
      const group=make('details','','mw-tree-project');group.open=true;
      group.append(make('summary',label));parent.append(group);groups.set(key,group);return group;
    };
    for(const path of [...current.directories].sort((a,b)=>a.localeCompare(b,'zh-CN'))){
      const local=current.root&&(path===current.root||path.startsWith(current.root+'/'));
      const parts=local?(path===current.root?['根目录项目']:path.slice(current.root.length+1).split('/')):[path.split('/').at(-1)||path];
      let node=local?top:grouped(top,'外部项目','external');
      let key='local';
      for(const label of parts.slice(0,-1)){
        key+='/'+label;node=grouped(node,label,key);
      }
      const row=make('details','','mw-tree-project');
      row.append(make('summary',parts.at(-1)));
      row.title=path;
      const rule=btn('AGENTS.md',()=>openAgents(path));
      if(!agentsPage.hidden&&agentsFile?.projectPath===path){row.open=true;rule.setAttribute('aria-current','true');}
      row.append(rule);
      node.append(row);
    }
    tree.append(top);
  }
  function showIndex() {
    const box=make('section');
    const title=make('div','','bar'),actions=make('div','','actions');
    if(current.root)actions.append(btn('扫描根目录',()=>scanIndex(current.root)));
    actions.append(btn('＋ 选择本机项目',()=>run(async()=>{
      const path=await call('chooseWorkspace');
      if(path)await update('mwIndex',{paths:[path]});
    })));
    title.append(make('h2','本机项目索引'),actions);
    box.append(title,make('p',current.root??'尚未绑定项目集根目录。','content muted'));
    if(!current.root)box.append(btn('绑定根目录',()=>fields('绑定项目集根目录',[['root','选择一个本机根目录','root']],data=>update('mwSetRoot',data))));
    else box.append(btn('查看 / 编辑 AGENTS.md',()=>openAgents()));
    for(const path of current.directories){
      const row=make('article','','mw-index-row');
      const label=make('p',path,'content');
      const more=make('details','','mw-index-more');
      const summary=make('summary','更多');
      summary.setAttribute('aria-label','更多操作：'+path);
      const buttons=make('div','','mw-index-commands');
      buttons.append(btn('扫描此索引目录',()=>scanIndex(path)),
        btn('更换路径',()=>run(async()=>{
          const next=await call('chooseWorkspace');if(next)await update('mwIndex',{old:path,paths:[next]});
        })),btn('移出索引',()=>fields('从索引移除：'+path,[],()=>update('mwIndex',{old:path,paths:[]}),{submitLabel:'仅移除索引'})));
      buttons.addEventListener('click',e=>{if(e.target.closest('button'))more.open=false;});
      more.append(summary,buttons);
      row.append(label,btn('AGENTS.md',()=>openAgents(path)),more);box.append(row);
    }
    if(current.goal){
      const legacy=make('details');
      legacy.append(make('summary','查看创建时的历史需求'),make('p',current.goal,'content'));
      box.append(legacy);
    }
    return box;
  }
  function scanIndex(path){
    return run(async()=>{
      const result=await call('mwScan',{id:current.id,path});
      const paths=result.paths.filter(dir=>!current.directories.includes(dir)).slice(0,100);
      const note=result.truncated||result.paths.length>100?'扫描达到范围上限，可以再指定一级目录。':'仅检查浅层 Git 项目，不写入文件。';
      if(!paths.length){notify('没有发现新的 Git 项目。'+note);return;}
      fields('确认加入项目索引',[['paths',note,{paths}]],async data=>{
        if(!data.paths.length)throw Error('请至少勾选一项。');
        await update('mwIndex',data);
      },{submitLabel:'加入索引'});
    });
  }
  async function openProjectThread(kind,context){
    const t=await call('mwThreadOpen',{id:current.id,kind,context});
    chatThread=t.id;
    page='conversations';
    render();
  }
  function conversations(){
    const id=current.id;
    const container=make('section','','mw-conversations');
    const index=make('div','','mw-conversation-list'),detail=make('div','','mw-conversation-detail');
    const threads=make('nav');threads.setAttribute('aria-label','项目集会话列表');
    index.append(make('h2','会话'),btn('打开项目集讨论',()=>run(()=>openProjectThread('project'))),threads);
    container.append(index,detail);
    const list=async()=>{
      try{
        const items=await call('mwThreads',id);
        if(!container.isConnected)return;
        threads.replaceChildren(...items.map(t=>{
          const label={project:'项目集',requirement:'需求',wp:'WP'}[t.kind]+' · '+t.title;
          const row=btn(label,()=>{chatThread=t.id;render();});
          if(t.id===chatThread)row.setAttribute('aria-current','true');
          return row;
        }));
        if(!items.length)threads.append(make('p','暂无讨论。从需求、WP 或项目集打开。','muted'));
      }catch(e){if(container.isConnected)threads.replaceChildren(make('p',e.message,'notice'));}
    };
    queueMicrotask(list);
    if(!chatThread){detail.append(make('p','选择一个线程，或打开项目集讨论。','muted'));return container;}
    const key=chatThread;
    const draft=chatDrafts.get(key)??{text:'',mentions:[],request:null};
    chatDrafts.set(key,draft);
    const title=make('h2','会话'),members=make('p','','muted');
    const contextLink=make('div','','actions');
    const history=make('ol','','mw-conversation-history');history.setAttribute('aria-label','消息历史');
    const status=make('p','','muted');status.setAttribute('role','status');
    const composer=make('form','','mw-conversation-form');
    const area=make('textarea');area.rows=3;area.maxLength=3000;area.required=true;area.value=draft.text;
    area.setAttribute('aria-label','会话消息');area.placeholder='输入消息；输入 @ 选择具体会话';
    const chips=make('div','','mw-mention-chips');
    const picker=make('div','','mw-mention-picker');picker.hidden=true;
    const search=make('input');search.placeholder='搜索 Agent 或会话';search.setAttribute('aria-label','搜索可提及会话');
    const choicesList=make('div','','mw-mention-options');
    picker.append(search,choicesList);
    const send=make('button','发送消息');send.type='submit';
    let payload,older=[],sending=false,timer,loading=false;
    const mentionButton=btn('@ 提及会话',()=>{if(!sending)togglePicker(picker.hidden,true);});
    const olderButton=btn('加载更早消息',async()=>{
      const before=older.at(-1)?.seq??payload?.posts.at(-1)?.seq;
      if(!before)return;
      olderButton.disabled=true;
      try{
        const previous=await call('mwThreadRead',{id,thread:key,before});
        older.push(...previous.posts);drawMessages();
        olderButton.hidden=previous.posts.length<50;
      }catch(e){status.textContent=e.message;}finally{olderButton.disabled=false;}
    });
    olderButton.hidden=true;
    composer.append(chips,area,picker,mentionButton,send);
    detail.append(title,contextLink,members,olderButton,history,status,composer);
    function drawChips(){
      chips.replaceChildren(...draft.mentions.map(id=>{
        const person=payload?.members.find(s=>s.id===id);
        const label=person?person.agent+' / '+person.name:'已移除的会话';
        const chip=btn('@'+label+' ×',()=>{
          if(sending)return;
          draft.mentions=draft.mentions.filter(m=>m!==id);draft.request=null;drawChips();drawPicker();
        });
        chip.title='移除提及';return chip;
      }));
    }
    const atTrigger=()=>/@[^@\s]{0,80}$/.exec(area.value.slice(0,area.selectionStart));
    function togglePicker(open,focus){
      picker.hidden=!open;
      if(open){if(focus)search.value='';drawPicker();if(focus)search.focus();}
    }
    function drawPicker(){
      if(picker.hidden)return;
      const query=search.value.trim().toLowerCase();
      const available=(payload?.members??[]).filter(s=>!draft.mentions.includes(s.id)&&
        (s.agent+' '+s.name).toLowerCase().includes(query));
      const groups=new Map();
      for(const s of available){
        if(!groups.has(s.agent))groups.set(s.agent,[]);
        groups.get(s.agent).push(s);
      }
      choicesList.replaceChildren();
      for(const [agent,sessions] of groups){
        choicesList.append(make('strong',agent));
        for(const s of sessions)choicesList.append(btn(s.name+' · '+(s.kind==='master'?'管理会话':'工作会话')+
          ' · '+(s.paired?'已自注册':'未确认接入'),()=>{
            if(sending)return;
            draft.mentions.push(s.id);draft.request=null;
            const match=atTrigger();
            if(match)area.setRangeText('',match.index,area.selectionStart,'end');
            draft.text=area.value;
            togglePicker(false);drawChips();area.focus();
          }));
      }
      if(!available.length)choicesList.append(make('p','没有匹配的线程成员。先用「管理参与会话」添加。','muted'));
    }
    area.oninput=()=>{
      draft.text=area.value;draft.request=null;
      const match=atTrigger();
      if(match){search.value=match[0].slice(1);togglePicker(true);}
      else togglePicker(false);
    };
    search.oninput=drawPicker;
    picker.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();togglePicker(false);area.focus();}};
    area.onkeydown=e=>{if(e.key==='Escape'&&!picker.hidden){e.preventDefault();togglePicker(false);}};
    function drawMessages(){
      const scrolledToEnd=history.scrollHeight-history.scrollTop-history.clientHeight<32;
      const p=new Map([...older,...(payload?.posts??[])].map(post=>[post.seq,post]));
      const allPosts=[...p.values()].sort((a,b)=>a.seq-b.seq);
      history.replaceChildren(...allPosts.map(post=>{
        const item=make('li','','mw-message');
        item.append(make('small',post.sender_label+' · '+timestamp(post.at)),make('p',post.body,'content'));
        for(const m of post.mentions){
          const target=make('span','@'+m.display_name+' · '+(m.delivered?'Agent 已确认收到':'待收件确认'),'badge');
          item.append(target);
        }
        if(!post.sender && post.mentions.some(m=>!m.delivered))item.append(btn('复制手动转发',()=>run(async()=>{
          await call('mwCopyMessage',payload.thread.title+'\n'+post.body);
          notify('已复制，尚未获得接收回执。');
        })));
        return item;
      }));
      if(!allPosts.length)history.append(make('li','还没有消息。可先添加参与会话，再用 @ 指定收件人。','muted'));
      if(scrolledToEnd)history.scrollTop=history.scrollHeight;
    }
    async function refreshThread(initial=false){
      if(loading)return;
      loading=true;
      try{
        const result=await call('mwThreadRead',{id,thread:key});
        if(!container.isConnected)return;
        const previous=payload;
        payload=result;
        if(!previous||previous.thread.revision!==payload.thread.revision||JSON.stringify(previous.members)!==JSON.stringify(payload.members)){
          title.textContent=payload.thread.title;
          members.textContent='参与会话：'+(payload.members.map(s=>s.name).join('、')||'暂无（仅本机操作者可见）');
          contextLink.replaceChildren(btn('管理参与会话',()=>{
            fields('管理线程参与会话',[['members','选择该线程可访问的会话',{
              items:choices(current.sessions),selected:payload.members.map(s=>s.id)
            }]],async data=>{
              await call('mwThreadMembers',{id,thread:key,revision:payload.thread.revision,...data});
              await refreshThread();
            },{submitLabel:'保存参与会话'});
          }));
          if(payload.thread.kind!=='project')contextLink.append(btn('返回关联'+(payload.thread.kind==='wp'?' WP':'需求'),()=>{
            if(payload.thread.kind==='wp'){filter=null;selected=payload.thread.context;page='plan';}
            else page='requests';
            render();
          }));
          drawChips();drawPicker();
        }
        if(initial)olderButton.hidden=payload.posts.length<50;
        if(!previous||JSON.stringify(previous.posts)!==JSON.stringify(payload.posts))drawMessages();
      }catch(e){if(container.isConnected)status.textContent=e.message;}
      finally{loading=false;}
    }
    composer.onsubmit=async event=>{
      event.preventDefault();
      if(sending||!payload)return;
      sending=true;send.disabled=true;area.readOnly=true;
      try{
        draft.request??=crypto.randomUUID();
        await call('mwThreadSend',{id,thread:key,request:draft.request,body:draft.text,mentions:draft.mentions});
        draft.text='';draft.mentions=[];draft.request=null;area.value='';
        drawChips();togglePicker(false);
        status.textContent='已保存到本机；@ 提及由接入会话主动收取，未确认时不会显示送达。';
        await refreshThread();
        list();
      }catch(e){status.textContent=e.message;}
      finally{sending=false;send.disabled=false;area.readOnly=false;}
    };
    queueMicrotask(()=>{
      if(!container.isConnected)return;
      refreshThread(true);
      timer=setInterval(()=>{
        if(!container.isConnected){clearInterval(timer);return;}
        refreshThread();
      },2000);
    });
    return container;
  }
  function render() {
    const body=$('mwBody'),menu=$('mwMenu');
    menu.replaceChildren();indexTree();
    if(!current){body.replaceChildren(make('h1','项目集空间'),make('p','选择本机目录创建项目集，然后发布需求。'),btn('新建项目集空间',createSpace));return;}
    const pages=[['requests','需求与交付',requirements],['conversations','会话',conversations],['board','任务看板',board],['plan','WBS / WP',plan],['team','Agent 团队',graph],['index','项目索引',showIndex]];
    for(const [key,label] of pages){
      const button=btn(label,()=>leaveAgents(()=>{page=key;filter=null;selected=null;render();}));
      if(key===page)button.setAttribute('aria-current','true');
      menu.append(button);
    }
    const head=make('div','','bar');
    head.append(make('h1',current.name),btn('刷新',()=>run(async()=>{current=await call('mwGet',current.id);render();})));
    body.replaceChildren(head,pages.find(p=>p[0]===page)[2]());
  }
  $('mwSpaces').onchange=()=>{
    const select=$('mwSpaces'),target=select.value;
    select.value=current.id;
    leaveAgents(()=>run(async()=>{
      const next=await call('mwGet',target);
      filter=null;selected=null;page='requests';chatThread=null;current=next;select.value=next.id;render();
    }));
  };
  $('mwNew').onclick=()=>leaveAgents(createSpace);
  $('mwClose').onclick=()=>ui.close();
  for (const [button,show] of [['openMw',true],['openDrill',false]]) $(button).onclick=()=>{
    const change=()=>{
      $('mwLayout').hidden=!show;$('drillLayout').hidden=show;
      $('mwSpaceSwitch').hidden=!show;
      $('openMw').setAttribute('aria-pressed',String(show));$('openDrill').setAttribute('aria-pressed',String(!show));
    };
    if(show)change();else leaveAgents(change);
  };
  run(async()=>{const [first]=await call('mwList');if(first)current=await call('mwGet',first.id);await refresh();});
})();
