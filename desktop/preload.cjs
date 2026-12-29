const {contextBridge, ipcRenderer} = require('electron');
const operations = ['list','get','create','chooseWorkspace','changeWorkspace','transition','copyCard','previewDoubao','dispatchDoubao','mwList','mwThreads','mwThreadOpen','mwThreadMembers','mwThreadRead','mwThreadSend','mwScan','mwIndex','mwAutoIndex','mwInvite','mwInviteDispatcher','mwInviteAgent','mwRevokePair','mwPublish','mwDelegatePlan','mwRequirement','mwReviewPlan','mwManualPlan','mwChooseRoot','mwSetRoot','mwReadAgents','mwSaveAgents','mwReadIndex','mwSaveIndex','mwCopyBrief','mwCopyTask','mwMessages','mwMessage','mwProgress','mwInbox','mwCopyMessage','mwAgentSessions','mwAgentSession','mwAgentSessionModels','mwAgentSessionSetModel','mwAgentSessionsIndex','mwAgentSessionsToggle','mwAgentSessionAutoSync','mwAgentSessionsSync','mwAgentSessionsClear','mwAgentSessionOpen','mwAgentSessionSend',
  'cloudSyncGetConfig', 'cloudSyncSaveConfig', 'cloudSyncLoginPassword', 'cloudSyncChangePassword', 'cloudSyncNow', 'cloudSyncSearchSessions', 'cloudSyncGetMessages', 'cloudSyncPreviewResume', 'cloudSyncExecuteResume', 'cloudSyncChooseWorkdir','cloudSyncOpenWebConsole','cloudSyncRawPush','cloudSyncRawList','cloudSyncRawDownload','cloudSyncRawPull','mwAgentSessionCreate','mwAgentBrowseWorkdir','mwAgentCreateWorkdir','mwAgentSessionContinue','mwAgentSendQueue','mwAgentSendQueueCancel','mwAgentSessionPin','mwAgentSessionRename','mwAgentSessionFollowSourceTitle','mwAgentSessionMarkRead','mwAgentSessionUnread','mwNotices','mwNoticeSummary','mwNoticeRead','mwNoticeClear','mwGet','mwCreate','mwWorker','mwEditSession','mwDispatcher','mwManager','mwWbs','mwWp','mwImport','mwMove','mwDirectory','mwBindCli','mwBindAllCli','mwCliBindings','mwCliSessions','mwUnbindCli','mwBridgeStart','mwBridgeStop','mwBridgeStatus','mwBridgeRetry','mwLocalAgentScan','mwLocalAgentAuto','mwLocalAgentOnboard','mwChooseCliDir','mwAgentSessionInterrupt','mwAgentSessionSkipLockWait','mwAgentHandoffTargets','mwAgentHandoffStart','mwAgentHandoffs','mwAgentHandoffWorktree','mwAgentHandoffWorktreeCleanup','mwAgentHandoffCancel','mwAgentHandoffRetry','mwAgentLogo','mwAgentSessionImage','mwA2aAgents','mwA2aStatus','mwMobileAccessStatus','mwMobileAccessConfig','mwMobileAccessPairCode','mwMobileAccessRevoke','mwMobileAccessTakeOver','mwWecomStatus','mwWecomSend','mwWecomInbox','mwWecomMessage','mwWorktreeBoard','mwWorktreeBoardProgress','mwCanonicalBackfill','mwCanonicalSession'];

// 运行时优先向主进程索取实时动作表：新增 RPC 无需再手工同步这份兜底白名单。
// 取不到（旧主进程 / 非 Electron 环境）时回落到上面的静态清单。
let bridgeMethods = operations;
try {
  const liveMethods = ipcRenderer.sendSync('manual:__methods');
  if (Array.isArray(liveMethods) && liveMethods.length) bridgeMethods = liveMethods;
} catch {}
const missingInPreload = operations.filter(name => !bridgeMethods.includes(name));
if (missingInPreload.length) console.warn('[preload] 兜底清单中存在主进程未注册的方法：', missingInPreload.join(', '));

contextBridge.exposeInMainWorld('agentHub', {
  ...Object.fromEntries(bridgeMethods.map(name=>[name,arg=>ipcRenderer.invoke('manual:'+name,arg)])),
  ...((process.env.COMPERE_SMOKE ?? process.env.AGENTHUB_SMOKE) === '1' ? { smokeOpenWindow: opts => ipcRenderer.invoke('smoke:open-window', opts) } : {}),
  onAgentSessionsChanged:cb=>{
    const listener=(_event,data)=>{try{cb(data);}catch{}};
    ipcRenderer.on('mw-agent-sessions-changed',listener);
    return ()=>ipcRenderer.removeListener('mw-agent-sessions-changed',listener);
  },
});
