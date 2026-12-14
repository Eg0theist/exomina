import path from 'node:path';
import {createHash} from 'node:crypto';
import {readdir,lstat,readFile} from 'node:fs/promises';
import {skipDirectory,textFile} from './rnd-workspace.mjs';

// R&D bookkeeping in the candidate is evidence, not a product change to adopt.
const BOOKKEEPING=/^(?:\.rnd-evidence|\.rnd-research|\.rnd-upstream)(?:\/|$)|^RND-[A-Z-]+\.md$/i;
// Self-changes: files that control R&D itself or a safety check Exomina enforces. Adopting them
// changes R&D's own limits or behaviour, so the owner reviews them explicitly.
const CONTROL=/^(?:desktop\/(?:rnd[\w-]*|research-search|research-guide)\.mjs|src\/(?:RndMode\.jsx|rnd-form\.js)|scripts\/qa-rnd[\w-]*\.mjs|test\/rnd[\w-]*\.test\.mjs)$/i;
const SAFETY=/^(?:desktop\/(?:permissions|codex-permissions|app-control|app-control-contract|privacy|discoveries|request-guard|disk-guard|update-restart-guard|usage|usage-poller|provider-usage|provider-muse|provider-grok|provider-antigravity|api-agent|api-connections|scoped-tool-discovery)\.mjs|test\/(?:permissions|codex-permissions|app-control|privacy|request-guard|discoveries)[\w-]*\.test\.mjs)$/i;
// main.mjs also hosts R&D's gates; flag it when a changed line touches them or changes
// what it loads (a new module could otherwise carry the real change unflagged).
// Dependencies and scripts can change what runs anywhere, including during checks.
const DEPENDENCIES=/^package\.json$/i;
const MIXED=/^desktop\/main\.mjs$/i;
const GATE=/\brnd|R&D|RND_|research_search|assertRnd|permission|approv|allowlist|privacy|private|reserve|discoveryUrl|^\s*import[\s{*]|\bimport\(|\brequire\(/i;
const readText=async file=>{try{return file?await readFile(file,'utf8'):'';}catch{return '';}};
/** Lines present in one version but not the other (multiset difference, both directions). */
function changedLines(a,b){
  const count=new Map();for(const line of a.split(/\r?\n/))count.set(line,(count.get(line)||0)+1);
  const out=[];for(const line of b.split(/\r?\n/)){const n=count.get(line)||0;if(n)count.set(line,n-1);else out.push(line);}
  for(const [line,n] of count)if(n)out.push(line);
  return out;
}
export async function rndSelfChange(rel,candidateFile,sourceFile){
  if(CONTROL.test(rel))return 'R&D control';
  if(SAFETY.test(rel))return 'safety check';
  if(DEPENDENCIES.test(rel))return 'dependencies or scripts';
  if(MIXED.test(rel)&&changedLines(await readText(sourceFile),await readText(candidateFile)).some(line=>GATE.test(line)))return 'R&D gate in main';
  return null;
}
const hash=data=>createHash('sha256').update(data).digest('hex');
const sha=async file=>{try{const info=await lstat(file);return info.isFile()&&!info.isSymbolicLink()?hash(await readFile(file)):null;}catch{return null;}};

/** Lists files under a folder with the same rules the candidate snapshot used. */
async function listFiles(root,{signal}={}){
  const out=new Map();let scanned=0;
  async function walk(folder,relative){
    signal?.throwIfAborted();
    let entries;try{entries=await readdir(folder,{withFileTypes:true});}catch{return;}
    for(const entry of entries){
      if(entry.isSymbolicLink())continue;
      const rel=relative?relative+'/'+entry.name:entry.name;
      if(BOOKKEEPING.test(rel))continue;
      if(entry.isDirectory()){if(!skipDirectory(entry.name))await walk(path.join(folder,entry.name),rel);continue;}
      if(!entry.isFile()||!textFile(entry.name))continue;
      if(++scanned>60000)throw Error('Too many files to compare.');
      out.set(rel,path.join(folder,entry.name));
    }
  }
  await walk(root,'');return out;
}

/**
 * Host-observed adoption list. With the snapshot's per-file hashes (baseline) the list
 * is exact: candidate edits, additions and deletions, and whether the source changed the
 * same file since the snapshot (adopting the candidate copy would discard that change).
 * Older candidates without hashes fall back to modification times after the snapshot.
 */
export async function rndCandidateChanges({workspace,sourceFolder,since,baseline=null,limit=300,signal}){
  if(typeof workspace!=='string'||!path.isAbsolute(workspace)||typeof sourceFolder!=='string'||!path.isAbsolute(sourceFolder))throw Error('Choose absolute candidate and source folders.');
  const snapshotAt=Date.parse(since);if(!Number.isFinite(snapshotAt))throw Error('The candidate snapshot time is unknown.');
  const hashes=baseline&&typeof baseline==='object'?baseline:null;
  const candidate=await listFiles(workspace,{signal}),files=[];let truncated=false;
  const add=item=>{if(files.length>=limit){truncated=true;return false;}files.push(item);return true;};
  for(const [rel,file] of [...candidate].sort(([a],[b])=>a.localeCompare(b))){
    signal?.throwIfAborted();
    const info=await lstat(file);
    if(!hashes&&info.mtimeMs<=snapshotAt)continue;
    const current=hash(await readFile(file)),original=hashes?hashes[rel]??null:undefined;
    if(hashes&&original===current)continue;
    const source=await sha(path.join(sourceFolder,...rel.split('/')));
    if(source===current)continue; // Already identical to the source: nothing to adopt.
    const sourceChangedSince=hashes?source!==original:!!source&&(await lstat(path.join(sourceFolder,...rel.split('/')))).mtimeMs>snapshotAt;
    const selfChange=await rndSelfChange(rel,file,source?path.join(sourceFolder,...rel.split('/')):null);
    if(!add({path:rel,status:(hashes?original:source)?'modified':'added',bytes:info.size,editedAt:new Date(info.mtimeMs).toISOString(),...(sourceChangedSince?{sourceChangedSince:true}:{}),...(selfChange?{selfChange}:{})}))break;
  }
  // Deletions: snapshot files the candidate no longer has.
  if(!truncated){
    const removed=hashes?Object.keys(hashes).filter(rel=>!candidate.has(rel)):[...(await listFiles(sourceFolder,{signal}))].filter(([rel])=>!candidate.has(rel)).map(([rel])=>rel);
    for(const rel of removed.sort()){
      const source=await sha(path.join(sourceFolder,...rel.split('/')));
      if(!source)continue; // Already gone from the source too.
      if(!hashes){
        // Without hashes, skip files the snapshot never copied (added later, binary or oversized).
        const file=path.join(sourceFolder,...rel.split('/')),info=await lstat(file);if(info.mtimeMs>snapshotAt||info.size>8*1024*1024)continue;
        const bytes=await readFile(file);if(bytes.includes(0)||!Buffer.from(bytes.toString('utf8'),'utf8').equals(bytes))continue;
      }
      const selfChange=await rndSelfChange(rel,null,path.join(sourceFolder,...rel.split('/')));
      if(!add({path:rel,status:'deleted',...(hashes&&source!==hashes[rel]?{sourceChangedSince:true}:{}),...(selfChange?{selfChange}:{})}))break;
    }
  }
  // Self-changes first, so they are reviewed before anything else.
  files.sort((a,b)=>(!!b.selfChange-!!a.selfChange)||a.path.localeCompare(b.path));
  return {checkedAt:new Date().toISOString(),since:new Date(snapshotAt).toISOString(),exact:!!hashes,files,conflicts:files.filter(item=>item.sourceChangedSince).length,selfChanges:files.filter(item=>item.selfChange).length,truncated};
}
