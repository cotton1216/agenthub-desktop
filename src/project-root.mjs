import { constants, chmodSync, closeSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Fault } from './store.mjs';

const LIMIT=256*1024;
const filename='AGENTS.md';

function exists(file){
  try {return lstatSync(file);} catch(e){if(e.code!=='ENOENT')throw e;return null;}
}
export function projectRoot(path) {
  if(typeof path!=='string' || !path || path!==resolve(path)) throw new Fault(400,'请选择有效的本机根目录');
  try {
    const root=realpathSync(path);
    if(root!==resolve('/') && lstatSync(root).isDirectory())return root;
  } catch {}
  throw new Fault(400,'根目录不存在、不可访问，或是文件系统根目录');
}
function verifiedRoot(root) {
  if(!root)throw new Fault(409,'请先绑定项目集根目录');
  if(projectRoot(root)!==root)throw new Fault(409,'根目录已被替换为链接，请恢复原目录后重试');
  return root;
}
function fileError(e) {
  if(e instanceof Fault)throw e;
  if(e.code==='ELOOP')throw new Fault(409,'AGENTS.md 是符号链接，Hub 不读取或覆盖链接目标');
  if(e.code==='EACCES' || e.code==='EPERM' || e.code==='EROFS')throw new Fault(403,'没有读取或写入 AGENTS.md 的权限');
  if(e.code==='EEXIST')throw new Fault(409,'其他程序已创建 AGENTS.md，请重新打开核对');
  throw e;
}
export function agentsState(root) {
  try {
    const dir = verifiedRoot(root);
    const path = join(dir, filename);
    const entry = exists(path);
    if (!entry) return 'missing';
    if (!entry.isFile() || entry.size > LIMIT) return 'invalid';
    return entry.size === 0 ? 'empty' : 'ok';
  } catch {
    return 'invalid';
  }
}

export function readAgents(root) {
  const path=join(verifiedRoot(root),filename);
  let fd;
  try{
    const entry=exists(path);
    if(!entry)return {path,text:'',revision:null};
    if(!entry.isFile()) throw new Fault(409,'AGENTS.md 必须是普通文件，不能是链接或目录');
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const info=fstatSync(fd);
    if(!info.isFile() || info.size>LIMIT)throw new Fault(409,'仅支持读取不超过 256 KiB 的普通 AGENTS.md');
    // 通过固定容量读取，防止外部并发追加导致读入任意体积。
    const buffer=Buffer.allocUnsafe(LIMIT+1);
    let size=0,n;
    while(size<buffer.length && (n=readSync(fd,buffer,size,buffer.length-size,null))>0)size+=n;
    if(size>LIMIT)throw new Fault(409,'AGENTS.md 超过 256 KiB');
    const bytes=buffer.subarray(0,size);
    let text;
    try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
    catch{throw new Fault(409,'AGENTS.md 不是有效的 UTF-8 文本');}
    return {path,text,revision:createHash('sha256').update(bytes).digest('hex'),mode:info.mode&0o777};
  }catch(e){fileError(e);}finally{if(fd!==undefined)closeSync(fd);}
}

export function saveAgents(root,{text,revision}={}) {
  if(typeof text!=='string' || Buffer.byteLength(text)>LIMIT) throw new Fault(400,'AGENTS.md 必须是 UTF-8 文本且不超过 256 KiB');
  const old=readAgents(root);
  if(old.revision!==revision)throw new Fault(409,'AGENTS.md 已被外部修改，请复制未保存内容后重新打开核对');
  if(old.revision!==null && old.text===text)return old;
  let temp;
  try{
    temp=mkdtempSync(join(root,'.agenthub-agents-'));
    const draft=join(temp,filename);
    writeFileSync(draft,text,{encoding:'utf8',mode:old.mode??0o600,flag:'wx'});
    if(old.mode!==undefined)chmodSync(draft,old.mode);
    if(readAgents(root).revision!==revision)throw new Fault(409,'AGENTS.md 已被外部修改，请重新核对');
    if(revision===null)linkSync(draft,old.path);
    else renameSync(draft,old.path);
    return readAgents(root);
  }catch(e){fileError(e);}finally{if(temp)rmSync(temp,{recursive:true,force:true});}
}
