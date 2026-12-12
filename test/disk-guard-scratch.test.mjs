import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,utimes,readdir,readFile,rm,symlink,stat,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import * as diskGuard from '../desktop/disk-guard.mjs';
import {diskSettingsFixture} from './support/disk-settings-fixture.mjs';

const {DiskGuard}=diskGuard;
const DAY=86400000,HOUR=3600000;
const linkType=process.platform==='win32'?'junction':'dir';
// Creation times cannot be backdated, so every pass looks two days ahead and
// "recent" files carry a modified time just under a day before that pass.
const later=Date.now()+2*DAY;
async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-disk-scratch-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function put(file,content='x'){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content);}
async function recent(file){await put(file,'live');const at=new Date(later-HOUR);await utimes(file,at,at);}
const names=async folder=>(await readdir(folder)).sort();

test('day-old exomina work folders leave the system temp folder while a terminal runs; nothing else does',async t=>{
 const root=await fixture(t),temp=path.join(root,'system-temp'),dataDir=path.join(root,'data'),precious=path.join(root,'precious');
 await put(path.join(temp,'exomina-update-space-rendered-a1B2c3','profile','Cache','data_1'),'x'.repeat(1000));
 await put(path.join(temp,'exomina-adopt-Zz9q','source','package.json'),'{}');
 await recent(path.join(temp,'exomina-suite-live','run.log'));
 await mkdir(path.join(temp,'exomina-execution-1000-abc'),{recursive:true});
 await mkdir(path.join(temp,'exomina-pty-history-folder'),{recursive:true});
 await put(path.join(temp,'exomina-pty-history-1234.txt'),'session history');
 await put(path.join(temp,'exomina-notes.txt'),'a file, not a work folder');
 await put(path.join(temp,'other-tool-cache','blob'),'another program');
 await put(path.join(precious,'keep.txt'),'keep');await symlink(precious,path.join(temp,'exomina-linked-xyz'),linkType);
 await mkdir(path.join(dataDir,'runtime-tmp'),{recursive:true});
 const result=await new DiskGuard({dataDir,outsideTemporary:[temp],temporaryInUse:()=>true,now:()=>later}).cleanup();
 assert.deepEqual(await names(temp),['exomina-execution-1000-abc','exomina-linked-xyz','exomina-notes.txt','exomina-pty-history-1234.txt','exomina-pty-history-folder','exomina-suite-live','other-tool-cache'].sort());
 assert.equal(result.temporarySkipped,true);
 assert.deepEqual({removed:result.scratch.removed,bytes:result.scratch.bytes,complete:result.scratch.complete},{removed:2,bytes:1002,complete:true});
 assert.equal(result.removed,2);assert.equal(result.bytes,1002);
 assert.equal(await readFile(path.join(precious,'keep.txt'),'utf8'),'keep');
 assert.equal(await readFile(path.join(temp,'exomina-suite-live','run.log'),'utf8'),'live');
});

test('Exomina\'s own temp folders keep everything while a terminal runs, then lose day-old work folders first',async t=>{
 const root=await fixture(t),dataDir=path.join(root,'data'),accountsDir=path.join(root,'accounts'),temp=path.join(root,'system-temp');
 await put(path.join(dataDir,'runtime-tmp','exomina-agent-run-q1','out.json'));
 await put(path.join(accountsDir,'runtime-tmp','exomina-cleanup-feedback-k2','report.json'));
 await put(path.join(dataDir,'runtime-tmp','held.tmp'));
 await put(path.join(accountsDir,'runtime-tmp','claude','task.output'));
 await put(path.join(temp,'exomina-outside-run-z9','out.json'));
 let busy=true;
 // An outside temp folder named as Exomina's runtime-tmp still waits while busy.
 const guard=new DiskGuard({dataDir,accountsDir,outsideTemporary:[temp,path.join(dataDir,'runtime-tmp')],temporaryInUse:()=>busy,now:()=>later});
 const first=await guard.cleanup();
 assert.equal(first.temporarySkipped,true);assert.equal(first.scratch.removed,1);assert.deepEqual(await readdir(temp),[]);
 assert.deepEqual(await names(path.join(dataDir,'runtime-tmp')),['exomina-agent-run-q1','held.tmp']);
 assert.deepEqual(await names(path.join(accountsDir,'runtime-tmp')),['claude','exomina-cleanup-feedback-k2']);
 // Idle two days later: work folders go after a day, other files keep their seven.
 busy=false;const second=await guard.cleanup();
 assert.equal(second.temporarySkipped,false);assert.equal(second.scratch.removed,2);
 assert.deepEqual(await names(path.join(dataDir,'runtime-tmp')),['held.tmp']);
 assert.deepEqual(await names(path.join(accountsDir,'runtime-tmp')),['claude']);
});

