import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {workspaceArchivePreview} from '../desktop/workspace-archive-preview.mjs';
import {DiskGuard} from '../desktop/disk-guard.mjs';

async function fixture(t){const root=await mkdtemp(path.join(os.tmpdir(),'exomina-archive-preview-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
async function put(root,name,text){const file=path.join(root,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,text);return file;}

test('preview ranks workspace folders and files without changing their contents',async t=>{
 const root=await fixture(t),project=await put(root,'finished-project/output.bin','123456'),single=await put(root,'video.mp4','1234');
 await put(root,'small/a.txt','x');
 const before=await readdir(root),result=await workspaceArchivePreview(root,{minBytes:3});
 assert.deepEqual(result.entries.map(row=>[row.name,row.kind,row.bytes]),[['finished-project','folder',6],['video.mp4','file',4]]);
 assert.equal(result.readOnly,true);assert.equal(result.automaticMoves,false);assert.equal(result.complete,true);
 assert.deepEqual(await readdir(root),before);assert.equal(await readFile(project,'utf8'),'123456');assert.equal(await readFile(single,'utf8'),'1234');
});

test('hidden and protected folders never enter the review; links are not followed',async t=>{
 const root=await fixture(t),workspace=path.join(root,'workspace'),outside=path.join(root,'outside');await mkdir(workspace);
 await put(workspace,'.claude/secret','xxxxxxxxxx');await put(workspace,'Private/secret','xxxxxxxxxx');await put(workspace,'accounts/secret','xxxxxxxxxx');
 await put(workspace,'project/.git/config','xxxxxxxxxx');await put(workspace,'project/keep','1234');await put(outside,'must-not-visit','x'.repeat(100));
 await symlink(outside,path.join(workspace,'linked-project'),process.platform==='win32'?'junction':'dir');
 await symlink(outside,path.join(workspace,'project','linked-data'),process.platform==='win32'?'junction':'dir');
 const result=await workspaceArchivePreview(workspace,{minBytes:1});
 assert.deepEqual(result.entries.map(row=>[row.name,row.bytes]),[['project',4]]);assert.equal(result.linksSkipped,2);assert.equal(result.complete,false);
 assert.equal(await readFile(path.join(outside,'must-not-visit'),'utf8'),'x'.repeat(100));
});

test('budget exhaustion is explicit and never turns a partial size into an exact count',async t=>{
 const root=await fixture(t);await put(root,'project/a','123');await put(root,'project/b','123');
 const result=await workspaceArchivePreview(root,{minBytes:1,maxEntries:2});
 assert.equal(result.complete,false);assert.equal(result.visited,2);assert.equal(result.entries[0].bytes,3);assert.equal(result.entries[0].complete,false);
});

test('account stores, ancestors and child folders are refused before traversal',async t=>{
 const root=await fixture(t),privateRoot=path.join(root,'private'),accounts=path.join(privateRoot,'accounts');await mkdir(path.join(accounts,'nested'),{recursive:true});
 for(const workspace of [root,privateRoot,accounts,path.join(accounts,'nested')])await assert.rejects(workspaceArchivePreview(workspace,{protectedRoots:[accounts]}),/App and account folders/);
});

test('workspace root links are refused and DiskGuard uses the currently selected workspace',async t=>{
 const root=await fixture(t),workspace=path.join(root,'work'),data=path.join(root,'data');await mkdir(workspace);await mkdir(data);
 const linked=path.join(root,'link');await symlink(workspace,linked,process.platform==='win32'?'junction':'dir');
 await assert.rejects(workspaceArchivePreview(linked),/not a link/);
 let selected=workspace;const guard=new DiskGuard({dataDir:data,getWorkspace:()=>selected});assert.equal((await guard.archivePreview()).workspace,workspace);
 selected=null;await assert.rejects(guard.archivePreview(),/Choose a workspace/);
});
