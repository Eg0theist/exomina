import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {withWorkspaceWrite} from '../desktop/workspace-file-write.mjs';

const unpack=result=>JSON.parse(result.content[0].text);
const originalText='ORIGINAL Grüße 世界 🧪';
const nextText='NEW 🧪';
async function fixture(t){
  const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-write-recovery-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');
  await fs.mkdir(dataDir);await fs.mkdir(workspace);
  const file=path.join(workspace,'report.txt'),backups=path.join(dataDir,'file-backups');
  await fs.writeFile(file,originalText);
  const settings={workspace};let approve=async()=>true;
  const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:request=>approve(request)});
  t.after(()=>tools.close());
  return {root,dataDir,workspace,file,backups,settings,tools,approve(fn){approve=fn;},
    write(text=nextText,value='report.txt'){return tools.call('workspace_write',{path:value,text},'synthetic').then(unpack);},
    text:()=>fs.readFile(file,'utf8'),backupNames:()=>fs.readdir(backups).catch(error=>{if(error.code==='ENOENT')return [];throw error;})};
}
async function patchFs(t,method,wrap,work){
  const native=fs[method];t.mock.method(fs,method,wrap(native));syncBuiltinESMExports();
  try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
async function patchHandle(t,f,kind,wrap,work){
  return patchFs(t,'open',native=>async function(file,...rest){
    const handle=await native(file,...rest);
    if(kind==='source'?String(file)===f.file:String(file).endsWith('.bak.partial'))wrap(handle);
    return handle;
  },work);
}
async function backups(f){return Promise.all((await f.backupNames()).filter(name=>name.endsWith('.bak')).map(name=>fs.readFile(path.join(f.backups,name),'utf8')));}

for(const phase of ['initial stat','source open','source read','backup write','backup flush','backup close','backup publication','destination directory']){
  test('observed source mutation at '+phase+' rejects before overwrite',async t=>{
    const f=await fixture(t);let mutations=0;const later='LATER_EDITOR_CONTENT';
    const mutate=async()=>{if(!mutations++){await fs.writeFile(f.file,later);}};
    const work=()=>assert.rejects(f.write(),/changed/i);
    if(phase==='initial stat')await patchFs(t,'stat',native=>async function(file,...rest){const result=await native(file,...rest);if(String(file)===f.file)await mutate();return result;},work);
    else if(phase==='source open')await patchFs(t,'open',native=>async function(file,...rest){const handle=await native(file,...rest);if(String(file)===f.file)await mutate();return handle;},work);
    else if(phase==='source read')await patchHandle(t,f,'source',handle=>{const read=handle.read.bind(handle);handle.read=async(...args)=>{const result=await read(...args);await mutate();return result;};},work);
    else if(['backup write','backup flush','backup close'].includes(phase))await patchHandle(t,f,'backup',handle=>{const method={'backup write':'write','backup flush':'sync','backup close':'close'}[phase],native=handle[method].bind(handle);handle[method]=async(...args)=>{const result=await native(...args);await mutate();return result;};},work);
    else if(phase==='backup publication')await patchFs(t,'rename',native=>async(...args)=>{const result=await native(...args);await mutate();return result;},work);
    else await patchFs(t,'mkdir',native=>async function(file,...rest){const result=await native(file,...rest);if(String(file)===f.workspace)await mutate();return result;},work);
    assert.ok(mutations>0,'mutation boundary reached');assert.equal(await f.text(),later);
    assert.ok((await f.backupNames()).every(name=>name.endsWith('.bak')),'no incomplete backup is advertised');
  });
}

for(const phase of ['initial stat','during read']){
  test('growth beyond 32 MiB at '+phase+' cannot create an oversized backup or overwrite',async t=>{
    const f=await fixture(t);let mutations=0,bytesRead=0;const grown=32*1024*1024+1;
    const grow=async()=>{if(!mutations++){await fs.truncate(f.file,grown);}};
    const work=()=>assert.rejects(f.write(),/changed|too large/i);
    if(phase==='initial stat')await patchFs(t,'stat',native=>async function(file,...rest){const result=await native(file,...rest);if(String(file)===f.file)await grow();return result;},work);
    else await patchHandle(t,f,'source',handle=>{const read=handle.read.bind(handle);handle.read=async(...args)=>{const result=await read(...args);bytesRead+=result.bytesRead;await grow();return result;};},work);
    assert.ok(mutations>0);assert.equal((await fs.stat(f.file)).size,grown);
    assert.ok(bytesRead<=Buffer.byteLength(originalText)+1,'reader stops at original size plus one byte');
    assert.deepEqual(await f.backupNames(),[]);
  });
}

test('exactly 32 MiB backups use bounded chunks and preserve every byte',async t=>{
  const f=await fixture(t),size=32*1024*1024;
  await fs.truncate(f.file,size);let calls=0,maxRead=0,maxWrite=0;
  await patchFs(t,'open',native=>async function(file,...rest){
    const handle=await native(file,...rest);
    if(String(file)===f.file){const read=handle.read.bind(handle);handle.read=async(buffer,offset,length,position)=>{calls++;maxRead=Math.max(maxRead,length);return read(buffer,offset,length,position);};}
    if(String(file).endsWith('.bak.partial')){const write=handle.write.bind(handle);handle.write=async(buffer,offset,length,position)=>{maxWrite=Math.max(maxWrite,length);return write(buffer,offset,length,position);};}
    return handle;
  },async()=>{
    const result=await f.write();assert.equal((await fs.stat(result.backup)).size,size);
    const copy=await fs.readFile(result.backup);assert.equal(copy.subarray(0,Buffer.byteLength(originalText)).toString(),originalText);assert.ok(copy.subarray(Buffer.byteLength(originalText)).every(value=>value===0));
  });
  assert.ok(calls>=129);assert.ok(maxRead<=256*1024);assert.ok(maxWrite<=256*1024);assert.equal(await f.text(),nextText);
});

test('source already above 32 MiB rejects without creating backup storage',async t=>{
  const f=await fixture(t);await fs.truncate(f.file,32*1024*1024+1);
  await assert.rejects(f.write(),/too large/);assert.deepEqual(await f.backupNames(),[]);
  assert.equal((await fs.stat(f.file)).size,32*1024*1024+1);
});

test('short source reads and backup writes preserve exact multibyte contents',async t=>{
  const f=await fixture(t);let reads=0,writes=0;
  await patchFs(t,'open',native=>async function(file,...rest){
    const handle=await native(file,...rest);
    if(String(file)===f.file){const read=handle.read.bind(handle);handle.read=async(buffer,offset,length,position)=>{reads++;return read(buffer,offset,Math.min(length,3),position);};}
    if(String(file).endsWith('.bak.partial')){const write=handle.write.bind(handle);handle.write=async(buffer,offset,length,position)=>{writes++;return write(buffer,offset,Math.min(length,2),position);};}
    return handle;
  },async()=>{const result=await f.write();assert.equal(await fs.readFile(result.backup,'utf8'),originalText);});
  assert.ok(reads>5);assert.ok(writes>5);assert.equal(await f.text(),nextText);
});

for(const [phase,kind,method] of [['source read','source','read'],['backup write','backup','write'],['backup flush','backup','sync'],['source close','source','close'],['backup close','backup','close']]){
  test(phase+' failure aborts once and keeps the destination intact',async t=>{
    const f=await fixture(t),failure=Object.assign(Error('SYNTHETIC_'+phase),{code:'EIO'});let failures=0;
    await patchHandle(t,f,kind,handle=>{const native=handle[method].bind(handle);handle[method]=async(...args)=>{
      if(method==='close'){await native(...args);if(!failures++){throw failure;}return;}
      failures++;if(method==='write')await native(args[0],args[1],Math.min(2,args[2]),args[3]);throw failure;
    };},()=>assert.rejects(f.write(),error=>error===failure));
    assert.equal(failures,1,'no IO retry');
    assert.equal(await f.text(),originalText);assert.deepEqual(await f.backupNames(),[]);
    const retry=await f.write();assert.equal(await fs.readFile(retry.backup,'utf8'),originalText);
  });
}

for(const count of [0,-1,100000,1.5]){
  test('invalid backup write progress '+count+' rejects without touching the target',async t=>{
    const f=await fixture(t);
    await patchHandle(t,f,'backup',handle=>{handle.write=async()=>({bytesWritten:count});},()=>assert.rejects(f.write(),/progress/));
    assert.equal(await f.text(),originalText);assert.deepEqual(await f.backupNames(),[]);
  });
}

test('early source EOF rejects and never publishes a recovery backup',async t=>{
  const f=await fixture(t);
  await patchHandle(t,f,'source',handle=>{handle.read=async()=>({bytesRead:0});},()=>assert.rejects(f.write(),/changed/));
  assert.equal(await f.text(),originalText);assert.deepEqual(await f.backupNames(),[]);
});

for(const code of ['ENOSPC','EIO']){
  test('actual partial destination write with '+code+' reports the exact complete recovery file',async t=>{
    const f=await fixture(t);let failures=0;const failure=Object.assign(Error('SYNTHETIC_COMMIT_FAILURE'),{code});
    await patchFs(t,'writeFile',native=>async function(file,...args){
      if(String(file)===f.file){failures++;await native(file,'PARTIAL');throw failure;}return native(file,...args);
    },()=>assert.rejects(f.write(),error=>{
      assert.equal(error,failure);assert.equal(error.code,code);assert.equal(error.workspaceWritePhase,'write');
      assert.equal(path.dirname(error.backup),f.backups);assert.match(path.basename(error.backup),/\.bak$/);
      assert.ok(error.message.includes(error.backup));assert.match(error.message,/partially written/);
      return true;
    }));
    assert.equal(failures,1);assert.equal(await f.text(),'PARTIAL');assert.deepEqual(await backups(f),[originalText]);
    const retry=await f.write('EXPLICIT_RETRY');assert.equal(await fs.readFile(retry.backup,'utf8'),'PARTIAL');
    assert.deepEqual((await backups(f)).sort(),[originalText,'PARTIAL'].sort());
  });
}

test('a failed new-file commit identifies the incomplete path without inventing a backup',async t=>{
  const f=await fixture(t),newFile=path.join(f.workspace,'new.txt');let failures=0;
  await patchFs(t,'writeFile',native=>async function(file,...args){if(String(file)===newFile){failures++;await native(file,'PARTIAL');throw Object.assign(Error('SYNTHETIC_NEW_FILE_FAILURE'),{code:'EIO'});}return native(file,...args);},()=>assert.rejects(f.write('NEW','new.txt'),error=>{assert.equal(error.backup,null);assert.ok(error.message.includes(newFile));assert.match(error.message,/No original file/);return true;}));
  assert.equal(failures,1);assert.equal(await fs.readFile(newFile,'utf8'),'PARTIAL');assert.deepEqual(await f.backupNames(),[]);
});

test('a new destination appearing during preparation is not silently overwritten',async t=>{
  const f=await fixture(t),newFile=path.join(f.workspace,'new.txt');let created=false;
  await patchFs(t,'mkdir',native=>async function(file,...args){const result=await native(file,...args);if(String(file)===f.workspace&&!created){created=true;await fs.writeFile(newFile,'OTHER_WRITER');}return result;},()=>assert.rejects(f.write('NEW','new.txt'),/changed/));
  assert.equal(created,true);assert.equal(await fs.readFile(newFile,'utf8'),'OTHER_WRITER');
});

test('same-path replacement after backup completion rejects without modifying the replacement',async t=>{
  const f=await fixture(t);let replaced=false;
  await patchFs(t,'rename',native=>async function(...args){const result=await native(...args);if(!replaced){replaced=true;await fs.rename(f.file,path.join(f.workspace,'retained.txt'));await fs.writeFile(f.file,'REPLACEMENT');}return result;},()=>assert.rejects(f.write(),/changed/));
  assert.equal(replaced,true);assert.equal(await f.text(),'REPLACEMENT');assert.equal(await fs.readFile(path.join(f.workspace,'retained.txt'),'utf8'),originalText);
});

test('edits made during approval are captured as the recoverable original',async t=>{
  const f=await fixture(t);f.approve(async()=>{await fs.writeFile(f.file,'APPROVAL_TIME_EDIT');return true;});
  const result=await f.write();assert.equal(await fs.readFile(result.backup,'utf8'),'APPROVAL_TIME_EDIT');assert.equal(await f.text(),nextText);
});

for(const text of ['',nextText]){
  test('successful in-place '+(text?'shorter Unicode':'empty')+' write preserves hard links and exact backup',async t=>{
    const f=await fixture(t),link=path.join(f.workspace,'hard-link.txt');await fs.link(f.file,link);
    const before=await fs.stat(f.file),result=await f.write(text);
    assert.equal(await f.text(),text);assert.equal(await fs.readFile(link,'utf8'),text);assert.equal((await fs.stat(f.file)).ino,before.ino);
    assert.equal(await fs.readFile(result.backup,'utf8'),originalText);assert.deepEqual(result,{written:'report.txt',bytes:Buffer.byteLength(text),backup:result.backup});
  });
}

test('stable directory aliases write to canonical files with exact recovery',async t=>{
  const f=await fixture(t),alias=path.join(f.workspace,'alias'),directory=path.join(f.workspace,'project');await fs.mkdir(directory);await fs.rename(f.file,path.join(directory,'report.txt'));await fs.symlink(directory,alias,process.platform==='win32'?'junction':'dir');
  const result=await f.write(nextText,'alias/report.txt');assert.equal(await fs.readFile(path.join(directory,'report.txt'),'utf8'),nextText);assert.equal(await fs.readFile(result.backup,'utf8'),originalText);assert.equal((await fs.lstat(alias)).isSymbolicLink(),true);
});

test('same canonical destination writes across tool instances back up each predecessor in order',async t=>{
  const f=await fixture(t),tools2=new WorkspaceTools({dataDir:f.dataDir,getSettings:()=>f.settings,approve:async()=>true});t.after(()=>tools2.close());
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),firstEntered=new Promise(resolve=>{entered=resolve;});let commits=0;
  await patchFs(t,'writeFile',native=>async function(file,...args){if(String(file)===f.file){commits++;if(commits===1){entered();await gate;}}return native(file,...args);},async()=>{
    const first=f.write('FIRST');await firstEntered;
    const second=tools2.call('workspace_write',{path:'report.txt',text:'SECOND'},'second').then(unpack);
    second.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));release();
    const [a,b]=await Promise.all([first,second]);assert.equal(await fs.readFile(a.backup,'utf8'),originalText);assert.equal(await fs.readFile(b.backup,'utf8'),'FIRST');
  });
  assert.equal(commits,2);assert.equal(await f.text(),'SECOND');
});

