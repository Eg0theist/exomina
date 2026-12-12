import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';

const unpack=result=>JSON.parse(result.content[0].text);
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){
  const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-file-identity-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace'),other=path.join(root,'other');
  const left=path.join(workspace,'left'),right=path.join(workspace,'right'),alias=path.join(workspace,'choice');
  for(const dir of [dataDir,workspace,other,left,right])await fs.mkdir(dir);
  await fs.writeFile(path.join(left,'note.txt'),'SYNTHETIC_LEFT');
  await fs.writeFile(path.join(right,'note.txt'),'SYNTHETIC_RIGHT');
  await fs.writeFile(path.join(left,'left-only.txt'),'LEFT');
  await fs.writeFile(path.join(right,'right-only.txt'),'RIGHT');
  await fs.symlink(left,alias,linkType);
  const settings={workspace};let approve=async()=>true;
  const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:request=>approve(request)});
  const changeLink=async(link,target)=>{await fs.rm(link);await fs.symlink(target,link,linkType);};
  const bytes=async()=>({left:await fs.readFile(path.join(left,'note.txt'),'utf8'),right:await fs.readFile(path.join(right,'note.txt'),'utf8')});
  return {root,dataDir,workspace,other,left,right,alias,settings,tools,changeLink,bytes,approve(fn){approve=fn;}};
}

async function patchFs(t,method,replace,work){
  const original=fs[method];t.mock.method(fs,method,replace(original));syncBuiltinESMExports();
  try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}

for(const boundary of ['disk check','destination stat','backup directory','backup publication','destination directory']){
  test('write rejects a link redirected during '+boundary+' and preserves both files',async t=>{
    const f=await fixture(t),before=await f.bytes(),backups=path.join(f.dataDir,'file-backups');let changed=0;
    const method={'disk check':'statfs','destination stat':'stat','backup directory':'mkdir','backup publication':'rename','destination directory':'mkdir'}[boundary];
    await patchFs(t,method,original=>async function(file,...rest){
      const result=await original(file,...rest),location=String(file);
      const hit=boundary==='disk check'||boundary==='backup publication'||boundary==='destination stat'&&path.basename(location)==='note.txt'||boundary==='backup directory'&&location===backups||boundary==='destination directory'&&location!==backups;
      if(hit&&!changed++){await f.changeLink(f.alias,f.right);}
      return result;
    },()=>assert.rejects(f.tools.call('workspace_write',{path:'choice/note.txt',text:'SYNTHETIC_CHANGED'},'synthetic'),/changed/i));
    assert.ok(changed,'the intended production filesystem boundary was reached');assert.deepEqual(await f.bytes(),before);
    if(boundary==='backup publication'){
      const names=await fs.readdir(backups);assert.equal(names.length,1);
      assert.equal(await fs.readFile(path.join(backups,names[0]),'utf8'),'SYNTHETIC_LEFT','an already-created backup remains useful');
    }
    const next=unpack(await f.tools.call('workspace_write',{path:'choice/note.txt',text:'EXPLICIT_LATER'},'synthetic'));
    assert.equal(await fs.readFile(next.backup,'utf8'),'SYNTHETIC_RIGHT');
    assert.equal((await f.bytes()).right,'EXPLICIT_LATER','only a fresh explicit call uses the changed link');
  });
}

test('read rejects a link redirected while its size is checked',async t=>{
  const f=await fixture(t);let changed=false;
  await patchFs(t,'stat',original=>async function(file,...rest){const result=await original(file,...rest);if(path.basename(String(file))==='note.txt'&&!changed){changed=true;await f.changeLink(f.alias,f.right);}return result;},()=>assert.rejects(f.tools.call('workspace_read',{path:'choice/note.txt'},'synthetic'),/changed/i));
  assert.equal(changed,true);
});

for(const method of ['workspace_list','workspace_write']){
  test(method+' uses the captured canonical destination if the lexical link changes at final IO',async t=>{
    const f=await fixture(t);let changed=false;
    const nativeMethod={workspace_list:'readdir',workspace_write:'writeFile'}[method];
    const result=await patchFs(t,nativeMethod,original=>async function(file,...rest){
      if(!changed){changed=true;await f.changeLink(f.alias,f.right);}return original(file,...rest);
    },()=>f.tools.call(method,{path:method==='workspace_list'?'choice':'choice/note.txt',text:'APPROVED_BYTES'},'synthetic'));
    assert.equal(changed,true);
    if(method==='workspace_list')assert.deepEqual(unpack(result).map(entry=>entry.name).sort(),['left-only.txt','note.txt']);
    else assert.deepEqual(await f.bytes(),{left:'APPROVED_BYTES',right:'SYNTHETIC_RIGHT'});
  });
}

