import { realpath, stat } from 'node:fs/promises';
import { createSessionRefreshThrottler } from '../src/session-refresh-throttler.mjs';
import { join, resolve } from 'node:path';
import { scanProjects } from '../src/project-index.mjs';
import { projectRoot, readAgents, readIndex, saveAgents, saveIndex } from '../src/project-root.mjs';
import { listCliSessions } from '../src/cli-sessions.mjs';
import { doubaoPrompt, findDoubao, runDoubao } from '../src/doubao.mjs';
import { Fault, required } from '../src/store.mjs';
import { createCodexModelCatalog } from '../src/agent-session-model-catalog.mjs';
import { resolveDataHome } from '../src/data-home.mjs';
import { hubEnv } from '../src/env-compat.mjs';
import { scanWorktreeBoard, filterWorktreeBoard, defaultWorktreesRoot } from '../src/worktree-board.mjs';

/**
 * 桌面端 IPC 动作表工厂（从 main.mjs 抽离，供 Electron IPC 与移动端白名单调用器共用同一套 handler）。
 * 远程/移动端调用方必须再经 src/remote/rpc-policy.mjs 白名单过滤。
 */
export function createDesktopActions({
  mw, store, bridge, agentChat, agentSyncer, agentHandoff, a2aServer, a2aClient, logoCache, imageCache,
  dialog, clipboard, getWin, runRoot, autoOnboardSpaceQuietly, localAgentAutoEffective, openExternal = null,
  discoverLocalAgents, notifySessionsChanged, extraActions = {}, wecomChannel, automationService, cloudSyncService = null,
}) {
  const sessionDetailRefreshThrottler = createSessionRefreshThrottler({
    // 手机端 refresh:true（打开详情/手动刷新）必须透传给 openSession 触发真实源重读；节流器已做单飞与最小间隔防抖
    runRefresh: (sessionId, opts) => agentChat?.openSession?.({ id: sessionId, refresh: Boolean(opts?.refresh || opts?.forceRefresh), includeTools: Boolean(opts?.includeTools) }) || Promise.resolve(),
    minIntervalMs: 4000,
  });
  const modelCatalog = createCodexModelCatalog({ cacheDir: resolveDataHome({ env: process.env }) });
  // 工作区看板：git 扫描较重（数百个目录），默认 60s 内复用同一份结果，force 可强制重扫
  let worktreeBoardCache = null;
  // 看板扫描进度：前端/手机轮询 mwWorktreeBoardProgress 显示「正在统计 42/275 · wt-xxx」
  let worktreeBoardProgress = { active: false, phase: 'idle', root: '', total: 0, done: 0, current: '', startedAt: 0, updatedAt: 0 };
  let worktreeBoardScan = null;   // { root, promise } 扫描单飞，避免重复扫描与进度互相覆盖
  let activeRun;
    const workspacePath = async path => {
      if (path == null) return null;
      if (typeof path !== 'string' || !path || path !== resolve(path)) throw new Fault(400,'请选择有效的本机目录');
      try {
        const normalized = await realpath(path);
        if ((await stat(normalized)).isDirectory()) return normalized;
      } catch {}
      throw new Fault(400,'项目目录不存在或不可访问');
    };
    const preview = id => {
      const task = store.get(id);
      if (task.state !== 'ready') throw new Fault(409,'当前阶段不能自动派发');
      return {id, revision:task.revision, workspace:task.workspace, runRoot, prompt:doubaoPrompt(store.card(id,false))};
    };
    const projectContext=item=>{
      if(!item.root)throw new Fault(409,'请先绑定项目集根目录');
      if(projectRoot(item.root)!==item.root)throw new Fault(409,'根目录已被替换为链接');
      return [
        '项目集根目录（本机）：'+JSON.stringify(item.root),
        '优先在本机读取根目录 AGENTS.md：'+JSON.stringify(join(item.root,'AGENTS.md')),
        '如任务涉及子仓，继续遵循该仓的 AGENTS.md 和明确分配的工作树；根目录不是写入授权。'
      ];
    };
    const agentsRoot=arg=>{
      const item=mw.get(typeof arg==='string'?arg:arg?.id);
      if(typeof arg==='string'||!arg.path)return item.root;
      if(!item.directories.includes(arg.path))throw new Fault(404,'目录未列入当前项目集索引');
      return arg.path;
    };
    const indexRoot=arg=>{
      const item=mw.get(arg?.id);
      if(!item.root)throw new Fault(409,'请先绑定项目集根目录');
      if(projectRoot(item.root)!==item.root)throw new Fault(409,'根目录已被替换为链接，请恢复原目录后重试');
      return item.root;
    };
    const actions = {
      mwScan:async data=>{
        const space=mw.get(data.id);
        const path=data.path??space.root;
        if(!path || (path!==space.root&&!space.directories.includes(path)))throw new Fault(400,'请先绑定根目录或添加索引目录');
        return scanProjects(path);
      },
      mwIndex:async data=>{
        if(!Array.isArray(data.paths)||data.paths.length>100||data.paths.some(p=>typeof p!=='string'||!p))
          throw new Fault(400,'请选择有效的项目目录');
        return mw.index({id:data.id,old:data.old,paths:await Promise.all(data.paths.map(workspacePath))});
      },
      mwAutoIndex:data=>mw.autoIndex(typeof data==='string'?data:data?.id),
      mwInvite:data=>{const {code,expires}=mw.invite(data);clipboard.writeText(code);return {code,expires};},
      mwInviteDispatcher:data=>{const {code,expires}=mw.inviteDispatcher(data);clipboard.writeText(code);return {code,expires};},
      mwInviteAgent:data=>{const {code,expires}=mw.inviteAgent(data);clipboard.writeText(code);return {code,expires};}, mwRevokePair:data=>mw.revokePair(data),
      mwPublish:data=>mw.publish(data), mwDelegatePlan:data=>mw.delegatePlan(data),
      mwRequirement:data=>mw.requirement(data.id,data.requirement), mwReviewPlan:data=>mw.reviewPlan(data),
      mwManualPlan:data=>{
        const requirement=mw.requirement(data.id,data.requirement);
        const user=mw.identity(requirement.planner).user;
        mw.submitPlan(user,data);
        return mw.get(data.id);
      },
      mwChooseRoot:async ()=>{
        const result=await dialog.showOpenDialog(getWin(),{title:'选择项目集根目录',properties:['openDirectory']});
        return result.canceled?null:projectRoot(result.filePaths[0]);
      },
      mwSetRoot:data=>mw.root(data),
      mwReadAgents:arg=>readAgents(agentsRoot(arg)),
      mwSaveAgents:data=>saveAgents(agentsRoot(data),data),
      mwReadIndex:arg=>readIndex(indexRoot(arg),arg?.relative),
      mwSaveIndex:data=>saveIndex(indexRoot(data),data?.relative,data),
      mwCopyBrief:data=>{
        const item=mw.get(data?.id);
        const brief=required(data.requirements,'本轮需求与目标',10500);
        clipboard.writeText([
          '# 项目集需求拆解｜'+item.name,'本轮需求与目标：'+brief,...projectContext(item),
          '请分析需求并拆成多层 WBS 与可派发的 WP，明确每个 WP 的范围与可独立验收标准。仅返回 JSON；不要执行任务或修改仓库。',
          '格式：{"wbs":[{"title":"WBS 名称","children":[],"wp":[{"title":"WP 标题","scope":"工作范围","criteria":"验收标准"}]}]}'
        ].join('\n'));
        return true;
      },
      mwCopyTask:data=>{
        const item=mw.get(data.id);
        const wp=item.wp.find(w=>w.id===data.wp);
        if(!wp) throw new Fault(404,'工作包不存在');
        if(wp.revision!==data.revision || !['active','handoff'].includes(wp.state))
          throw new Fault(409,'工作包状态已变化，请刷新核对');
        const recipient=item.sessions.find(s=>s.id===(wp.target??wp.owner));
        const handoff=item.events.find(e=>e.wp===wp.id && e.action==='offer');
        const note=wp.target?handoff?.note:null;
        clipboard.writeText([
          '# '+item.name+'｜'+wp.title, 'WP：'+wp.id,'接收会话：'+recipient.name+' · '+recipient.agent,
          wp.target?'类型：接手邀请，请先确认接手；复制不等于完成交接。':'类型：执行任务卡；请回传进展、结果和验收证据。',
          ...(wp.manager?['WP 管理会话：'+item.sessions.find(s=>s.id===wp.manager)?.name]:[]),
          ...projectContext(item),'工作范围：'+wp.scope,'验收标准：'+wp.criteria,
          ...(note?['交接说明：'+note]:[])
        ].join('\n'));
        return true;
      },
      mwThreads:id=>mw.threads(id), mwThreadOpen:data=>mw.openThread(data), mwThreadMembers:data=>mw.threadMembers(data),
      mwThreadRead:data=>mw.threadRead(data), mwThreadSend:data=>{const result=mw.threadSend(data);bridge.wake();return result;},
      mwMessages:data=>mw.messages(data), mwMessage:data=>{const result=mw.message(data);bridge.wake();return result;}, mwProgress:data=>mw.progress(data), mwInbox:data=>mw.inbox(data),mwWorktreeBoard:async data=>{
        const root=data?.root||defaultWorktreesRoot();
        const maxAge=Math.max(0,Number(data?.maxAgeMs??60000));
        const hit=worktreeBoardCache&&worktreeBoardCache.root===root&&Date.now()-worktreeBoardCache.at<maxAge&&!data?.force;
        if(!hit){
          if(!worktreeBoardScan||worktreeBoardScan.root!==root){
            worktreeBoardProgress={active:true,phase:'list',root,total:0,done:0,current:'',startedAt:Date.now(),updatedAt:Date.now()};
            const scan=scanWorktreeBoard({root,onProgress:p=>{worktreeBoardProgress={...worktreeBoardProgress,...p,active:true,updatedAt:Date.now()};}});
            worktreeBoardScan={root,promise:scan};
            scan.then(board=>{worktreeBoardCache={root,at:Date.now(),board};}).finally(()=>{
              if(worktreeBoardScan&&worktreeBoardScan.promise===scan) worktreeBoardScan=null;
              worktreeBoardProgress={...worktreeBoardProgress,active:false,phase:'done',updatedAt:Date.now()};
            });
          }
          await worktreeBoardScan.promise;
        }
        const board=worktreeBoardCache?.board||await scanWorktreeBoard({root});
        return filterWorktreeBoard(board,data?.keyword);
      },
      mwWorktreeBoardProgress:()=>({...worktreeBoardProgress,scanning:Boolean(worktreeBoardScan),cachedAt:worktreeBoardCache?.at||0,cachedRoot:worktreeBoardCache?.root||''}),
      mwBindCli:data=>{const result=mw.bindCli(data);bridge.cancel(data.session);return result;},
      mwBindAllCli:async data=>{
        const adapter=data?.adapter;
        const adapters=adapter==='codex'?['codex']:adapter==='doubao'?['doubao']:['codex','doubao'];
        const settled=await Promise.allSettled(adapters.map(a=>listCliSessions({adapter:a})));
        const candidates=settled.flatMap(item=>item.status==='fulfilled'?item.value:[]);
        const before=new Map(mw.cliBindings(data?.id).map(b=>[b.session,b]));
        const result=mw.bindAllCli({...data,candidates});
        for(const b of mw.cliBindings(data?.id)){
          const prev=before.get(b.session);
          if(!prev||prev.cliSession!==b.cliSession||prev.adapter!==b.adapter||prev.workdir!==b.workdir) bridge.cancel(b.session);
        }
        return result;
      },
      mwCliBindings:data=>mw.cliBindings(typeof data==='string'?data:data?.id),
      mwCliSessions:async data=>{
        const adapter=data?.adapter==='doubao'?'doubao':'codex';
        return listCliSessions({adapter});
      },
      mwUnbindCli:data=>{const result=mw.unbindCli(data);bridge.cancel(data.session);return result;},
      mwBridgeStart:async()=>{
        try {
          const result=await bridge.start();
          mw.addNotice({kind:'info',source:'bridge',title:'本机 CLI 桥接已启动',body:'已按绑定配置处理启动后的新收件消息，回复会自动写回 Hub。'});
          return result;
        } catch (error) {
          mw.addNotice({kind:'error',source:'bridge',title:'CLI 桥接启动失败',body:error instanceof Fault?error.message:'启动异常'});
          throw error;
        }
      },
      mwBridgeStop:async()=>{
        const result=await bridge.stop();
        mw.addNotice({kind:'info',source:'bridge',title:'本机 CLI 桥接已停止',body:'停止轮询新消息；进行中的任务已中止。'});
        return result;
      },
      mwBridgeStatus:data=>{const status=bridge.status();return {...status,receipts:data?.id?mw.bridgeStatus(data.id):[]};},
      mwBridgeRetry:data=>{mw.bridgeRetry(data);bridge.wake();return true;},
      mwLocalAgentScan:()=>({enabled:mw.getLocalAgentAuto(),effectiveEnabled:localAgentAutoEffective(),localAgents:discoverLocalAgents({env:process.env})}),
      mwLocalAgentAuto:data=>({enabled:mw.setLocalAgentAuto({enabled:data?.enabled})}),
      mwLocalAgentOnboard:data=>{
        const spaceId=typeof data==='string'?data:data?.id;
        const report=autoOnboardSpaceQuietly(spaceId,{manual:true});
        return {report:report?{added:report.added,skipped:report.skipped,boundCount:report.boundCount,workdir:report.workdir}:null,localAgents:discoverLocalAgents({env:process.env}),snapshot:report?.snapshot||mw.get(spaceId)};
      },
      mwChooseCliDir:async()=>{
        const result=await dialog.showOpenDialog(getWin(),{title:'选择 CLI 工作目录',properties:['openDirectory']});
        return result.canceled?null:workspacePath(result.filePaths[0]);
      },
      mwAgentSessions:data=>mw.agentSessions(data),
      mwAgentSessionAutoSync:data=>{const next=mw.setAgentAutoSync(data);agentSyncer.restart();return next;},
      mwAgentSession:data=>{
        const id=String(data?.id||'');
        try{agentChat?.reconcileOrphanProgress?.({sessionId:id||null});}catch{}
        const detail=mw.agentSession(data);
        detail.refreshing=false;
        if(detail&&detail.session){
          const sid=detail.session.id;
          detail.busy=Boolean(agentChat?.isBusy?.(sid)||(agentChat?.runningTurns?.()||[]).some(t=>t.sessionId===sid));
          // 手机端请求 refresh:true 时后台非阻塞重读该会话源数据（节流防并发），立即返回当前库内容，完成后由下一轮轮询取回
          if(data?.refresh&&agentChat?.openSession){
            detail.refreshing=sessionDetailRefreshThrottler.kick(sid,{refresh:Boolean(data?.refresh),includeTools:Boolean(data?.includeTools),forceRefresh:Boolean(data?.forceRefresh)});
          }
        }
        return detail;
      },
      mwAgentSessionModels:data=>modelCatalog.list({ refresh: Boolean(data?.refresh), agentType: String(data?.agentType || 'codex') }),
      mwAgentSessionSetModel:data=>mw.agentSessionSetModel(data),
      mwAgentSessionsIndex:data=>mw.bodySearchIndex(data||{}),
      mwAgentSessionsToggle:data=>agentChat.toggleSync(data),
      mwAutomationList:()=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.listAll();},
      mwAutomationCodexToggle:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.setCodexEnabled(data||{});},
      mwAutomationHubCreate:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.createHub(data||{});},
      mwAutomationHubUpdate:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.updateHub(data||{});},
      mwAutomationHubToggle:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.toggleHub(data||{});},
      mwAutomationHubDelete:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.deleteHub(data||{});},
      mwAutomationHubRunNow:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.runNowHub(data||{});},
      mwAutomationTargetSessions:data=>{if(!automationService)throw new Fault(503,'定时任务服务未就绪');return automationService.listTargetSessions(data||{});},
      mwAgentSessionsSync:()=>agentChat.syncAll(),
      mwAgentSessionOpen:data=>agentChat.openSession(data),
      mwAgentSessionCreate:data=>agentChat.createSession(data||{}),mwAgentBrowseWorkdir:data=>agentChat.browseWorkdir(data||{}),mwAgentCreateWorkdir:data=>agentChat.createWorkdir(data||{}),
      mwAgentSessionSend:data=>(cloudSyncService?cloudSyncService.sendWithPendingRecovery(data||{}):agentChat.sendMessage(data)).catch(error=>{if(error?.status===499)return{interrupted:true,...mw.agentSession({id:data?.id})};throw error;}),
      cloudSyncGetConfig:(data={})=>cloudSyncService?cloudSyncService.publicConfig({revealToken:Boolean(data.revealToken)}):null,
      cloudSyncSaveConfig:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.saveConfig(data||{});},
      cloudSyncLoginPassword:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');const r=await cloudSyncService.loginWithPassword(data||{});notifySessionsChanged?.('cloud-sync-auth');return r.config;},
      cloudSyncChangePassword:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.changePassword(data||{});},
      cloudSyncNow:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');const r=await cloudSyncService.syncNow(data||{});notifySessionsChanged?.('cloud-sync');return r;},
      cloudSyncSearchSessions:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.searchSessions(data||{});},
      cloudSyncGetMessages:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.getMessages(data||{});},
      cloudSyncPreviewResume:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.previewResume(data||{});},
      cloudSyncExecuteResume:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');const r=await cloudSyncService.executeResume(data||{});notifySessionsChanged?.('cloud-sync-resume');return r;},
      cloudSyncChooseWorkdir:async()=>{const result=await dialog.showOpenDialog(getWin(),{title:'选择本机恢复工作目录',properties:['openDirectory']});return result.canceled?null:(result.filePaths[0]||null);},
      // 仅桌面端本地打开云端 Web 控制台（禁止加入 MOBILE_RPC_METHODS）：校验 https 或本机回环 http 地址，复制已存令牌便于粘贴登录。
      cloudSyncOpenWebConsole:async()=>{
        if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');
        if(typeof openExternal!=='function')throw new Fault(503,'当前环境不支持打开外部浏览器');
        const cfg=cloudSyncService.publicConfig({revealToken:true});
        const base=String(cfg?.serverUrl||'').trim().replace(/\/+$/,'');
        let parsed=null;
        try{parsed=new URL(base);}catch{throw new Fault(400,'云端服务地址无效，请先在同步设置中填写正确的地址');}
        const isLoopback=parsed.protocol==='http:'&&(parsed.hostname==='127.0.0.1'||parsed.hostname==='localhost');
        if(parsed.protocol!=='https:'&&!isLoopback)throw new Fault(400,'网页控制台仅允许 HTTPS 或本机回环 HTTP 地址');
        const pageUrl=base+'/cloud/';
        let tokenCopied=false;
        if(cfg?.token&&clipboard?.writeText){clipboard.writeText(cfg.token);tokenCopied=true;}
        await openExternal(pageUrl);
        return{ok:true,url:pageUrl,tokenCopied};
      },
      // M3b 原始层 raw 上云/下载（仅桌面 IPC；禁止加入 MOBILE_RPC_METHODS）
      cloudSyncRawPush:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.pushRawNow(data||{});},
      cloudSyncRawList:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.listCloudRawSources(data||{});},
      cloudSyncRawDownload:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.downloadCloudRawSource(data?.sourceId,{force:Boolean(data?.force)});},
      cloudSyncRawPull:async data=>{if(!cloudSyncService)throw new Fault(503,'云同步服务未初始化');return cloudSyncService.pullRawNow(data||{});},
      mwAgentSessionContinue:data=>agentChat.continueConversation(data||{}),
      mwAgentSendQueue:data=>({ queue: agentChat.listSendQueue({ sessionId: data?.sessionId || data?.id || undefined, limit: data?.limit }), activeTurns: agentChat.runningTurns() }),
      mwAgentSendQueueCancel:data=>({ item: agentChat.cancelQueuedSend(data||{}) }),
      mwWecomStatus:()=>wecomChannel.status(),
      mwWecomSend:data=>wecomChannel.send(data),
      mwWecomInbox:data=>mw.wecomInbox(data),
      mwWecomMessage:id=>mw.wecomMessage(id),
      mwAgentSessionInterrupt:data=>agentChat.interrupt(data),
      mwAgentSessionPin:data=>mw.setAgentSessionPin(data),
      mwAgentSessionRename:data=>{
        const r=mw.renameAgentSession(data||{});
        notifySessionsChanged?.('session-rename');
        // 改名后异步补推一次云端，让网页端与其他设备也看到新名字（失败不影响本地改名）
        if(cloudSyncService) cloudSyncService.syncNow({direction:'push',maxSessions:5}).catch(()=>{});
        return r;
      },
      mwAgentSessionFollowSourceTitle:data=>{
        const r=mw.followSourceTitle(data||{});
        notifySessionsChanged?.('session-title-follow');
        if(cloudSyncService) cloudSyncService.syncNow({direction:'push',maxSessions:5}).catch(()=>{});
        return r;
      },
      mwAgentSessionOrderGet:()=>mw.getAgentSessionOrder(),
      mwAgentSessionOrderSave:data=>mw.setAgentSessionOrder(data),
      mwAgentSessionMarkRead:data=>mw.markAgentSessionRead(data),
      mwAgentSessionUnread:()=>mw.agentSessionUnread(),
      mwAgentHandoffTargets:data=>agentHandoff.targets(data),
      mwAgentHandoffStart:data=>agentHandoff.start(data),
      mwAgentHandoffs:data=>agentHandoff.list(data||{}),
      mwAgentHandoffWorktree:data=>agentHandoff.worktreeDetail(data||{}),
      mwAgentHandoffWorktreeCleanup:data=>agentHandoff.cleanupWorktree(data||{}),
      mwAgentHandoffCancel:data=>agentHandoff.cancel(data||{}),
      mwAgentHandoffRetry:data=>agentHandoff.retry(data||{}),
      mwAgentLogo:async data=>{
        const r=await logoCache.getLogo({type:data?.type||'other',url:data?.url||''});
        return r;
      },
      // 远程手机 RPC 经 createMobileRpcInvoker 传入第二参 meta（含 mobileDeviceId）；本地 IPC 只有 data
      mwAgentSessionImage:(data,meta)=>imageCache.load(
        {src:data?.src||'',sessionId:data?.sessionId||''},
        {remote:Boolean(meta?.mobileDeviceId)}
      ),
      mwA2aAgents:async data=>{
        const action=data?.action||'list';
        if(action==='list')return{agents:mw.listA2aAgents(),server:a2aServer?.info()||{running:false},card:a2aServer?.card()||null};
        if(action==='remove'){mw.removeA2aAgent(String(data?.url||''));notifySessionsChanged('a2a-agents');return{agents:mw.listA2aAgents()};}
        if(action==='add'){
          const {card,cardUrl}=await a2aClient.fetchAgentCard(data?.url);
          mw.saveA2aAgent({url:card.url,name:card.name,card,iconUrl:card.iconUrl||''});
          if(card.iconUrl){logoCache.getLogo({type:'a2a',url:card.iconUrl}).then(r=>{if(r?.dataUrl)mw.markA2aAgentLogo(card.url,true);}).catch(()=>{});}
          notifySessionsChanged('a2a-agents');
          return{saved:mw.listA2aAgents().find(a=>a.url===card.url)||null,agents:mw.listA2aAgents()};
        }
        throw new Fault(400,'未知的 A2A 智能体操作');
      },
      mwA2aStatus:()=>({...a2aServer.info(),card:a2aServer.card(),tokenRequired:Boolean(hubEnv('AGENTHUB_A2A_TOKEN'))}),
      mwAgentSessionsClear:()=>mw.clearAgentSessions(),
      mwNotices:data=>mw.notices(data),
      mwNoticeSummary:()=>mw.noticeSummary(),
      mwNoticeRead:data=>mw.markNoticesRead(data),
      mwNoticeClear:()=>mw.clearNotices(),
      mwCopyMessage:body=>{if(typeof body!=='string' || body.length>5000) throw new Fault(400,'无效的转发内容');clipboard.writeText(body);return true;},
      mwList:()=>mw.list(), mwGet:id=>mw.get(id), mwCreate:data=>{
        const created=mw.create(data);
        return autoOnboardSpaceQuietly(created.id)?.snapshot||mw.get(created.id);
      },
      mwDispatcher:data=>mw.dispatcher(data), mwManager:data=>mw.manager(data), mwWorker:data=>mw.worker(data), mwEditSession:data=>mw.editSession(data), mwWbs:data=>mw.wbs(data), mwWp:data=>mw.wp(data),
      mwImport:data=>mw.importPlan(data), mwMove:data=>mw.move(data),
      mwDirectory:async data=>{
        if (!data?.path) throw new Fault(400,'请选择目录');
        return mw.directory(data.id,await workspacePath(data.path));
      },
      list:()=>store.list(), get:id=>store.get(id),
      create:async data=>store.create({...data,workspace:await workspacePath(data?.workspace)}),
      chooseWorkspace:async ()=>{
        const result=await dialog.showOpenDialog(getWin(),{title:'选择本机项目空间',properties:['openDirectory']});
        return result.canceled ? null : workspacePath(result.filePaths[0]);
      },
      changeWorkspace:async data=>store.changeWorkspace({...data,workspace:await workspacePath(data?.workspace)}),
      transition:data=>{
        if (String(data?.action).startsWith('auto-') && data.action !== 'auto-reset') throw new Fault(400,'不允许直接修改自动执行状态');
        return store.transition(data);
      },
      previewDoubao:preview,
      dispatchDoubao:async data=>{
        const cli = await findDoubao();
        if (activeRun) throw new Fault(409,'已有豆包演练在运行，请等待结果');
        const request = preview(data?.id);
        if (request.revision !== data.revision) throw new Fault(409,'任务已变化，请重新确认发送内容');
        const running = store.transition({...request,action:'auto-start'});
        activeRun = runDoubao({cli,root:runRoot,prompt:request.prompt}).then(
          result=>store.transition({id:running.id,revision:running.revision,action:'auto-result',
            summary:'豆包 CLI 已回传文本 · 会话 ' + result.session,evidence:result.text}),
          error=>store.transition({id:running.id,revision:running.revision,action:'auto-failed',
            summary:error instanceof Fault ? error.message : '执行异常，未回填',evidence:'请先核对豆包会话，再恢复派发。'})
        ).catch(error=>console.error('无法保存豆包演练结果',error)).finally(()=>{activeRun=undefined;});
        return running;
      },
      copyCard:id=>{clipboard.writeText(store.card(id)); return true;}
    };
  return { ...actions, ...extraActions, _hasActiveRun: () => Boolean(activeRun) };
}