test('a queued explicit write still works after its predecessor fails and backs up the partial file',async t=>{
  const f=await fixture(t);let release,entered;const gate=new Promise(resolve=>{release=resolve;}),firstEntered=new Promise(resolve=>{entered=resolve;});let commits=0;
  await patchFs(t,'writeFile',native=>async function(file,...args){if(String(file)===f.file&&++commits===1){entered();await gate;await native(file,'PARTIAL');throw Object.assign(Error('SYNTHETIC_QUEUED_FAILURE'),{code:'EIO'});}return native(file,...args);},async()=>{
    const first=f.write('FIRST');first.catch(()=>{});await firstEntered;
    const second=f.write('SECOND');second.catch(()=>{});release();
    await assert.rejects(first,/Original contents were backed up at/);const answer=await second;assert.equal(await fs.readFile(answer.backup,'utf8'),'PARTIAL');
  });
  assert.equal(commits,2);assert.equal(await f.text(),'SECOND');assert.deepEqual((await backups(f)).sort(),[originalText,'PARTIAL'].sort());
});

test('a queued write revalidates its workspace after waiting',async t=>{
  const f=await fixture(t),other=path.join(f.root,'other');await fs.mkdir(other);
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),firstEntered=new Promise(resolve=>{entered=resolve;});let commits=0;
  await patchFs(t,'writeFile',native=>async function(file,...args){if(String(file)===f.file&&++commits===1){entered();await gate;}return native(file,...args);},async()=>{
    const first=f.write('FIRST');await firstEntered;const second=f.write('SECOND');second.catch(()=>{});
    await new Promise(resolve=>setImmediate(resolve));f.settings.workspace=other;release();await first;await assert.rejects(second,/changed/);
  });
  assert.equal(commits,1);assert.equal(await f.text(),'FIRST');
});