for(const method of ['workspace_list','workspace_read','workspace_write']){
  test(method+' denial creates no backup or destination directory',async t=>{
    const f=await fixture(t),before=await f.bytes();let approvals=0;
    f.approve(async()=>{approvals++;return false;});
    await assert.rejects(f.tools.call(method,{path:method==='workspace_list'?'choice':'choice/note.txt',text:'DENIED'},'synthetic'),/declined/);
    assert.equal(approvals,1);assert.deepEqual(await f.bytes(),before);
    await assert.rejects(fs.stat(path.join(f.dataDir,'file-backups')),{code:'ENOENT'});
  });
}

test('stable linked listing, Unicode reading and writing retain their usual results and exact backups',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.left,'note.txt'),'Grüße 世界');
  assert.deepEqual(unpack(await f.tools.call('workspace_list',{path:'choice'},'synthetic')).map(entry=>entry.name).sort(),['left-only.txt','note.txt']);
  const read=unpack(await f.tools.call('workspace_read',{path:'choice/note.txt',offset:0,limit:5},'synthetic'));
  assert.match(read.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(read,{path:'choice/note.txt',sha256:read.sha256,text:'Grüße',totalCharacters:8,nextOffset:5});
  const write=unpack(await f.tools.call('workspace_write',{path:'choice/note.txt',text:'日本語 🧪'},'synthetic'));
  assert.equal(write.written,'choice/note.txt');assert.equal(write.bytes,Buffer.byteLength('日本語 🧪'));
  assert.equal(await fs.readFile(write.backup,'utf8'),'Grüße 世界');assert.equal((await f.bytes()).left,'日本語 🧪');
  assert.equal((await fs.lstat(f.alias)).isSymbolicLink(),true,'writing preserves the link');
  assert.equal(await f.tools.target('choice/note.txt'),path.join(f.workspace,'choice','note.txt'),'public target keeps its lexical return contract');
});

test('new nested writes through a stable in-root link project to the intended canonical parent',async t=>{
  const f=await fixture(t),request={path:'choice/new/deep/世界.txt',text:'NEW_BYTES'};
  const answer=unpack(await f.tools.call('workspace_write',request,'synthetic'));
  assert.deepEqual(answer,{written:request.path,bytes:9,backup:null});
  assert.equal(await fs.readFile(path.join(f.left,'new/deep/世界.txt'),'utf8'),'NEW_BYTES');
  await assert.rejects(fs.stat(path.join(f.right,'new')),{code:'ENOENT'});
});

test('denying a new nested write leaves the missing parent missing',async t=>{
  const f=await fixture(t);f.approve(async()=>false);
  await assert.rejects(f.tools.call('workspace_write',{path:'choice/new/deep.txt',text:'DENIED'},'synthetic'),/declined/);
  await assert.rejects(fs.stat(path.join(f.left,'new')),{code:'ENOENT'});
});

for(const method of ['workspace_read','workspace_write']){
  test(method+' snapshots request fields before asynchronous preparation or approval',async t=>{
    const f=await fixture(t),args={path:'choice/note.txt',text:'APPROVED_TEXT',offset:1,limit:4};let asked;
    f.approve(async request=>{asked=request;args.path='right/note.txt';args.text='MUTATED_TEXT';args.offset=0;args.limit=100;return true;});
    const result=unpack(await f.tools.call(method,args,'synthetic'));
    assert.ok(asked.detail.includes(path.join(f.workspace,'choice','note.txt')));
    if(method==='workspace_read'){assert.match(result.sha256,/^[a-f0-9]{64}$/);assert.deepEqual(result,{path:'choice/note.txt',sha256:result.sha256,text:'YNTH',totalCharacters:14,nextOffset:5});}
    else {assert.equal(result.written,'choice/note.txt');assert.equal(await fs.readFile(result.backup,'utf8'),'SYNTHETIC_LEFT');assert.deepEqual(await f.bytes(),{left:'APPROVED_TEXT',right:'SYNTHETIC_RIGHT'});}
  });
}

test('ordinary same-path content edits during approval remain valid',async t=>{
  const f=await fixture(t);f.approve(async()=>{await fs.writeFile(path.join(f.left,'note.txt'),'NEWER_CONTENT');return true;});
  assert.equal(unpack(await f.tools.call('workspace_read',{path:'choice/note.txt'},'synthetic')).text,'NEWER_CONTENT');
  const result=unpack(await f.tools.call('workspace_write',{path:'choice/note.txt',text:'REQUESTED_CONTENT'},'synthetic'));
  assert.equal(await fs.readFile(result.backup,'utf8'),'NEWER_CONTENT');assert.equal((await f.bytes()).left,'REQUESTED_CONTENT');
});

