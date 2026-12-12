// Shared public-export policy and explicit three-way reconciliation.
import {isUtf8} from 'node:buffer';
import {cp,copyFile,mkdir,readdir,readFile,writeFile,lstat,unlink,mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import os from 'node:os';

const run=promisify(execFile);
const publicRoots=new Set(['desktop','src','test','cloud','public','scripts','build','docs','.github','examples','preview']);
const rootDocuments=new Set(['.gitignore','.gitattributes','index.html','remote.html','preview.html','vite.config.mjs','package.json','package-lock.json','LICENSE','NOTICE','README.md','BETA.md','BUILDING.md','BUILD-WINDOWS.md','CHAT-MEMORY.md','FEEDBACK.md','START-HERE.txt','SUPPORT.md','PROVIDER-TOOLS.md','PUBLIC-UPDATES.md','TERMINAL.md','WORKFLOWS.txt','THIRD-PARTY-NOTICES.txt','SECURITY-AUDIT.txt','VALIDATION.txt']);
const generated=new Set(['desktop/distribution.mjs','desktop/theme-catalog.mjs','src/voice-preview-clips.js','scripts/prepare-beta-release.mjs','scripts/public-export.mjs']);

export function privatePublicPath(relative){
 const normalized=relative.replaceAll('\\','/'),name=path.posix.basename(normalized).toLowerCase();
 return /(^|\/)(?:data|Private|accounts|\.git|\.verification|node_modules|dist|output|__pycache__)(\/|$)/i.test(normalized)||/(^|\/)release(?:-[^/]+)?\//i.test(normalized)||
  /(?:^|\/)theme-art(?:\/|$)/i.test(normalized)||/^src\/assets\/(?:voice-previews|voice-previews-clear|claude-voice-previews)(?:\/|$)/i.test(normalized)||
  /(?:theme-catalog-full\.mjs|voice-preview-clips-personal\.js)$/i.test(normalized)||/\.(?:log|sqlite(?:3)?(?:-(?:wal|shm|journal))?|db(?:-(?:wal|shm|journal))?|pfx|p12|key|pem|pyc|pyo)$/i.test(normalized)||
  /^desktop\/windows-interop\/.*\.dll$/i.test(normalized)||
  (/^(?:\.env(?:\..*)?|.+\.env(?:\..*)?)$/.test(name)&&!name.endsWith('.example'));
}

// Copies root/relative to output/relative. Every path passes the private-path
// check and the link refusal before anything is copied; a missing source keeps
// its ENOENT. File copies run in parallel because serial fs.cp took ~30 ms per
// file on encrypted (EFS) folders and pushed re-exports past test limits.
export async function copyAllowlisted(root,output,relative,{concurrency=16,excluded=privatePublicPath}={}){
 const directories=[],files=[];
 async function visit(source){
  const from=path.relative(root,source);
  if(excluded(from.replaceAll(path.sep,'/')))return;
  const stats=await lstat(source);
  if(stats.isSymbolicLink())throw Error('Public source links are not allowed: '+from);
  if(stats.isDirectory()){directories.push(from);for(const name of await readdir(source))await visit(path.join(source,name));}
  else files.push(from);
 }
 await visit(path.join(root,relative));
 for(const directory of new Set([...directories,...files.map(path.dirname)]))await mkdir(path.join(output,directory),{recursive:true});
 let next = 0, firstError;
 const workers = Math.min(concurrency, files.length);
 // Drain active copies before the caller can act on the failure.
 await Promise.all(Array.from({length: workers}, async () => {
  while (!firstError && next < files.length) {
   const file = files[next++];
   try {
    await copyFile(path.join(root, file), path.join(output, file));
   } catch (error) {
    firstError ??= error;
   }
  }
 }));
 if (firstError) {
  throw firstError;
 }
}

export function exportVendorInputs(withLocalRuntimeAssets) {
 const licenses = {path: 'vendor/licenses', directory: true};
 if (withLocalRuntimeAssets) {
  return [
   {path: 'vendor/python', directory: true},
   {path: 'vendor/cua-driver', directory: true},
   licenses,
   {path: 'vendor/grok', directory: true},
  ];
 }
 return [
  {path: 'vendor/cua-driver/skills', directory: true},
  {path: 'vendor/cua-driver/LICENSE.md', directory: false},
  {path: 'vendor/cua-driver/provenance.json', directory: false},
  licenses,
 ];
}

function publicSourcePath(relative) {
 return publicRoots.has(relative.split('/', 1)[0]) || rootDocuments.has(relative);
}

export async function inspectPublicTree(
 root, {privateBeta = false, withLocalRuntimeAssets = false} = {},
) {
 const vendor = exportVendorInputs(withLocalRuntimeAssets);
 let files = 0;
 async function walk(relative = '') {
  for (const entry of await readdir(path.join(root, relative), {withFileTypes: true})) {
   const name = relative ? relative + '/' + entry.name : entry.name;
   if (privatePublicPath(name) || entry.isSymbolicLink()) {
    throw Error('Private or linked file in public export: ' + name);
   }
   const directory = entry.isDirectory();
   if (!directory && !entry.isFile()) {
    throw Error('Special file in public export: ' + name);
   }
   const source = relative
    ? publicSourcePath(name)
    : (directory ? publicRoots : rootDocuments).has(name);
   const betaDocument = privateBeta && !directory && name === 'PRIVATE-BETA.md';
   const allowed = source || betaDocument || vendor.some(({path: input, directory: subtree}) => {
    if (name === input) {
     return directory === subtree;
    }
    return (directory && input.startsWith(name + '/')) || (subtree && name.startsWith(input + '/'));
   });
   if (!allowed || entry.name.includes('\\')) {
    throw Error('Unlisted path in public export: ' + name);
   }
   if (directory) {
    await walk(name);
   } else {
    files++;
   }
  }
 }
 await walk();
 return {files, excludedPrivatePaths: true, contentScanRequired: true};
}

export function publicPathAllowed(relative){
 const normalized=relative.replaceAll('\\','/');
 if(!normalized||normalized.startsWith('/')||normalized.split('/').some(part=>part==='..'))return false;
 if (!publicSourcePath(normalized)) {
  return false;
 }
 return !privatePublicPath(normalized);
}

export async function applyPublicTemplate(sourceRoot,output){
 const template=path.join(sourceRoot,'scripts','public-template');
 await cp(template,output,{recursive:true,filter:async entry=>{
  if(path.basename(entry)==='package-overlay.json'||privatePublicPath(path.relative(template,entry)))return false;
  if((await lstat(entry)).isSymbolicLink())throw Error('Public template links are not allowed.');return true;
 }});
 const text=await readFile(path.join(template,'package-overlay.json'),'utf8');
 return JSON.parse(text.replace(/^\uFEFF/,''));
}

// Preserve spelling and token counts in exported fixture and evaluator text.
export async function applyPublicFixtureReplacements(output, replacements) {
 const companions = [
  'scripts/evaluate-dictation.mjs',
  'scripts/evaluate-dictation-local.mjs',
  'src/theme-materials.css',
 ];
 if (!replacements.length) {
  for (const relative of companions) {
   if (!(await lstat(path.join(output, relative))).isFile()) {
    throw Error(`Public fixture input must be a regular file: ${relative}`);
   }
  }
  return;
 }

 async function fixtureTexts(relative) {
  const files = [];
  for (const entry of await readdir(path.join(output, relative), {withFileTypes: true})) {
   const file = `${relative}/${entry.name}`;
   if (entry.isDirectory()) {
    files.push(...await fixtureTexts(file));
   } else if (/\.(?:[mc]?js|json|txt|md|html|ps1|tla|cfg)$/i.test(file)) {
    files.push(file);
   }
  }
  return files;
 }

 for (const relative of [...await fixtureTexts('test'), ...companions]) {
  const target = path.join(output, relative);
  const bytes = await readFile(target);
  const before = bytes.toString('utf8');
  let text = before;
  for (const [original, replacement] of replacements) {
   text = text.replaceAll(original, replacement);
  }
  // Keep the previous UTF-8 normalization when redacting exported text.
  if (text !== before || !isUtf8(bytes)) {
   await writeFile(target, text, 'utf8');
  }
 }
}

// Keep runtime registration consistent with the qualified public beta surface.
export async function applyPublicRuntimeScope(output){
 const rules={
  'desktop/main.mjs':line=>/^(?:import \{AgentSpending,SPENDING_TOOLS\}|let spendingService;)/.test(line)||/^\s*(?:if\(name==='spending_preview'\)|case 'spending\.)/.test(line),
  'src/App.jsx':line=>/^import AgentSpending /.test(line)||/^\s*<SettingsPanel section="spending">/.test(line),
  'src/SettingsLayout.jsx':line=>/^\s*\{ id:'spending',/.test(line),
 };
 for(const [relative,remove]of Object.entries(rules)){
  const file=path.join(output,relative),before=await readFile(file,'utf8');
  const after=before.split(/\r?\n/).filter(line=>!remove(line)).join(before.includes('\r\n')?'\r\n':'\n').replaceAll('...(store?.state?.agentSpending?.policy?.enabled?SPENDING_TOOLS:[]),','').replaceAll('...SPENDING_TOOLS,','');
  if(/AgentSpending|SPENDING_TOOLS|spending_preview|spendingService|\bspending\s*[(.]|case 'spending\./.test(after))throw Error('Public runtime registration needs review: '+relative);
  if(after!==before)await writeFile(file,after,'utf8');
 }
 const file=path.join(output,'package.json'),pkg=JSON.parse(await readFile(file,'utf8'));
 await run(process.execPath,['--check',path.join(output,'desktop/main.mjs')],{timeout:30000});
 pkg.build.files=[...pkg.build.files.filter(file=>file!=='!desktop/agent-spending.mjs'),'!desktop/agent-spending.mjs'];
 await writeFile(file,JSON.stringify(pkg,null,2)+'\n','utf8');
}

// Preserve unrelated changes in the public branch and local release. Conflicts
// stay explicit; neither branch silently wins when both changed the same value.
const absent=Symbol('absent');
const orderedFilePatterns=/^package(?:\.json)?\.build(?:\.(?:win|mac|linux|mas|masDev))?\.files$/;
export function mergePublicJson(ancestor,ours,theirs,location='package'){
 if(isDeepStrictEqual(ours,theirs)||isDeepStrictEqual(theirs,ancestor))return ours;
 if(isDeepStrictEqual(ours,ancestor))return theirs;
 const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&value!==absent;
 if(object(ours)&&object(theirs)&&(object(ancestor)||ancestor===absent)){
  const result={};
  for(const key of new Set([...Object.keys(ancestor===absent?{}:ancestor),...Object.keys(ours),...Object.keys(theirs)])){
   const value=mergePublicJson(ancestor!==absent&&Object.hasOwn(ancestor,key)?ancestor[key]:absent,Object.hasOwn(ours,key)?ours[key]:absent,Object.hasOwn(theirs,key)?theirs[key]:absent,`${location}.${key}`);
   if(value!==absent)result[key]=value;
  }
  return result;
 }
 // A later build glob can reverse an earlier inclusion or exclusion.
 if (!orderedFilePatterns.test(location) && [ancestor, ours, theirs].every(
  value => Array.isArray(value) && value.every(item => typeof item === 'string'),
 )) {
  const removed = new Set(ancestor.filter(item => !ours.includes(item) || !theirs.includes(item)));
  return [...new Set([...ours, ...theirs])].filter(item => !removed.has(item));
 }
 throw Error(`Public reconciliation conflict: ${location}`);
}

async function filesAt(root){
 const files=new Map();
 async function walk(directory,relative=''){
  for(const entry of await readdir(directory,{withFileTypes:true})){
   const name=relative?`${relative}/${entry.name}`:entry.name;
   if(!publicPathAllowed(name))continue;
   if(entry.isSymbolicLink())throw Error(`Public source links are not allowed: ${name}`);
   if(entry.isDirectory())await walk(path.join(directory,entry.name),name);
   else if(entry.isFile())files.set(name,await readFile(path.join(directory,entry.name)));
  }
 }
 await walk(root);return files;
}
const same=(a,b)=>a===undefined?b===undefined:b!==undefined&&a.equals(b);
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);

export async function reconcilePublicBase(output,publicBase,ancestor){
 if(!publicBase||!ancestor)throw Error('Public reconciliation needs both --public-base and --public-base-ancestor.');
 const outputPath=path.resolve(output);
 for(const directory of [publicBase,ancestor]){
  const relative=path.relative(outputPath,path.resolve(directory));
  if(!relative||(!relative.startsWith(`..${path.sep}`)&&relative!=='..'&&!path.isAbsolute(relative)))throw Error('Public base folders must be outside the export folder.');
  if(!(await lstat(directory)).isDirectory())throw Error('Public base and ancestor must be directories.');
 }
 const [baseFiles,ancestorFiles,ourFiles]=await Promise.all([filesAt(publicBase),filesAt(ancestor),filesAt(output)]);
 const changed=[],conflicts=[],pending=[];
 const scratch=await mkdtemp(path.join(os.tmpdir(),'exomina-public-merge-'));
 try{
  for(const relative of new Set([...ancestorFiles.keys(),...baseFiles.keys()])){
   if(generated.has(relative)||relative.startsWith('scripts/public-template/')||relative.startsWith('scripts/beta-docs/'))continue;
   const base=ancestorFiles.get(relative),ours=ourFiles.get(relative),theirs=baseFiles.get(relative);
   if(same(base,theirs)||same(ours,theirs))continue;
   let merged;
   if(same(ours,base))merged=theirs;
   else if(base===undefined||ours===undefined||theirs===undefined){conflicts.push(relative);continue;}
   else if(relative==='package.json'||relative==='package-lock.json'){
    try{merged=Buffer.from(JSON.stringify(mergePublicJson(JSON.parse(decode(base)),JSON.parse(decode(ours)),JSON.parse(decode(theirs)),relative),null,2)+'\n');}
    catch(error){conflicts.push(`${relative}: ${error.message}`);continue;}
   }else{
    try{
     for(const [file,bytes] of [['ours',ours],['ancestor',base],['theirs',theirs]])await writeFile(path.join(scratch,file),decode(bytes),'utf8');
     const result=await run('git',['merge-file','--diff3','-p',path.join(scratch,'ours'),path.join(scratch,'ancestor'),path.join(scratch,'theirs')],{encoding:'utf8',maxBuffer:32*1024*1024});
     merged=Buffer.from(result.stdout);
    }catch{conflicts.push(relative);continue;}
   }
   pending.push({relative,merged});
  }
  if(conflicts.length)throw Error(`Public reconciliation requires review (${conflicts.length}):\n${conflicts.join('\n')}`);
  for(const {relative,merged} of pending){
   const target=path.join(output,relative);
   if(merged===undefined){if(ourFiles.has(relative))await unlink(target);}
   else {await mkdir(path.dirname(target),{recursive:true});await writeFile(target,merged);}
   changed.push(relative);
  }
 }finally{await rm(scratch,{recursive:true,force:true});}
 return {changed,conflicts:[]};
}