test('an empty original produces a complete empty backup',async t=>{
  const f=await fixture(t);await fs.writeFile(f.file,'');const result=await f.write();
  assert.equal((await fs.stat(result.backup)).size,0);assert.equal(await f.text(),nextText);
});

for(const code of ['ENOSPC','EACCES']){
  test('exclusive backup open failure with '+code+' never changes the destination',async t=>{
    const f=await fixture(t);let attempts=0;
    const failure=Object.assign(Error('SYNTHETIC_BACKUP_OPEN_FAILURE'),{code});
    await patchFs(t,'open',native=>async function(file,...args){if(String(file).endsWith('.bak.partial')){attempts++;throw failure;}return native(file,...args);},()=>assert.rejects(f.write(),error=>error===failure));
    assert.equal(attempts,1);assert.equal(await f.text(),originalText);assert.deepEqual(await f.backupNames(),[]);
  });
}

test('an exclusive backup name collision preserves the file this operation did not create',async t=>{
  const f=await fixture(t);let created;
  await patchFs(t,'open',native=>async function(file,...args){if(String(file).endsWith('.bak.partial')&&!created){created=String(file);await fs.writeFile(file,'PREEXISTING_SCRATCH');}return native(file,...args);},()=>assert.rejects(f.write(),{code:'EEXIST'}));
  assert.equal(await f.text(),originalText);assert.equal(await fs.readFile(created,'utf8'),'PREEXISTING_SCRATCH');
});