for(const requested of ['dangling','dangling/nested/new.txt','left/note.txt/nested.txt']){
  test('an unresolved link or non-directory component is not a new write directory: '+requested,async t=>{
    const f=await fixture(t),dangling=path.join(f.workspace,'dangling');await fs.symlink(path.join(f.other,'missing'),dangling,linkType);let approvals=0;
    f.approve(async()=>{approvals++;return true;});
    await assert.rejects(f.tools.call('workspace_write',{path:requested,text:'REJECTED'},'synthetic'));
    assert.equal(approvals,0);await assert.rejects(fs.stat(path.join(f.other,'missing')),{code:'ENOENT'});
    assert.equal((await f.bytes()).left,'SYNTHETIC_LEFT');
  });
}

test('real asynchronous workspace contexts keep concurrent actions on their own roots',async t=>{
  const f=await fixture(t),context=new AsyncLocalStorage(),approvals=new Map();
  f.tools.getSettings=()=>({workspace:context.getStore()?.workspace||f.settings.workspace});
  f.approve(request=>new Promise(resolve=>approvals.set(request.conversationId,resolve)));
  const first=context.run({workspace:f.left},()=>f.tools.call('workspace_read',{path:'note.txt'},'left'));
  const second=context.run({workspace:f.right},()=>f.tools.call('workspace_read',{path:'note.txt'},'right'));
  first.catch(()=>{});second.catch(()=>{});
  try{
    const deadline=performance.now()+5000;
    while(approvals.size<2){assert.ok(performance.now()<deadline,'both requests reach approval within five seconds');await new Promise(resolve=>setImmediate(resolve));}
    f.settings.workspace=f.other;approvals.get('right')(true);approvals.get('left')(true);
    assert.equal(unpack(await first).text,'SYNTHETIC_LEFT');assert.equal(unpack(await second).text,'SYNTHETIC_RIGHT');
  }finally{for(const answer of approvals.values())answer(false);await Promise.allSettled([first,second]);}
});

for(const code of ['ENOENT','EIO']){
  for(const boundary of ['rename','mkdir']){
    test('backup '+boundary+' failure with '+code+' cannot overwrite the destination or report a nonexistent backup',async t=>{
      const f=await fixture(t),before=await f.bytes(),failure=Object.assign(Error('Synthetic backup failure'),{code});let failures=0;
      await patchFs(t,boundary,original=>async function(file,...rest){
        if(boundary==='rename'||String(file)===path.join(f.dataDir,'file-backups')){failures++;throw failure;}return original(file,...rest);
      },()=>assert.rejects(f.tools.call('workspace_write',{path:'choice/note.txt',text:'REJECTED'},'synthetic'),error=>error===failure));
      assert.equal(failures,1,'the failure is not automatically retried');assert.deepEqual(await f.bytes(),before);
      const next=unpack(await f.tools.call('workspace_write',{path:'choice/note.txt',text:'EXPLICIT_RETRY'},'synthetic'));
      assert.equal(await fs.readFile(next.backup,'utf8'),'SYNTHETIC_LEFT');assert.equal((await f.bytes()).left,'EXPLICIT_RETRY');
    });
  }
}

test('a destination stat failure other than ENOENT rejects before backup or overwrite',async t=>{
  const f=await fixture(t),before=await f.bytes(),failure=Object.assign(Error('Synthetic stat failure'),{code:'EIO'});let approvals=0;
  f.approve(async()=>{approvals++;return true;});
  await patchFs(t,'stat',original=>async function(file,...rest){if(path.basename(String(file))==='note.txt')throw failure;return original(file,...rest);},()=>assert.rejects(f.tools.call('workspace_write',{path:'choice/note.txt',text:'REJECTED'},'synthetic'),error=>error===failure));
  assert.equal(approvals,1);assert.deepEqual(await f.bytes(),before);await assert.rejects(fs.stat(path.join(f.dataDir,'file-backups')),{code:'ENOENT'});
});

test('a projected missing destination cannot follow a redirected link after approval',async t=>{
  const f=await fixture(t);f.approve(async()=>{await f.changeLink(f.alias,f.right);return true;});
  await assert.rejects(f.tools.call('workspace_write',{path:'choice/new/deep.txt',text:'REJECTED'},'synthetic'),/changed/i);
  for(const folder of [f.left,f.right])await assert.rejects(fs.stat(path.join(folder,'new')),{code:'ENOENT'});
});

