import path from 'node:path';
import {createHash} from 'node:crypto';
import {mkdir,readdir,lstat,realpath,readFile,writeFile,open,rename,rm,symlink} from 'node:fs/promises';
import {assertDiskSpace} from './disk-guard.mjs';

// A separate candidate preserves the source. It is not a process sandbox.
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const inside=(root,file)=>{const rel=path.relative(root,file);return !rel||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
const SKIP=new Set(['.git','node_modules','dist','build','release','vendor','private','accounts','account','credentials','secrets','backups','repair-backups','cache','coverage','__pycache__','.venv','venv','target','bin','obj']);
const EXT=new Set(['.js','.mjs','.cjs','.jsx','.ts','.tsx','.json','.md','.txt','.css','.scss','.sass','.less','.html','.htm','.svg','.xml','.yml','.yaml','.toml','.ini','.py','.rs','.go','.java','.kt','.c','.h','.cpp','.hpp','.cs','.fs','.vb','.swift','.sh','.ps1','.psm1','.sql','.graphql','.vue','.svelte','.lock']);
const SPECIAL=new Set(['license','copying','makefile','dockerfile','.gitignore','.editorconfig']);
const prohibited=name=>/^(?:\.env(?:\.|$)|\.npmrc$|\.pypirc$|id_(?:rsa|ed25519)(?:\.|$)|(?:credentials?|secrets?|tokens?|passwords?|auth|sessions?)(?:[._-].*)?\.(?:json|ya?ml|toml|ini|txt|csv|db|sqlite|pem|key)$)/i.test(name);
export const skipDirectory=name=>SKIP.has(name.toLowerCase())||(name.startsWith('.')&&name!=='.github')||/^(?:qa-|synthetic-|provider-lifetime-test-)/i.test(name);
export const rndBaselineFile=(managed,id)=>path.join(managed,id+'.baseline.json');
export const textFile=name=>!prohibited(name)&&(!name.startsWith('.')||SPECIAL.has(name.toLowerCase()))&&(EXT.has(path.extname(name).toLowerCase())||SPECIAL.has(name.toLowerCase()));
const checkSignal=signal=>{if(signal?.aborted)throw Object.assign(Error('R&D workspace preparation was stopped.'),{code:'ABORT_ERR'});};
const hash=data=>createHash('sha256').update(data).digest('hex');

async function plainDirectory(folder,{create=false}={}){
  const absolute=path.resolve(folder),parsed=path.parse(absolute);
  let current=parsed.root;
  for(const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)){
    current=path.join(current,part);
    let entry;try{entry=await lstat(current);}catch(error){if(error.code!=='ENOENT'||!create)throw error;await mkdir(current);entry=await lstat(current);}
    if(entry.isSymbolicLink()||!entry.isDirectory())throw Error('R&D folders must be real directories, not links.');
  }
  if(!same(await realpath(absolute),absolute))throw Error('An R&D folder resolves through a link.');
  return absolute;
}

async function plainFile(file,maxBytes){
  const entry=await lstat(file);
  if(entry.isSymbolicLink()||!entry.isFile()||entry.nlink!==1)throw Error('R&D source and manifest files must be regular files without links.');
  if(!same(await realpath(file),file))throw Error('An R&D source file resolves through a link.');
  if(entry.size>maxBytes)throw Error('R&D snapshot file exceeds the size limit: '+path.basename(file));
  const handle=await open(file,'r');
  try{
    const opened=await handle.stat();
    if(opened.dev!==entry.dev||opened.ino!==entry.ino||opened.size!==entry.size)throw Error('An R&D source file changed while opening it.');
    const bytes=await handle.readFile();
    const after=await lstat(file);
    if(after.isSymbolicLink()||after.dev!==entry.dev||after.ino!==entry.ino||after.size!==entry.size||after.mtimeMs!==entry.mtimeMs||bytes.length!==entry.size||!same(await realpath(file),file))throw Error('An R&D source file changed during the snapshot.');
    return bytes;
  }finally{await handle.close();}
}

