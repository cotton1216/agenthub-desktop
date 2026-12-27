const {contextBridge, ipcRenderer} = require('electron');
const operations = ['list','get','create','chooseWorkspace','changeWorkspace','transition','copyCard','previewDoubao','dispatchDoubao','mwList','mwThreads','mwThreadOpen','mwThreadMembers','mwThreadRead','mwThreadSend','mwScan','mwIndex','mwAutoIndex','mwInvite','mwInviteDispatcher','mwInviteAgent','mwRevokePair','mwPublish','mwDelegatePlan','mwRequirement','mwReviewPlan','mwManualPlan','mwChooseRoot','mwSetRoot','mwReadAgents','mwSaveAgents','mwReadIndex','mwSaveIndex','mwCopyBrief','mwCopyTask','mwMessages','mwMessage','mwProgress','mwInbox','mwCopyMessage','mwAgentSessions','mwAgentSession','mwAgentSessionModels','mwAgentSessionSetModel','mwAgentSessionsToggle','mwAgentSessionAutoSync','mwAgentSessionsSync','mwAgentSessionsClear','mwAgentSessionOpen','mwAgentSessionSend','mwAgentSessionPin','mwAgentSessionMarkRead','mwAgentSessionUnread','mwNotices','mwNoticeSummary','mwNoticeRead','mwNoticeClear','mwGet','mwCreate','mwWorker','mwEditSession','mwDispatcher','mwManager','mwWbs','mwWp','mwImport','mwMove','mwDirectory','mwBindCli','mwBindAllCli','mwCliBindings','mwCliSessions','mwUnbindCli','mwBridgeStart','mwBridgeStop','mwBridgeStatus','mwBridgeRetry','mwLocalAgentScan','mwLocalAgentAuto','mwLocalAgentOnboard','mwChooseCliDir','mwAgentSessionInterrupt','mwAgentHandoffTargets','mwAgentHandoffStart','mwAgentHandoffs','mwAgentHandoffCancel','mwAgentHandoffRetry','mwAgentLogo','mwAgentSessionImage','mwA2aAgents','mwA2aStatus','mwMobileAccessStatus','mwMobileAccessConfig','mwMobileAccessPairCode','mwMobileAccessRevoke','mwWecomStatus','mwWecomSend','mwWecomInbox','mwWecomMessage'];
contextBridge.exposeInMainWorld('agentHub', {
  ...Object.fromEntries(operations.map(name=>[name,arg=>ipcRenderer.invoke('manual:'+name,arg)])),
  ...(process.env.AGENTHUB_SMOKE === '1' ? { smokeOpenWindow: opts => ipcRenderer.invoke('smoke:open-window', opts) } : {}),
  onAgentSessionsChanged:cb=>{
    const listener=(_event,data)=>{try{cb(data);}catch{}};
    ipcRenderer.on('mw-agent-sessions-changed',listener);
    return ()=>ipcRenderer.removeListener('mw-agent-sessions-changed',listener);
  },
});
