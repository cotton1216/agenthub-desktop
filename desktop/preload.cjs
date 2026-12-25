const {contextBridge, ipcRenderer} = require('electron');
const operations = ['list','get','create','chooseWorkspace','changeWorkspace','transition','copyCard','previewDoubao','dispatchDoubao'];
contextBridge.exposeInMainWorld('agentHub', Object.fromEntries(
  operations.map(name=>[name,arg=>ipcRenderer.invoke('manual:'+name,arg)])));