/** Snapshot approved source text once, then retain candidate edits between cycles. */
export async function prepareRndWorkspace({root,program,exclude=async()=>{},signal,limits={},checkSpace=assertDiskSpace}){
  checkSignal(signal);
  if(typeof root!=='string'||!path.isAbsolute(root)||typeof program?.sourceFolder!=='string'||!path.isAbsolute(program.sourceFolder))throw Error('Choose an absolute project source folder and managed R&D root.');
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(program.id||''))throw Error('Invalid R&D program identity.');
  const source=await plainDirectory(program.sourceFolder),requestedRoot=path.resolve(root);
  await exclude(source);await exclude(requestedRoot);
  if(inside(source,requestedRoot)||inside(requestedRoot,source))throw Error('The managed R&D root must be separate from its source folder.');
  const managed=await plainDirectory(requestedRoot,{create:true});await exclude(managed);
  const workspace=path.join(managed,program.id),manifestFile=path.join(managed,program.id+'.json');
  if(program.workspace&&!same(program.workspace,workspace))throw Error('The saved R&D candidate does not match its program identity.');
  await exclude(workspace);checkSignal(signal);
  let existing;try{existing=await lstat(workspace);}catch(error){if(error.code!=='ENOENT')throw error;}
  let retired=null;
  if(existing){
    // A candidate from before per-file snapshot hashes cannot be compared with its source, so it can
    // never be brought up to date. Set it aside under a new name (nothing is deleted) and start fresh.
    let recorded=true;try{await lstat(rndBaselineFile(managed,program.id));}catch(error){if(error.code!=='ENOENT')throw error;recorded=false;}
    // Only a completed candidate qualifies; one without its manifest stays unusable as before.
    if(!recorded)try{await lstat(manifestFile);}catch(error){if(error.code!=='ENOENT')throw error;recorded=true;}
    if(!recorded){
      const tag='.retired-'+new Date().toISOString().replace(/[-:]/g,'').slice(0,15);
      try{
        await plainDirectory(workspace);await rename(workspace,workspace+tag);retired=workspace+tag;existing=null;
        try{await rename(manifestFile,path.join(managed,program.id+tag+'.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
      }catch(error){if(retired)throw error;/* In use: keep working in the old candidate this time. */}
    }
  }
  if(existing){
    await plainDirectory(workspace);
    let record;try{record=JSON.parse((await plainFile(manifestFile,64000)).toString('utf8'));}catch(error){throw Error('The R&D candidate is incomplete or its manifest is unavailable. Preserve it and create a new program. '+error.message);}
    if(record.version!==1||record.id!==program.id||!same(record.workspace||'',workspace)||!same(record.sourceFolder||'',source)||!/^[a-f0-9]{64}$/.test(record.sourceRevision||'')||!Number.isSafeInteger(record.files)||record.files<1||!Number.isSafeInteger(record.bytes)||record.bytes<0)throw Error('The R&D candidate manifest does not match this source and program.');
    return {workspace,sourceRevision:record.sourceRevision,files:record.files,bytes:record.bytes,reused:true,...(typeof record.createdAt==='string'&&Number.isFinite(Date.parse(record.createdAt))?{createdAt:record.createdAt}:{})};
  }
  if(program.workspace&&!retired)throw Error('The saved R&D candidate is missing. Preserve the checkpoint and create a new program; it will not be silently recreated.');
  try{await lstat(manifestFile);throw Error('An R&D manifest already exists without its candidate. Create a new program.');}catch(error){if(error.code!=='ENOENT')throw error;}
  const maxFiles=limits.maxFiles??10000,maxBytes=limits.maxBytes??100*1024*1024,maxFileBytes=limits.maxFileBytes??8*1024*1024,maxVisited=limits.maxVisited??50000;
  if(![maxFiles,maxBytes,maxFileBytes,maxVisited].every(value=>Number.isSafeInteger(value)&&value>0))throw Error('Invalid R&D snapshot limits.');
  await checkSpace(managed,maxBytes,{label:'Preparing this R&D candidate'});checkSignal(signal);
  // Exclusive creation claims this identity. Failures leave an uncommitted candidate,
  // without a completion manifest, which no later invocation can reuse.
  await mkdir(workspace);
  let files=0,bytes=0,visited=0;const rows=[];
  async function walk(folder,relative=''){
    checkSignal(signal);await plainDirectory(folder);await exclude(folder);
    const entries=await readdir(folder,{withFileTypes:true});entries.sort((a,b)=>a.name.localeCompare(b.name));
    for(const entry of entries){
      checkSignal(signal);if(++visited>maxVisited)throw Error('R&D snapshot traversal limit reached. No complete candidate was recorded.');
      const name=entry.name,from=path.join(folder,name),rel=path.join(relative,name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){
        if(skipDirectory(name))continue;
        const checked=await lstat(from);if(checked.isSymbolicLink()||!checked.isDirectory())throw Error('An R&D source directory changed during traversal.');
        await walk(from,rel);continue;
      }
      if(!entry.isFile()||!textFile(name))continue;
      await exclude(from);const content=await plainFile(from,maxFileBytes);
      if(content.includes(0))continue;
      // UTF-8 round-trip excludes binary and invalid encodings without conversion.
      if(!Buffer.from(content.toString('utf8'),'utf8').equals(content))continue;
      if(files+1>maxFiles||bytes+content.length>maxBytes)throw Error('R&D snapshot size or file-count limit reached. No complete candidate was recorded.');
      const to=path.join(workspace,rel);await exclude(to);await plainDirectory(path.dirname(to),{create:true});
      await writeFile(to,content,{flag:'wx'});files++;bytes+=content.length;rows.push([rel.split(path.sep).join('/'),hash(content)]);
    }
  }
  await walk(source);checkSignal(signal);
  if(!files)throw Error('No permitted UTF-8 project source files were found. No complete candidate was recorded.');
  await plainDirectory(workspace);await plainDirectory(source);await exclude(source);await exclude(workspace);
  const sourceRevision=hash(JSON.stringify(rows)),record={version:1,id:program.id,sourceFolder:source,workspace,sourceRevision,files,bytes,createdAt:new Date().toISOString()};
  // Per-file snapshot hashes let adoption review list exact candidate edits, deletions and later source changes.
  await writeFile(rndBaselineFile(managed,program.id),JSON.stringify({version:1,id:program.id,files:Object.fromEntries(rows)})+'\n',{encoding:'utf8',flag:'wx'});
  await writeFile(manifestFile,JSON.stringify(record,null,2)+'\n',{encoding:'utf8',flag:'wx'});
  return {workspace,sourceRevision,files,bytes,reused:false,createdAt:record.createdAt,...(retired?{retired}:{})};
}

/**
 * Makes the source's installed packages resolvable from the candidate without copying them. The
 * link sits beside the candidate, never inside it: Node and the package runner find it by looking
 * upward, while anything installed or deleted inside the candidate stays in the candidate and
 * cannot reach the source's packages. Bundled runtimes and build assets are not provided.
 */
export async function linkRndDependencies({root,program}){
  if(typeof root!=='string'||!path.isAbsolute(root)||typeof program?.sourceFolder!=='string'||!path.isAbsolute(program.sourceFolder))return {available:false,reason:'No source folder.'};
  const managed=path.resolve(root),target=path.join(path.resolve(program.sourceFolder),'node_modules'),link=path.join(managed,'node_modules');
  let packages;try{packages=await lstat(target);}catch(error){if(error.code==='ENOENT')return {available:false,reason:'The source has no installed packages.'};throw error;}
  if(packages.isSymbolicLink()||!packages.isDirectory())return {available:false,reason:'The source packages folder is not an ordinary folder.'};
  let existing;try{existing=await lstat(link);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(existing){
    if(!existing.isSymbolicLink())return {available:false,reason:'A packages folder that Exomina did not create sits beside the candidate.'};
    let points;try{points=await realpath(link);}catch{return {available:false,reason:'The packages link beside the candidate no longer leads anywhere.'};}
    return same(points,await realpath(target))?{available:true,created:false}:{available:false,reason:'The packages link beside the candidate belongs to another source folder.'};
  }
  await plainDirectory(managed);
  await symlink(target,link,'junction');
  return {available:true,created:true};
}

/** Current permitted source text, as the snapshot would copy it: relative path → bytes. */
async function sourceText(source,{exclude,signal,maxFiles,maxBytes,maxFileBytes,maxVisited}){
  const found=new Map();let bytes=0,visited=0;
  async function walk(folder,relative=''){
    checkSignal(signal);await plainDirectory(folder);await exclude(folder);
    const entries=await readdir(folder,{withFileTypes:true});entries.sort((a,b)=>a.name.localeCompare(b.name));
    for(const entry of entries){
      checkSignal(signal);if(++visited>maxVisited)throw Error('R&D source traversal limit reached.');
      const name=entry.name,from=path.join(folder,name),rel=path.join(relative,name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){if(!skipDirectory(name))await walk(from,rel);continue;}
      if(!entry.isFile()||!textFile(name))continue;
      await exclude(from);
      let content;try{content=await plainFile(from,maxFileBytes);}catch(error){if(/size limit/.test(error.message))continue;throw error;}
      if(content.includes(0)||!Buffer.from(content.toString('utf8'),'utf8').equals(content))continue;
      if(found.size+1>maxFiles||bytes+content.length>maxBytes)throw Error('R&D source size or file-count limit reached.');
      bytes+=content.length;found.set(rel.split(path.sep).join('/'),content);
    }
  }
  await walk(source);return found;
}

/**
 * Brings a candidate up to date with its source between steps, without touching R&D's own edits.
 * A file the candidate has not changed follows the source. A candidate edit that the source now
 * contains is recorded as adopted. Where both changed, the candidate's version stays and the
 * source's current version is placed under .rnd-upstream/ for R&D to carry its change across.
 */
export async function syncRndCandidate({root,program,exclude=async()=>{},signal,limits={}}){
  checkSignal(signal);
  if(typeof root!=='string'||!path.isAbsolute(root)||typeof program?.sourceFolder!=='string'||!path.isAbsolute(program.sourceFolder))throw Error('Choose an absolute project source folder and managed R&D root.');
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(program.id||''))throw Error('Invalid R&D program identity.');
  const managed=path.resolve(root),workspace=path.join(managed,program.id),baselineFile=rndBaselineFile(managed,program.id);
  let saved;
  try{saved=JSON.parse((await plainFile(baselineFile,64*1024*1024)).toString('utf8'));}
  catch(error){if(error.code==='ENOENT')return {synced:false,reason:'This candidate has no per-file snapshot record.'};throw error;}
  if(saved?.version!==1||saved.id!==program.id||!saved.files||typeof saved.files!=='object'||Array.isArray(saved.files))throw Error('The R&D snapshot record does not match this program.');
  const source=await plainDirectory(program.sourceFolder);await plainDirectory(workspace);await exclude(source);await exclude(workspace);
  const maxFileBytes=limits.maxFileBytes??8*1024*1024;
  const current=await sourceText(source,{exclude,signal,maxFiles:limits.maxFiles??10000,maxBytes:limits.maxBytes??100*1024*1024,maxFileBytes,maxVisited:limits.maxVisited??50000});
  const base=saved.files,result={synced:true,updated:0,added:0,removed:0,adopted:0,behind:[]};
  const local=rel=>path.join(workspace,...rel.split('/'));
  const mine=async rel=>{try{return hash(await plainFile(local(rel),maxFileBytes));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
  const place=async(file,content)=>{await exclude(file);await plainDirectory(path.dirname(file),{create:true});await writeFile(file,content);};
  const upstream=path.join(workspace,'.rnd-upstream');
  await rm(upstream,{recursive:true,force:true});
  for(const [rel,content] of current){
    checkSignal(signal);
    const now=hash(content),was=base[rel]??null,held=await mine(rel);
    if(held===now){if(was!==now){base[rel]=now;result.adopted++;}continue;}
    if(held===was){await place(local(rel),content);base[rel]=now;if(was===null)result.added++;else result.updated++;continue;}
    if(was===now)continue; // Only the candidate changed: ordinary work waiting for adoption.
    result.behind.push(rel);await place(path.join(upstream,...rel.split('/')),content);
  }
  for(const rel of Object.keys(base)){
    if(current.has(rel))continue;
    checkSignal(signal);
    const held=await mine(rel);
    if(held===base[rel]){await rm(local(rel),{force:true});delete base[rel];result.removed++;}
    else if(held===null)delete base[rel];
    else result.behind.push(rel); // The source dropped a file the candidate edited.
  }
  result.behind.sort();
  if(result.updated||result.added||result.removed||result.adopted){
    const next=baselineFile+'.next';
    await writeFile(next,JSON.stringify({version:1,id:program.id,files:base})+'\n','utf8');await rename(next,baselineFile);
  }
  return result;
}
