import path from 'node:path';
import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
export function relativePath(value){
 if(typeof value!=='string'||!value||/[\x00-\x1f:]/.test(value))throw Error('Invalid relative path.');
 const p=value.replaceAll('\\','/');
 if(p.startsWith('/')||p.split('/').includes('..'))throw Error('Absolute paths and .. are forbidden.');
 const normalized=p.split('/').filter(v=>v&&v!=='.').join('/');
 if(!normalized)throw Error('Empty path.');return normalized;
}
export function normalizeScope(scope){if(!Array.isArray(scope))throw Error('writeScope must be an array.');return [...new Set(scope.map(relativePath))].sort();}
export function normalizeChanges(changes){if(!Array.isArray(changes))throw Error('changedPaths must be an array.');return changes.map(c=>{if(c.sha256!==undefined&&!/^[a-f0-9]{64}$/i.test(c.sha256))throw Error('Invalid SHA-256.');return {path:relativePath(c.path),...(c.sha256?{sha256:c.sha256}:{})};});}
export function scopeContains(scope,file){
 return scope.some(prefix=>{
  if(!/[?*]/.test(prefix))return file===prefix||file.startsWith(prefix+'/');
  let pattern='';for(let i=0;i<prefix.length;i++){const c=prefix[i];if(c==='*'){if(prefix[i+1]==='*'){i++;if(prefix[i+1]==='/'){i++;pattern+='(?:.*/)?';}else pattern+='.*';}else pattern+='[^/]*';}else if(c==='?')pattern+='[^/]';else pattern+=c.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&');}
  return new RegExp('^'+pattern+'$').test(file);
 });
}
export function collisions(tasks){
 const records=[];
 for(const t of tasks){const changes=normalizeChanges(t.changedPaths||[]);const scope=t.writeScope===undefined?undefined:normalizeScope(t.writeScope);
  const outside=scope&&changes.filter(c=>!scopeContains(scope,c.path)).map(c=>c.path);if(outside?.length)records.push({kind:'out_of_scope',paths:[...new Set(outside)].sort(),tasks:[t.id]});
 }
 for(let i=0;i<tasks.length;i++)for(let j=i+1;j<tasks.length;j++){
  const a=tasks[i],b=tasks[j],paths=new Set();
  for(const [x,y] of [[a,b],[b,a]])for(const c of normalizeChanges(x.changedPaths||[]))if((y.changedPaths||[]).some(d=>relativePath(d.path)===c.path)||y.writeScope&&scopeContains(normalizeScope(y.writeScope),c.path))paths.add(c.path);
  if(paths.size)records.push({kind:'overlap',paths:[...paths].sort(),tasks:[a.id,b.id].sort()});
 }return records;
}
export const uncertainEffects=(runs,taskId)=>runs.filter(r=>r.taskId===taskId&&['sending','unknown'].includes(r.delivery?.status)).map(r=>({id:r.id,status:r.delivery.status}));
export function recoveryManifest({taskId,workspace,changedPaths=[],report='',unresolvedEffects=[]}){
 if(!taskId||!workspace)throw Error('Recovery requires task and workspace.');
 return {taskId,workspace,dirtyPaths:normalizeChanges(changedPaths),lastReport:String(report).slice(-12000),timestamp:new Date().toISOString(),unresolvedEffects:structuredClone(unresolvedEffects),resolved:false};
}
export async function atomicManifest(file,value){await mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';try{await writeFile(temp,JSON.stringify(value)+'\n',{flag:'wx'});await rename(temp,file);}finally{await rm(temp,{force:true});}return value;}
export async function readManifest(file){try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
export async function resolveManifest(file){const m=await readManifest(file);if(!m)throw Error('Recovery manifest not found.');return atomicManifest(file,{...m,resolved:true,resolvedAt:new Date().toISOString()});}
export async function assertRecoveryResolved(file){if((await readManifest(file))?.resolved===false)throw Error('Unresolved recovery manifest: preserve this workspace.');}
