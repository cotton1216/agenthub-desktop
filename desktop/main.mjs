import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import { mkdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openManual } from '../src/manual.mjs';
import { Fault } from '../src/store.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const entry = pathToFileURL(join(here,'index.html')).href;
const home = resolve(process.env.AGENTHUB_HOME || join(app.getPath('appData'),'AgentHubDev'));
app.setPath('userData', join(home,'desktop-profile'));
let win;
let store;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.whenReady().then(() => {
    process.umask(0o077);
    mkdirSync(home,{recursive:true,mode:0o700});
    store = openManual(join(home,'agenthub.sqlite'));
    const actions = {
      list:()=>store.list(), get:id=>store.get(id), create:data=>store.create(data),
      transition:data=>store.transition(data),
      copyCard:id=>{clipboard.writeText(store.card(id)); return true;}
    };
    for (const [name, call] of Object.entries(actions)) ipcMain.handle('manual:'+name,(event,arg) => {
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame.url !== entry) return {error:'请求来源无效'};
      try { return {data:call(arg)}; }
      catch (error) { if (!(error instanceof Fault)) console.error(error); return {error:error instanceof Fault ? error.message : '本机操作失败'}; }
    });
    win = new BrowserWindow({width:1160,height:760,minWidth:680,minHeight:520,
      title:'AgentHub Desktop',webPreferences:{preload:join(here,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_contents,_permission,decision)=>decision(false));
    win.loadFile(join(here,'index.html'));
  }).catch(error=>{console.error(error); app.exit(1);});
  app.on('window-all-closed',()=>app.quit());
  app.on('will-quit',()=>store?.close());
}