test('failed partial-backup cleanup is reported without presenting it as a usable original',async t=>{
  const f=await fixture(t),failure=Object.assign(Error('SYNTHETIC_BACKUP_WRITE_FAILURE'),{code:'ENOSPC'});let partial;
  await patchFs(t,'rm',native=>async function(file,...args){if(String(file).endsWith('.bak.partial')){partial=String(file);throw Object.assign(Error('SYNTHETIC_CLEANUP_FAILURE'),{code:'EACCES'});}return native(file,...args);},()=>patchHandle(t,f,'backup',handle=>{const write=handle.write.bind(handle);handle.write=async(...args)=>{await write(args[0],args[1],1,args[3]);throw failure;};},()=>assert.rejects(f.write(),error=>{assert.equal(error,failure);assert.equal(error.code,'ENOSPC');assert.equal(error.backup,undefined);assert.match(error.message,/incomplete backup/);assert.match(error.message,/Do not use it for recovery/);return true;})));
  assert.equal(await f.text(),originalText);assert.equal(failure.incompleteBackup,partial);assert.ok(failure.message.includes(partial));
  assert.equal((await fs.stat(partial)).size,1);assert.deepEqual(await backups(f),[]);
});

test('a denied call never waits for a different write or creates a recovery artifact',async t=>{
  const f=await fixture(t);let approvals=0;f.approve(async()=>{approvals++;return false;});
  await assert.rejects(f.write(),/declined/);assert.equal(approvals,1);assert.equal(await f.text(),originalText);assert.deepEqual(await f.backupNames(),[]);
});