test('a temp folder given by its 8.3 short name is cleaned under its real name',async t=>{
 const root=await fixture(t),temp=path.join(root,'Long Temporary Folder Name');
 await put(path.join(temp,'exomina-old-run-s1','out.json'));
 let short='';
 try{short=execFileSync('cmd.exe',['/d','/c',`for %I in ("${temp}") do @echo %~sI`],{encoding:'utf8',windowsVerbatimArguments:true}).trim();}catch{}
 if(process.platform!=='win32'||!short||short.toLowerCase()===temp.toLowerCase()){t.skip('This volume does not create 8.3 short names.');return;}
 const guard=new DiskGuard({dataDir:path.join(root,'data'),outsideTemporary:[short],now:()=>later});
 assert.deepEqual((await guard.scratchTargets([])).map(target=>target.folder.toLowerCase()),[(await realpath(temp)).toLowerCase()]);
 const result=await guard.cleanup();
 assert.equal(result.scratch.complete,true);assert.equal(result.scratch.removed,1);assert.deepEqual(await readdir(temp),[]);
});

test('the Workspace QA folder loses every day-old entry and keeps one still in use',async t=>{
 const root=await fixture(t),qa=path.join(root,'Workspace','.exomina-qa-temp'),dataDir=path.join(root,'data');
 await put(path.join(qa,'update-recovery-vzmzbM','install','App','Exomina.exe'),'x'.repeat(4096));
 await put(path.join(qa,'current-user-update-ab12','result.json'),'{}');
 await recent(path.join(qa,'update-recovery-NEWrun','recovery-result.json'));
 await put(path.join(root,'Workspace','project','keep.txt'),'project file');
 const result=await new DiskGuard({dataDir,qaScratch:qa,now:()=>later}).cleanup();
 assert.deepEqual(await names(qa),['update-recovery-NEWrun']);
 assert.equal(result.scratch.removed,2);assert.equal(result.scratch.bytes,4098);
 assert.equal(await readFile(path.join(root,'Workspace','project','keep.txt'),'utf8'),'project file');
});

test('a temp folder that is, holds or sits inside Exomina\'s private data is never searched',async t=>{
 const root=await fixture(t),privateRoot=path.join(root,'Private'),dataDir=path.join(privateRoot,'data'),accountsDir=path.join(privateRoot,'accounts');
 for(const folder of [path.join(dataDir,'exomina-library-index'),path.join(accountsDir,'exomina-codex-home'),path.join(dataDir,'cache','exomina-model-cache'),path.join(root,'exomina-unrelated')])await put(path.join(folder,'state.db'),'private');
 const guard=new DiskGuard({dataDir,accountsDir,outsideTemporary:[dataDir,accountsDir,path.join(dataDir,'cache'),privateRoot,root],qaScratch:path.join(dataDir,'cache'),now:()=>later});
 assert.deepEqual(await guard.scratchTargets([]),[]);
 const result=await guard.cleanup();
 assert.equal(result.scratch.removed,0);
 for(const folder of [path.join(dataDir,'exomina-library-index'),path.join(accountsDir,'exomina-codex-home'),path.join(dataDir,'cache','exomina-model-cache'),path.join(root,'exomina-unrelated')])assert.equal(await readFile(path.join(folder,'state.db'),'utf8'),'private');
});

test('the same temp folder named twice, in any letter case, is searched once',async t=>{
 const root=await fixture(t),temp=path.join(root,'Temp');
 await mkdir(temp);
 const spelled=process.platform==='win32'?temp.toUpperCase():temp;
 const targets=await new DiskGuard({dataDir:path.join(root,'data'),outsideTemporary:[temp,spelled,temp+path.sep]}).scratchTargets([]);
 assert.equal(targets.length,1);
});

test('a redirected spelling of a temp folder, listed first, neither hides nor blocks the real one',async t=>{
 // Stands in for an 8.3 short-name TEMP: another path to the same real folder.
 const root=await fixture(t),temp=path.join(root,'Temp'),alias=path.join(root,'TEMP~1'),dataDir=path.join(root,'data');
 await put(path.join(temp,'exomina-old-run-x1','out.json'));await symlink(temp,alias,linkType);
 const guard=new DiskGuard({dataDir,outsideTemporary:[alias,temp],now:()=>later});
 assert.deepEqual((await guard.scratchTargets([])).map(target=>target.folder),[temp]);
 const result=await guard.cleanup();
 assert.equal(result.scratch.complete,true);assert.equal(result.scratch.removed,1);assert.deepEqual(await readdir(temp),[]);
});

