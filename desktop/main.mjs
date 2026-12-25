import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron';
import { mkdirSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openManual } from '../src/manual.mjs';
import { doubaoPrompt, findDoubao, runDoubao } from '../src/doubao.mjs';
import { Fault } from '../src/store.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const entry = pathToFileURL(join(here,'index.html')).href;
const home = resolve(process.env.AGENTHUB_HOME || join(app.getPath('appData'),'AgentHubDev'));
app.setPath('userData', join(home,'desktop-profile'));
let win;
let store;
let activeRun;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.whenReady().then(() => {
    process.umask(0o077);
    mkdirSync(home,{recursive:true,mode:0o700});
    store = openManual(join(home,'agenthub.sqlite'));
    store.recover();
    const runRoot = join(home,'doubao-runs');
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
    const actions = {
      list:()=>store.list(), get:id=>store.get(id),
      create:async data=>store.create({...data,workspace:await workspacePath(data?.workspace)}),
      chooseWorkspace:async ()=>{
        const result=await dialog.showOpenDialog(win,{title:'选择本机项目空间',properties:['openDirectory']});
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
    for (const [name, call] of Object.entries(actions)) ipcMain.handle('manual:'+name,async (event,arg) => {
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame.url !== entry) return {error:'请求来源无效'};
      try { return {data:await call(arg)}; }
      catch (error) { if (!(error instanceof Fault)) console.error(error); return {error:error instanceof Fault ? error.message : '本机操作失败'}; }
    });
    win = new BrowserWindow({width:1160,height:760,minWidth:680,minHeight:520,
      title:'AgentHub Desktop',webPreferences:{preload:join(here,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    win.on('close',event=>{if(activeRun) event.preventDefault();});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_contents,_permission,decision)=>decision(false));
    win.loadFile(join(here,'index.html'));
  }).catch(error=>{console.error(error); app.exit(1);});
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',event=>{if(activeRun) event.preventDefault();});
  app.on('will-quit',()=>store?.close());
}
