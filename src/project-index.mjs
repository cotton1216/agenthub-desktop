import { opendirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { Fault } from './store.mjs';
import { projectRoot } from './project-root.mjs';

const excluded=new Set(['node_modules','vendor','dist','build','target','Library']);
const DIRECTORY_BUDGET=500, ENTRY_BUDGET=4000;
export function scanProjects(path) {
  const root=projectRoot(path),paths=[];
  if(root!==path)throw new Fault(409,'索引目录已被替换为链接，请重新选择目录');
  let directories=0,entries=0,truncated=false;
  function visit(dir,depth){
    if(++directories>DIRECTORY_BUDGET){truncated=true;return;}
    try {
      const marker=lstatSync(join(dir,'.git'));
      if(marker.isDirectory()||marker.isFile()){paths.push(dir);if(dir!==root)return;}
    }catch(e){if(e.code!=='ENOENT')return;}
    if(depth===0)return;
    let handle;
    try {handle=opendirSync(dir);}
    catch{return;}
    try{
      let item;
      while(!truncated && (item=handle.readSync())){
        if(++entries>ENTRY_BUDGET){truncated=true;break;}
        if(!item.name.startsWith('.')&&!excluded.has(item.name)&&item.isDirectory()&&!item.isSymbolicLink())
          visit(join(dir,item.name),depth-1);
      }
    }finally{handle.closeSync();}
  }
  visit(root,2);
  return {paths:paths.sort((a,b)=>a.localeCompare(b,'zh-CN')),truncated};
}
