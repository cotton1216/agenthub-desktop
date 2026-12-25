const {contextBridge, ipcRenderer} = require('electron');
const operations = ['list','get','create','chooseWorkspace','changeWorkspace','transition','copyCard','previewDoubao','dispatchDoubao','mwList','mwThreads','mwThreadOpen','mwThreadMembers','mwThreadRead','mwThreadSend','mwScan','mwIndex','mwInvite','mwRevokePair','mwPublish','mwDelegatePlan','mwRequirement','mwReviewPlan','mwManualPlan','mwChooseRoot','mwSetRoot','mwReadAgents','mwSaveAgents','mwCopyBrief','mwCopyTask','mwMessages','mwMessage','mwProgress','mwInbox','mwCopyMessage','mwGet','mwCreate','mwWorker','mwEditSession','mwManager','mwWbs','mwWp','mwImport','mwMove','mwDirectory'];
contextBridge.exposeInMainWorld('agentHub', Object.fromEntries(
  operations.map(name=>[name,arg=>ipcRenderer.invoke('manual:'+name,arg)])));
