import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDataHome } from '../src/data-home.mjs';
import { openMw } from '../src/mw.mjs';
import { createBridge } from '../src/bridge.mjs';
import { createWecomChannel } from '../src/wecom-channel.mjs';
import { createWecomLocalServer } from '../src/wecom-local-server.mjs';
import { createWecomDelivery } from '../src/wecom-delivery.mjs';
import { createCodexTurnBus } from '../src/codex-turn-bus.mjs';
import { createDoubaoAcpBus } from '../src/doubao-acp-bus.mjs';
import { createRuyiAcpBus } from '../src/ruyi-acp-bus.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createAgentSessionSyncer } from '../src/agent-session-syncer.mjs';
import { createCodexSessionWatcher } from '../src/codex-session-watcher.mjs';
import { createRuyiSessionWatcher } from '../src/ruyi-session-watcher.mjs';
import { ruyiSessionDirs } from '../src/local-agent-history.mjs';
import { createAgentHandoff } from '../src/agent-handoff.mjs';
import { createA2aServer } from '../src/a2a-server.mjs';
import { createA2aClient } from '../src/a2a-client.mjs';
import { createAgentLogoCache } from '../src/agent-logo-cache.mjs';
import { createAgentImageCache } from '../src/agent-image-cache.mjs';
import { discoverLocalAgents } from '../src/local-agent-discovery.mjs';
import { homedir } from 'node:os';
import { openManual } from '../src/manual.mjs';
import { Fault } from '../src/store.mjs';
import { createDesktopActions } from './actions.mjs';
import { createCloudSyncService } from '../src/cloud/service.mjs';
import { createAutomationService } from '../src/automation-service.mjs';
import { createRemoteHostController } from '../src/remote/host-controller.mjs';
import { hubEnv } from '../src/env-compat.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const entry = pathToFileURL(join(here,'index.html')).href;
const home = resolveDataHome();
app.setPath('userData', join(home,'desktop-profile'));
let win, desktopActions;
if (hubEnv('AGENTHUB_SMOKE') === '1') process.on('uncaughtException', err => { console.error('[smoke-uncaught]', err); process.exit(1); });
let store;
let mw;
let bridge;
let wecomChannel;
let wecomServer;
let wecomDelivery;
let codexBus;
let doubaoBus;
let ruyiBus;
let agentChat;
let cloudSyncService;
let agentSyncer;
let initialSyncTimer = null;
let hotSyncTimer;
let codexWatcher;
let ruyiWatcher;
let agentHandoff;
let a2aServer;
let a2aClient;
let logoCache;
let imageCache;
let remoteController;
let automationService;
let quitAfterStop = false;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.whenReady().then(() => {
    process.umask(0o077);
    mkdirSync(home,{recursive:true,mode:0o700});
    store = openManual(join(home,'agenthub.sqlite'));
    store.recover();
    mw=openMw(join(home,'agenthub.sqlite'));
    const localAgentAutoEffective=()=>{
      if(hubEnv('AGENTHUB_LOCAL_AGENT_AUTO')==='0')return false;
      if(hubEnv('AGENTHUB_LOCAL_AGENT_AUTO')==='1')return true;
      try{return mw.getLocalAgentAuto();}catch{return false;}
    };
    const autoOnboardSpaceQuietly=(spaceId,{manual=false}={})=>{
      if(!manual && !localAgentAutoEffective())return null;
      try{
        const report=mw.autoOnboardLocalAgents({id:spaceId,candidates:discoverLocalAgents({env:process.env}),manual,defaultWorkdir:homedir()});
        if(report.added.length){
          mw.addNotice({
            kind:'info',source:'bridge',
            title:(manual?'已手动接入':'已自动接入')+'本机智能体：'+report.added.map(item=>item.agentLabel).join('、'),
            body:'已为'+report.added.map(item=>item.agentLabel+'（1 管理会话 + 1 工作会话）').join('、')+'登记会话并绑定 auto 独立新会话；不会自动唤醒客户端，桥接仍由「启动桥接」控制。',
          });
        }
        return report;
      }catch(error){
        console.warn('[compere] 本机智能体自动接入失败：',error?.message||error);
        return null;
      }
    };
    for(const spaceItem of mw.list()) autoOnboardSpaceQuietly(spaceItem.id);
    codexBus=createCodexTurnBus({env:process.env});
    doubaoBus=createDoubaoAcpBus({env:process.env});
    ruyiBus=createRuyiAcpBus({env:process.env,cacheDir:join(home,'ruyi-acp')});
    bridge=createBridge({mw,codexBus});
    const notifySessionsChanged=(reason='update',extra={})=>{try{if(win&&!win.isDestroyed())win.webContents.send('mw-agent-sessions-changed',{at:Date.now(),reason,...extra});}catch{};try{remoteController?.broadcast(reason,extra);}catch{}};
    const startCodexWatcher=()=>{try{const enabled=mw.agentSessions().enabled;if(enabled)codexWatcher?.start(mw.agentSessions().directory);else codexWatcher?.stop();}catch{}};
    const startRuyiWatcher=()=>{try{const enabled=mw.agentSessions().enabled;if(enabled)ruyiWatcher?.start();else ruyiWatcher?.stop();}catch{}};
    logoCache=createAgentLogoCache({dataDir:home,builtinDir:join(here,'../src/assets/agent-logos')});
    imageCache=createAgentImageCache({dataDir:home,resolveSessionCwd:id=>{try{return mw.agentSession({id})?.session?.cwd||null;}catch{return null;}}});
    a2aClient=createA2aClient({});
    agentChat=createAgentSessionChat({
      mw,
      codexBus,
      doubaoBus,
      ruyiBus,
      fallbackWorkdir:()=>{try{return mw.list().find(space=>space.root)?.root||'';}catch{return '';}},
      onChanged:info=>notifySessionsChanged(info?.reason||'chat',info||{}),
      doubaoBodyStaleMs:Number(hubEnv('AGENTHUB_DOUBAO_BODY_STALE_MS'))||undefined,
      doubaoOpenStaleMs:Number(hubEnv('AGENTHUB_DOUBAO_OPEN_STALE_MS'))||undefined,
      doubaoHotStaleMs:Number(hubEnv('AGENTHUB_DOUBAO_HOT_STALE_MS'))||undefined,
      onEnabledChanged:enabled=>{if(!enabled){codexWatcher?.stop();ruyiWatcher?.stop();}else{startCodexWatcher();startRuyiWatcher();}},
    });
    cloudSyncService = createCloudSyncService({ mw, agentChat, homeDir: home, onSessionsChanged: info => notifySessionsChanged(info?.reason || 'cloud-web-send', info || {}) });
    cloudSyncService.startTimer();
    try{agentChat.reconcileOrphanProgress?.();}catch(error){console.warn('[compere] 清理残留执行状态卡片失败：',error?.message||error);}
    wecomDelivery=createWecomDelivery({mw,agentChat,codexBus,onChanged:info=>notifySessionsChanged('wecom-delivered',info)});
    wecomChannel=createWecomChannel({mw,onReply:info=>{
      notifySessionsChanged('wecom-reply',{sessionId:info.sessionId});
      wecomDelivery.wake();
    }});
    wecomDelivery.start();
    wecomChannel.start().catch(error=>console.warn('[compere] 企微通道未连接：',error?.message||error));
    if(hubEnv('AGENTHUB_WECOM_LOCAL_TOKEN')){
      wecomServer=createWecomLocalServer({mw,channel:wecomChannel,token:hubEnv('AGENTHUB_WECOM_LOCAL_TOKEN'),
        port:Number(hubEnv('AGENTHUB_WECOM_LOCAL_PORT'))||43821});
      wecomServer.start().catch(error=>console.warn('[compere] 企微本机入口启动失败：',error?.message||error));
    }
    codexWatcher=createCodexSessionWatcher({
      isEnabled:()=>{try{return Boolean(mw.agentSessions().enabled);}catch{return false;}},
      syncPaths:async paths=>mw.syncAgentSessions({paths}),
      debounceMs:350,
      onSynced:info=>notifySessionsChanged('codex-fs',info),
      onError:error=>console.warn('[compere] Codex 目录监听异常：',error?.message||error),
    });
    startCodexWatcher();
    ruyiWatcher=createRuyiSessionWatcher({
      watchDirs:()=>{try{return ruyiSessionDirs(process.env);}catch{return [];}},
      isEnabled:()=>{try{return Boolean(mw.agentSessions().enabled);}catch{return false;}},
      sync:()=>agentChat.syncRuyiNow(),
      debounceMs:600,
      onSynced:info=>notifySessionsChanged('ruyi-fs',info),
      onError:error=>console.warn('[compere] 如意目录监听异常：',error?.message||error),
    });
    startRuyiWatcher();
    agentHandoff=createAgentHandoff({mw,agentChat,a2aClient,dataDir:home,onChanged:info=>notifySessionsChanged(info?.reason||'handoff',info||{})});
    const a2aPortRaw=hubEnv('AGENTHUB_A2A_PORT');
    const a2aPort=a2aPortRaw!==undefined&&Number.isFinite(Number(a2aPortRaw))?Number(a2aPortRaw):43820;
    a2aServer=createA2aServer({
      mw,port:a2aPort,token:hubEnv('AGENTHUB_A2A_TOKEN')||'',
      runTask:({text,metadata,signal})=>agentHandoff.executeInboundTask({text,metadata,signal}),
    });
    a2aServer.start().then(()=>notifySessionsChanged('a2a-status')).catch(error=>console.warn('[compere] A2A 服务启动失败：',error?.message||error));
    const envAutoMs=Number(hubEnv('AGENTHUB_AGENT_SYNC_INTERVAL_MS'));
    // 自动更新可调到 5 秒级：每轮都做 Codex 本地增量扫描，豆包 --list 与 WorkBuddy/如意本机历史等外部读取默认至少间隔 15 秒，避免高频拉起 CLI；
    // 当存在 Hub 直聊回合进行中时缩短到 4 秒，让豆包/如意外部状态与回复更快回填（如意另有文件监听秒级触发）。
    let lastExternalSyncAt=0;
    const EXTERNAL_SYNC_MIN_MS=15_000;
    const EXTERNAL_SYNC_ACTIVE_MS=4_000;
    agentSyncer=createAgentSessionSyncer({
      runSync:()=>{
        const now=Date.now();
        let activeTurns=0;
        try{activeTurns=agentChat.activeTurnCount?.()||0;}catch{}
        const minGap=activeTurns>0?EXTERNAL_SYNC_ACTIVE_MS:EXTERNAL_SYNC_MIN_MS;
        const includeExternal=!lastExternalSyncAt||now-lastExternalSyncAt>=minGap;
        if(includeExternal) lastExternalSyncAt=now;
        return agentChat.syncAll({includeDoubao:includeExternal,notifySummary:false}).then(r=>{notifySessionsChanged('autosync');return r;});
      },
      shouldRun:()=>{const st=mw.agentSessions();return st.enabled&&st.autoSyncMs>0;},
      getIntervalMs:()=>envAutoMs>0?envAutoMs:mw.agentSessions().autoSyncMs,
      onError:error=>{try{mw.addNotice({kind:'warn',source:'sync',title:'后台自动更新会话失败',body:error?.message||'同步失败'});}catch{}},
    });
    agentSyncer.start();
    // 启动后自动跑首轮增量同步（不再依赖用户手动点「立即同步」）
    initialSyncTimer = setTimeout(() => {
      try { const st = mw.agentSessions(); if (st.enabled && st.autoSyncMs > 0) agentSyncer.tickNow(); } catch {}
    }, 3000);
    initialSyncTimer.unref?.();
    // 双模存储：启动后后台分批把存量会话投影到 canonical 适配层（每批独立事务，不阻塞 UI/同步）
    if (hubEnv('AGENTHUB_CANONICAL_BACKFILL') !== '0') {
      let backfillBatches = 0;
      const runCanonicalBackfill = () => {
        if (backfillBatches >= 50) return;
        let result = null;
        try { result = mw.mwCanonicalBackfill({ limit: 100 }); }
        catch (error) { console.warn('[compere] canonical 回填失败：', error?.message || error); return; }
        if (result?.remaining > 0 && backfillBatches < 50) {
          backfillBatches += 1;
          setTimeout(runCanonicalBackfill, 1500).unref?.();
        }
      };
      const canonicalBackfillTimer = setTimeout(runCanonicalBackfill, 12000);
      canonicalBackfillTimer.unref?.();
    }
    // 热会话高频同步：空闲默认每 20 秒只查活跃会话与近期文件变化（AGENTHUB_HOT_SYNC_INTERVAL_MS 可调，0 关闭）；
    // 存在进行中直聊回合或运行中进度卡时缩短到 8 秒（AGENTHUB_HOT_SYNC_ACTIVE_MS），互动期间外部状态更快回填。
    const hotIntervalRaw = Number(hubEnv('AGENTHUB_HOT_SYNC_INTERVAL_MS'));
    const hotSyncMs = Number.isFinite(hotIntervalRaw) && hotIntervalRaw >= 0 ? (hotIntervalRaw || 0) : 20_000;
    const hotActiveRaw = Number(hubEnv('AGENTHUB_HOT_SYNC_ACTIVE_MS'));
    const hotActiveMs = Number.isFinite(hotActiveRaw) && hotActiveRaw > 0 ? hotActiveRaw : 8_000;
    if (hotSyncMs > 0) {
      const scheduleHot = delay => {
        hotSyncTimer = setTimeout(() => {
          let active = false;
          try {
            active = (agentChat.activeTurnCount?.() || 0) > 0
              || (mw.listRunningProgressMessages?.()?.length || 0) > 0;
            const st = mw.agentSessions();
            if (st.enabled && st.autoSyncMs > 0) agentChat.syncHot().catch(() => {});
          } catch {}
          scheduleHot(active ? hotActiveMs : hotSyncMs);
        }, delay);
        hotSyncTimer.unref?.();
      };
      scheduleHot(hotSyncMs);
    }
    const runRoot = join(home,'doubao-runs');
    const mobileStaticDir = join(app.getAppPath(),'desktop','generated','mobile-app');
    automationService?.stop();
    automationService = createAutomationService({ mw, agentChat });
    automationService.start();
    const actions = desktopActions = createDesktopActions({
      mw, store, bridge, agentChat, agentSyncer, agentHandoff, a2aServer, a2aClient, logoCache, imageCache,
      dialog, clipboard, getWin:()=>win, runRoot, autoOnboardSpaceQuietly, localAgentAutoEffective,
      discoverLocalAgents, notifySessionsChanged,
      extraActions: {}, wecomChannel, automationService, cloudSyncService, openExternal: url => shell.openExternal(url),
    });
    remoteController = createRemoteHostController({
      home,
      staticDir: mobileStaticDir,
      actions,
      env: process.env,
      lanBindHost: hubEnv('AGENTHUB_MOBILE_BIND_HOST') || '0.0.0.0',
    });
    Object.assign(actions, remoteController.desktopMethods);
    // 渲染层桥接方法表：preload 启动时用 sendSync 向主进程要一份实时清单，避免新增 RPC 忘记同步硬编码白名单而静默失效
    ipcMain.on('manual:__methods', event => {
      try { event.returnValue = Object.keys(actions).filter(name => !name.startsWith('_')); } catch { event.returnValue = []; }
    });
    for (const [name, call] of Object.entries(actions)) {
      if (name.startsWith('_')) continue;
      ipcMain.handle('manual:'+name,async (event,arg) => {
        if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
            event.senderFrame.url.split('#')[0] !== entry) return {error:'请求来源无效'};
        try { return {data:await call(arg)}; }
        catch (error) { if (!(error instanceof Fault)) console.error(error); const out = {error:error instanceof Fault ? error.message : '本机操作失败'}; if (error?.code) out.code = error.code; if (error?.status) out.status = error.status; return out; }
      });
    }
    if (hubEnv('AGENTHUB_SMOKE') === '1') {
      ipcMain.handle('smoke:open-window', async (event, opts = {}) => {
        if (!win || event.sender !== win.webContents) return { error: 'forbidden' };
        try {
          const parsed = new URL(opts.url || '');
          if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return { error: '仅允许本机回环地址' };
          const child = new BrowserWindow({ width: opts.width || 390, height: opts.height || 844, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
          child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          await child.loadURL(opts.url);
          return { data: { id: child.id, url: child.webContents.getURL() } };
        } catch (err) { return { error: String(err?.message || err) }; }
      });
    }
    remoteController.start().catch(error=>console.warn('[compere] 移动端接入服务启动失败：',error?.message||error));
    win = new BrowserWindow({width:1240,height:800,minWidth:680,minHeight:520,...(process.platform==='darwin'?{titleBarStyle:'hiddenInset',trafficLightPosition:{x:14,y:10}}:{}),
      title:'Compere',icon:join(here,'..','build','icon.png'),webPreferences:{preload:join(here,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    win.on('close',event=>{if(desktopActions?._hasActiveRun?.()) event.preventDefault();});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_contents,_permission,decision)=>decision(false));
    win.loadFile(join(here,'index.html'));
  }).catch(error=>{console.error(error); app.exit(1);});
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit', () => { try { agentSyncer?.stop(); if (initialSyncTimer) clearTimeout(initialSyncTimer); cloudSyncService?.stopTimer(); } catch {} });
app.on('before-quit',event=>{
    if(desktopActions?._hasActiveRun?.()) return event.preventDefault();
    if(bridge && !quitAfterStop && (bridge.status().running || bridge.status().active.length)){
      event.preventDefault(); quitAfterStop=true;
      bridge.stop().catch(()=>{}).finally(()=>app.quit());
    }
  });
  app.on('will-quit',()=>{automationService?.stop();remoteController?.stop().catch(()=>{});codexBus?.close();doubaoBus?.close();ruyiBus?.close();agentSyncer?.stop();if(hotSyncTimer)clearTimeout(hotSyncTimer);codexWatcher?.stop();ruyiWatcher?.stop();a2aServer?.stop().catch(()=>{});wecomServer?.stop().catch(()=>{});wecomDelivery?.stop().catch(()=>{});wecomChannel?.stop();mw?.close();store?.close();});
}