for(const kind of ['same-inode edit','same-name replacement']){
  test('equal-byte-length '+kind+' after backup rejects before overwrite',async t=>{
    const f=await fixture(t),replacement='x'.repeat(Buffer.byteLength(originalText));let changed=false;
    await patchFs(t,'rename',native=>async function(...args){const result=await native(...args);if(!changed){changed=true;if(kind==='same-name replacement')await fs.rename(f.file,path.join(f.workspace,'retained.txt'));await fs.writeFile(f.file,replacement);}return result;},()=>assert.rejects(f.write(),/changed/));
    assert.equal(changed,true);assert.equal((await fs.stat(f.file)).size,Buffer.byteLength(originalText));assert.equal(await f.text(),replacement);assert.deepEqual(await backups(f),[originalText]);
  });
}


test('one waiting canonical-name writer does not run early or block an unrelated file',async t=>{
  const f=await fixture(t),events=[];let release,entered;
  const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
  const first=withWorkspaceWrite(f.file,async()=>{events.push('first');entered();await gate;events.push('first finished');});
  await started;
  const second=withWorkspaceWrite(f.file,async()=>{events.push('second');});
  try{
    await withWorkspaceWrite(path.join(f.workspace,'independent.txt'),async()=>{events.push('independent');});
    assert.deepEqual(events,['first','independent']);
  }finally{release();await Promise.all([first,second]);}
  assert.deepEqual(events,['first','independent','first finished','second']);
});