test('a temp path redirected into Exomina\'s private data is never searched',async t=>{
 const root=await fixture(t),dataDir=path.join(root,'data'),alias=path.join(root,'innocent-temp');
 await put(path.join(dataDir,'exomina-private-index','state.db'),'private');await symlink(dataDir,alias,linkType);
 const guard=new DiskGuard({dataDir,outsideTemporary:[alias],now:()=>later});
 assert.deepEqual(await guard.scratchTargets([]),[]);
 await guard.cleanup();
 assert.equal(await readFile(path.join(dataDir,'exomina-private-index','state.db'),'utf8'),'private');
});

test('only plain exomina-* folders qualify as work folders',()=>{
 const {isScratchFolder}=diskGuard;assert.equal(typeof isScratchFolder,'function');
 const dirent=(directory,link=false)=>({isDirectory:()=>directory,isSymbolicLink:()=>link});
 assert.equal(isScratchFolder('exomina-next-prompt-text-AbC123',dirent(true)),true);
 assert.equal(isScratchFolder('Exomina-Suite-1',dirent(true)),true);
 for(const name of ['exomina-pty-history-1','exomina-execution-1-2','exomina-','exomina','.exomina-qa-temp','my-exomina-run','exomina_old'])assert.equal(isScratchFolder(name,dirent(true)),false,name);
 assert.equal(isScratchFolder('exomina-run-1',dirent(false)),false);
 assert.equal(isScratchFolder('exomina-run-1',dirent(false,true)),false);
});

test('cleanup runs every six hours after its first pass, so a day-old leftover never waits another day',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const guard=new DiskGuard({dataDir:path.join(os.tmpdir(),'exomina-unused-schedule')});let passes=0;
 guard.cleanup=async()=>{passes++;};guard.check=async()=>{};
 guard.start();t.after(()=>guard.stop());
 t.mock.timers.tick(2*60*1000);assert.equal(passes,1);
 t.mock.timers.tick(6*HOUR);assert.equal(passes,2);
 t.mock.timers.tick(6*HOUR);assert.equal(passes,3);
});

const honest=text=>assert.doesNotMatch(text,/nothing old enough|freeing|freed|all.*removed/i);
test('Settings reports failed and incomplete test-folder and build-output cleanup',async()=>{
 const run=async lastCleanup=>(await (await diskSettingsFixture({invoke:async method=>method==='disk.cleanup'?{lastCleanup}:{freeBytes:1}})).cleanup()).result;
 let text=await run({removed:0,bytes:0,temporaryComplete:true,backupsComplete:true,scratch:{removed:0,bytes:0,kept:1,complete:false,removalFailures:1}});
 assert.match(text,/could not be fully removed/i);assert.match(text,/1 test or build folder removal attempt failed/i);assert.match(text,/test-folder cleanup was incomplete/i);assert.match(text,/try clean up now again/i);honest(text);
 text=await run({removed:1,bytes:2048,temporaryComplete:true,backupsComplete:true,scratch:{removed:1,bytes:2048,kept:0,complete:true},build:{removed:0,bytes:0,kept:0,complete:false,error:'Linked source or update paths are not allowed.'}});
 assert.match(text,/removed 1 disposable item/i);assert.match(text,/build-output cleanup could not finish/i);honest(text);
 text=await run({removed:0,bytes:0,temporaryComplete:true,backupsComplete:true,build:{removed:0,bytes:0,kept:1,complete:false}});
 assert.match(text,/build-output cleanup was incomplete/i);
 text=await run({removed:3,bytes:3*1024**3,temporaryComplete:true,backupsComplete:true,scratch:{removed:2,bytes:1024**3,kept:4,complete:true},build:{removed:1,bytes:2*1024**3,kept:5,complete:true}});
 assert.match(text,/removed 3 disposable items/i);assert.match(text,/3\.0 GB/);assert.doesNotMatch(text,/incomplete|could not/i);honest(text);
});

test('saved app data beside a searched temp folder stays',async t=>{
 const root=await fixture(t),dataDir=path.join(root,'data'),temp=path.join(root,'temp');
 await put(path.join(dataDir,'state.json'),'{}');await put(path.join(temp,'exomina-old-run','x'));
 await new DiskGuard({dataDir,outsideTemporary:[temp],now:()=>later}).cleanup();
 await stat(path.join(dataDir,'state.json'));assert.deepEqual(await readdir(temp),[]);
});
