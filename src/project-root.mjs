import { constants, chmodSync, closeSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync, opendirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Fault } from './store.mjs';

const LIMIT=256*1024;
const filename='AGENTS.md';
const INDEX_LIMIT=200, INDEX_ENTRIES=500, INDEX_DEPTH=3;
const INDEX_RE=/\.(md|markdown)$/i;
const INDEX_EXCLUDED=new Set(['node_modules','vendor','dist','build','target','Library']);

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
function fileError(e, label=filename) {
  if(e instanceof Fault)throw e;
  if(e.code==='ELOOP')throw new Fault(409,`${label} 是符号链接，Hub 不读取或覆盖链接目标`);
  if(e.code==='EACCES' || e.code==='EPERM' || e.code==='EROFS')throw new Fault(403,`没有读取或写入 ${label} 的权限`);
  if(e.code==='EEXIST')throw new Fault(409,`其他程序已创建 ${label}，请重新打开核对`);
  if(e.code==='ENOENT')throw new Fault(404,`${label} 或所在目录不存在`);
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

function indexTarget(root, relative) {
  const dir = verifiedRoot(root);
  if (typeof relative !== 'string' || !relative || relative.length > 300 || relative.includes('\\') || relative.includes('\0')) {
    throw new Fault(400, '请选择有效的索引文件');
  }
  const parts = relative.split('/');
  const allowed = relative === 'index.md'
    || (parts[0] === 'index' && parts.length >= 2 && parts.every(part => part && part !== '.' && part !== '..') && INDEX_RE.test(parts.at(-1)));
  if (!allowed) throw new Fault(400, '只允许访问 index.md 或 index/ 下的 Markdown 文件');
  let current = dir;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    let info;
    try { info = lstatSync(current); }
    catch (e) { fileError(e, relative); }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Fault(409, `${relative} 的上级目录是链接或不是目录，Hub 不读取或写入`);
    }
  }
  return { root: dir, relative, path: join(dir, ...parts) };
}

export function listIndexFiles(root) {
  let dir;
  try { dir = verifiedRoot(root); } catch { return { directory: false, files: [] }; }
  const files = [];
  const seen = new Set();
  const add = (relative, absolute) => {
    if (seen.has(relative) || files.length >= INDEX_LIMIT) return;
    let entry;
    try { entry = exists(absolute); } catch { return; }
    if (!entry || !entry.isFile() || entry.isSymbolicLink()) return;
    const state = entry.size > LIMIT ? 'invalid' : (entry.size === 0 ? 'empty' : 'ok');
    seen.add(relative);
    files.push({ path: absolute, relative, state });
  };
  add('index.md', join(dir, 'index.md'));
  const indexDir = join(dir, 'index');
  let info = null;
  try { info = lstatSync(indexDir); } catch {}
  const directory = !!info && info.isDirectory() && !info.isSymbolicLink();
  if (directory) {
    let entries = 0, stop = false;
    const walk = (absolute, relative, depth) => {
      if (stop || files.length >= INDEX_LIMIT) { stop = true; return; }
      let handle;
      try { handle = opendirSync(absolute); } catch { return; }
      try {
        let item;
        while (!stop && (item = handle.readSync())) {
          if (++entries > INDEX_ENTRIES) { stop = true; break; }
          if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
          const next = relative ? relative + '/' + item.name : item.name;
          if (item.isDirectory()) {
            if (depth < INDEX_DEPTH && !INDEX_EXCLUDED.has(item.name)) walk(join(absolute, item.name), next, depth + 1);
          } else if (item.isFile() && INDEX_RE.test(item.name)) {
            if (files.length >= INDEX_LIMIT) { stop = true; break; }
            add('index/' + next, join(absolute, item.name));
          }
        }
      } finally { handle.closeSync(); }
    };
    walk(indexDir, '', 1);
  }
  files.sort((a, b) => {
    if (a.relative === 'index.md') return -1;
    if (b.relative === 'index.md') return 1;
    return a.relative.localeCompare(b.relative, 'zh-CN');
  });
  return { directory, files };
}

export function readIndex(root, relative) {
  const target = indexTarget(root, relative);
  let fd;
  try {
    const entry = exists(target.path);
    if (!entry) return { path: target.path, relative: target.relative, text: '', revision: null };
    if (!entry.isFile()) throw new Fault(409, `${target.relative} 必须是普通文件，不能是链接或目录`);
    fd = openSync(target.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > LIMIT) throw new Fault(409, `仅支持读取不超过 256 KiB 的普通 ${target.relative}`);
    const buffer = Buffer.allocUnsafe(LIMIT + 1);
    let size = 0, n;
    while (size < buffer.length && (n = readSync(fd, buffer, size, buffer.length - size, null)) > 0) size += n;
    if (size > LIMIT) throw new Fault(409, `${target.relative} 超过 256 KiB`);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size)); }
    catch { throw new Fault(409, `${target.relative} 不是有效的 UTF-8 文本`); }
    return { path: target.path, relative: target.relative, text, revision: createHash('sha256').update(buffer.subarray(0, size)).digest('hex'), mode: info.mode & 0o777 };
  } catch (e) {
    fileError(e, target.relative);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function saveIndex(root, relative, { text, revision } = {}) {
  const target = indexTarget(root, relative);
  const label = target.relative;
  if (typeof text !== 'string' || Buffer.byteLength(text) > LIMIT) throw new Fault(400, `${label} 必须是 UTF-8 文本且不超过 256 KiB`);
  const old = readIndex(root, relative);
  if (old.revision !== revision) throw new Fault(409, `${label} 已被外部修改，请复制未保存内容后重新打开核对`);
  if (old.revision !== null && old.text === text) return old;
  let temp;
  try {
    temp = mkdtempSync(join(target.root, '.agenthub-index-'));
    const draft = join(temp, 'draft.md');
    writeFileSync(draft, text, { encoding: 'utf8', mode: old.mode ?? 0o600, flag: 'wx' });
    if (old.mode !== undefined) chmodSync(draft, old.mode);
    if (readIndex(root, relative).revision !== revision) throw new Fault(409, `${label} 已被外部修改，请重新核对`);
    if (revision === null) linkSync(draft, target.path);
    else renameSync(draft, target.path);
    return readIndex(root, relative);
  } catch (e) {
    fileError(e, label);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