test('a newly created parent redirected to another in-root folder rejects before writing',async t=>{
  const f=await fixture(t),newParent=path.join(f.left,'new');let redirected=false;
  await patchFs(t,'mkdir',original=>async function(file,...rest){
    const result=await original(file,...rest);
    if(String(file)===newParent&&!redirected){redirected=true;await fs.rmdir(newParent);await fs.symlink(f.right,newParent,linkType);}
    return result;
  },()=>assert.rejects(f.tools.call('workspace_write',{path:'choice/new/payload.txt',text:'REJECTED'},'synthetic'),/changed/i));
  assert.equal(redirected,true);await assert.rejects(fs.stat(path.join(f.right,'payload.txt')),{code:'ENOENT'});
});

test('a workspace that changes during initial resolution rejects before approval',async t=>{
  const f=await fixture(t);let changed=false,approvals=0;f.approve(async()=>{approvals++;return true;});
  await patchFs(t,'realpath',original=>async function(file,...rest){
    const result=await original(file,...rest);if(String(file)===f.workspace&&!changed){changed=true;f.settings.workspace=f.other;}return result;
  },()=>assert.rejects(f.tools.call('workspace_list',{path:'.'},'synthetic'),/changed/i));
  assert.equal(changed,true);assert.equal(approvals,0);
});

for(const destination of ['private','outside']){
  for(const method of ['workspace_list','workspace_read','workspace_write']){
    test(method+' rejects approval-time link redirection to '+destination+' paths',async t=>{
      const f=await fixture(t),before=await f.bytes();let approvals=0;
      if(destination==='private')f.tools.privateDirs=[f.right];
      await fs.writeFile(path.join(f.other,'note.txt'),'OUTSIDE_KEEP');
      f.approve(async()=>{approvals++;await f.changeLink(f.alias,destination==='private'?f.right:f.other);return true;});
      await assert.rejects(f.tools.call(method,{path:method==='workspace_list'?'choice':'choice/note.txt',text:'REJECTED'},'synthetic'),/account stores|outside.*workspace/i);
      assert.equal(approvals,1);assert.deepEqual(await f.bytes(),before);assert.equal(await fs.readFile(path.join(f.other,'note.txt'),'utf8'),'OUTSIDE_KEEP');
    });
  }
}

test('binary reads and over-limit writes preserve the existing limits',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.left,'note.txt'),'binary\0bytes');
  await assert.rejects(f.tools.call('workspace_read',{path:'choice/note.txt'},'synthetic'),/binary/);
  let approvals=0;f.approve(async()=>{approvals++;return true;});
  await assert.rejects(f.tools.call('workspace_write',{path:'choice/note.txt',text:'x'.repeat(1024*1024+1)},'synthetic'),/1 MiB/);
  assert.equal(approvals,0);assert.equal((await f.bytes()).left,'binary\0bytes');
});

for(const method of ['workspace_list','workspace_read','workspace_write']){
  test(method+' rejects a linked target changed inside the same workspace during approval',async t=>{
    const f=await fixture(t),before=await f.bytes();
    f.approve(async()=>{await f.changeLink(f.alias,f.right);return true;});
    const args={path:method==='workspace_list'?'choice':'choice/note.txt',...(method==='workspace_write'?{text:'SYNTHETIC_CHANGED'}:{})};
    let error,result;try{result=unpack(await f.tools.call(method,args,'synthetic'));}catch(value){error=value;}
    const after=await f.bytes();t.diagnostic(JSON.stringify({method,rejected:!!error,result,bytes:after}));
    assert.ok(error,'a changed target must reject instead of using the earlier approval');
    assert.match(error.message,/changed|choose.*again|retry/i);
    assert.deepEqual(after,before,'neither target is modified');
  });
}

for(const method of ['workspace_list','workspace_read','workspace_write']){
  test(method+' rejects a workspace alias redirected during approval',async t=>{
    const f=await fixture(t),link=path.join(f.root,'selected');
    await fs.symlink(f.left,link,linkType);f.settings.workspace=link;const before=await f.bytes();
    f.approve(async()=>{await f.changeLink(link,f.right);return true;});
    let error,result;try{result=unpack(await f.tools.call(method,{path:method==='workspace_list'?'.':'note.txt',text:'SYNTHETIC_CHANGED'},'synthetic'));}catch(value){error=value;}
    const after=await f.bytes();t.diagnostic(JSON.stringify({method,workspaceAlias:true,rejected:!!error,result,bytes:after}));
    assert.ok(error,'a redirected workspace must reject');assert.match(error.message,/changed|choose.*again|retry/i);
    assert.deepEqual(after,before);
  });
}
