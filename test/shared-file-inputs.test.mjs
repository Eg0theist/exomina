import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {readWorkspaceInput,createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';
import {MAX_ASSET_BYTES,validateImageAsset} from '../desktop/assets.mjs';
import {readProjectContext} from '../desktop/project-context.mjs';
import {readHelperImages} from '../desktop/helper-images.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lscAAAAASUVORK5CYII=','base64');
function imageBytes(label){
 const data=Buffer.from('Synthetic\0'+label),body=Buffer.concat([Buffer.from('tEXt'),data]),chunk=Buffer.alloc(data.length+12);chunk.writeUInt32BE(data.length);body.copy(chunk,4);
 let crc=0xffffffff;for(const byte of body){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}chunk.writeUInt32BE((crc^0xffffffff)>>>0,chunk.length-4);
 return Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
}
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-shared-input-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace'),outside=path.join(root,'outside'),left=path.join(workspace,'left'),right=path.join(workspace,'right'),alias=path.join(workspace,'choice');
 for(const dir of [dataDir,workspace,outside,left,right])await fs.mkdir(dir);
 for(const [dir,text] of [[left,'INTENDED_TEXT'],[right,'SUBSTITUTED_TEXT'],[outside,'OUTSIDE_TEXT'],[dataDir,'PRIVATE_SYNTHETIC']]){await fs.writeFile(path.join(dir,'note.txt'),text);await fs.writeFile(path.join(dir,'icon.png'),imageBytes(text));}
 await fs.symlink(left,alias,linkType);
 const settings={workspace},tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>{throw Error('Input preparation must not invoke an extra workspace tool approval.');}});
 const changeLink=async target=>{await fs.rm(alias);await fs.symlink(target,alias,linkType);};
 const resolveTarget=value=>tools.fileTarget(value);
 return {root,dataDir,workspace,outside,left,right,alias,settings,tools,changeLink,resolveTarget};
}
async function patchFs(t,method,replace,work){
 const original=fs[method];t.mock.method(fs,method,replace(original));syncBuiltinESMExports();
 try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
const project={name:'Synthetic project',instructions:'Synthetic instructions',files:['choice/note.txt']};

test('project input never includes bytes substituted after target validation',async t=>{
 const f=await fixture(t);let changed=false;
 const context=await patchFs(t,'stat',original=>async function(file,...rest){
  const result=await original(file,...rest);if(path.basename(String(file))==='note.txt'&&!changed){changed=true;await f.changeLink(f.outside);}return result;
 },()=>readProjectContext(project,{resolveTarget:f.resolveTarget}));
 assert.equal(changed,true,'the production metadata boundary was reached');
 assert.doesNotMatch(context,/OUTSIDE_TEXT/,'outside bytes must not enter shared context');
 assert.match(context,/INTENDED_TEXT|Shared project file unavailable/);
});

test('helper input rejects a different target opened after validation',async t=>{
 const f=await fixture(t);let changed=false;
 await patchFs(t,'open',original=>async function(file,...rest){
  if(path.basename(String(file))==='icon.png'&&!changed){changed=true;await f.changeLink(f.right);}return original(file,...rest);
 },()=>assert.rejects(readHelperImages({image_paths:['choice/icon.png']},{resolveTarget:f.resolveTarget}),/changed/i));
 assert.equal(changed,true,'the production open boundary was reached');
});

test('stable linked project text preserves instructions, order, Unicode and path-only references',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.left,'note.txt'),'Grüße 世界 🧪');await fs.writeFile(path.join(f.left,'drawing.bin'),'BINARY');
 const context=await readProjectContext({...project,files:['choice/note.txt','choice/drawing.bin','missing.txt','left/note.txt']},{resolveTarget:f.resolveTarget});
 assert.match(context,/User project: Synthetic project\nProject instructions \(apply alongside the current request\):\nSynthetic instructions/);
 const lines=context.split('\n'),entries=lines.filter(line=>line.startsWith('Shared project file (')).map(line=>JSON.parse(line.slice(line.indexOf('{'))));
 assert.deepEqual(entries,[{path:path.join(f.alias,'note.txt'),text:'Grüße 世界 🧪'},{path:path.join(f.alias,'drawing.bin'),textOmitted:'unsupported-format'},{path:path.join(f.left,'note.txt'),text:'Grüße 世界 🧪'}]);
 assert.ok(lines.findIndex(line=>line.startsWith('Shared project file unavailable: missing.txt'))<lines.findLastIndex(line=>line.startsWith('Shared project file (')));
 assert.doesNotMatch(context,/BINARY/);
});

test('project text keeps independent byte and character budgets without opening references',async t=>{
 const f=await fixture(t),exact='é'.repeat(128*1024),overflow='x'.repeat(256*1024+1);
 await fs.writeFile(path.join(f.left,'exact.txt'),exact);await fs.writeFile(path.join(f.left,'oversize.txt'),overflow);await fs.writeFile(path.join(f.left,'nontext.bin'),'NOT_TEXT');
 const opened=[];
 const context=await patchFs(t,'open',original=>async(file,...rest)=>{opened.push(path.basename(String(file)));return original(file,...rest);},()=>readProjectContext({...project,files:['left/exact.txt','left/oversize.txt','left/nontext.bin','left/note.txt']},{resolveTarget:f.resolveTarget}));
 const entries=context.split('\n').filter(line=>line.startsWith('Shared project file (')).map(line=>JSON.parse(line.slice(line.indexOf('{'))));
 assert.equal(Buffer.byteLength(exact),256*1024);assert.equal(entries[0].text,'é'.repeat(90000));
 assert.equal(entries[0].truncated,true);
 assert.deepEqual(entries.slice(1),['oversize.txt','nontext.bin','note.txt'].map((name,index)=>({path:path.join(f.left,name),textOmitted:index===1?'unsupported-format':'context-budget'})));
 assert.deepEqual(opened,['exact.txt']);
});

test('project file list and instructions are captured before asynchronous preparation',async t=>{
 const f=await fixture(t),input={...project,files:['left/note.txt']};let calls=0;
 const context=await readProjectContext(input,{resolveTarget:async value=>{if(!calls++){input.name='Changed name';input.instructions='Changed instructions';input.files.push('right/note.txt');}return f.resolveTarget(value);}});
 assert.match(context,/Synthetic project/);assert.match(context,/Synthetic instructions/);assert.doesNotMatch(context,/Changed|SUBSTITUTED/);
 assert.equal(context.split('Shared project file (').length-1,1);
});

test('no project needs no filesystem access and a bad shared file does not hide later valid files',async t=>{
 assert.equal(await readProjectContext(null,{resolveTarget:()=>{throw Error('Unexpected resolution');}}),'');
 const f=await fixture(t),context=await readProjectContext({...project,files:['left','missing.txt','left/note.txt']},{resolveTarget:f.resolveTarget});
 assert.match(context,/unavailable: left .*regular workspace file/);assert.match(context,/unavailable: missing.txt/);assert.match(context,/INTENDED_TEXT/);
});

test('stable helper image links preserve exact bytes and validated metadata',async t=>{
 const f=await fixture(t),images=await readHelperImages({image_paths:['choice/icon.png']},{resolveTarget:f.resolveTarget}),bytes=imageBytes('INTENDED_TEXT');
 assert.deepEqual(images,[{...validateImageAsset(bytes).metadata,dataBase64:bytes.toString('base64')}]);
});

for(const kind of ['project','helper'])for(const destination of ['right','outside','dataDir'])test(kind+' rejects a junction changed after open to '+destination,async t=>{
 const f=await fixture(t);let changed=false,reads=0,closed=0;
 const read=()=>kind==='project'?readProjectContext(project,{resolveTarget:f.resolveTarget}):readHelperImages({image_paths:['choice/icon.png']},{resolveTarget:f.resolveTarget});
 const work=()=>kind==='project'?read().then(context=>{assert.match(context,/Shared project file unavailable/);assert.doesNotMatch(context,/INTENDED_TEXT|SUBSTITUTED_TEXT|OUTSIDE_TEXT/);}):assert.rejects(read(),/changed|outside|account stores/i);
 await patchFs(t,'open',original=>async(file,...rest)=>{
  const handle=await original(file,...rest);if(!changed){changed=true;await f.changeLink(f[destination]);}
  return {stat:handle.stat.bind(handle),read:async(...args)=>{reads++;return handle.read(...args);},close:async()=>{closed++;await handle.close();}};
 },work);
 assert.equal(changed,true);assert.equal(reads,0,'validation precedes content IO');assert.equal(closed,1);
});

for(const kind of ['project','helper'])for(const destination of ['right','outside'])test(kind+' discards a completed read if its junction changed during IO to '+destination,async t=>{
 const f=await fixture(t);let changed=false,closed=0;
 await patchFs(t,'open',original=>async(file,...rest)=>{
  const handle=await original(file,...rest);
  return {stat:handle.stat.bind(handle),read:async(...args)=>{const result=await handle.read(...args);if(!changed){changed=true;await f.changeLink(f[destination]);}return result;},close:async()=>{closed++;await handle.close();}};
 },()=>kind==='project'?readProjectContext(project,{resolveTarget:f.resolveTarget}).then(context=>{assert.match(context,/unavailable/);assert.doesNotMatch(context,/INTENDED_TEXT|SUBSTITUTED_TEXT|OUTSIDE_TEXT/);}):assert.rejects(readHelperImages({image_paths:['choice/icon.png']},{resolveTarget:f.resolveTarget}),/changed|outside/i));
 assert.equal(changed,true);assert.equal(closed,1);
});

for(const kind of ['project','helper'])test(kind+' rejects ordinary final-file replacement before open',async t=>{
 const f=await fixture(t),name=kind==='project'?'note.txt':'icon.png';let changed=false;
 await patchFs(t,'open',original=>async(file,...rest)=>{
  if(!changed){changed=true;await fs.rename(path.join(f.left,name),path.join(f.left,name+'.old'));await fs.copyFile(path.join(f.right,name),path.join(f.left,name));}return original(file,...rest);
 },()=>kind==='project'?readProjectContext(project,{resolveTarget:f.resolveTarget}).then(context=>{assert.match(context,/changed/);assert.doesNotMatch(context,/SUBSTITUTED_TEXT/);}):assert.rejects(readHelperImages({image_paths:['choice/icon.png']},{resolveTarget:f.resolveTarget}),/changed/));
 assert.equal(changed,true);
});

for(const at of ['metadata','open','read'])test('workspace change at '+at+' never supplies prepared project bytes',async t=>{
 const f=await fixture(t);let changed=false;
 const change=()=>{if(!changed){changed=true;f.settings.workspace=f.right;}};
 const method=at==='metadata'?'stat':'open';
 await patchFs(t,method,original=>async(file,...rest)=>{
  const result=await original(file,...rest);
  if(at==='metadata'&&path.basename(String(file))==='note.txt')change();
  if(method==='open'){
   if(at==='open')change();
   return {stat:result.stat.bind(result),close:result.close.bind(result),read:async(...args)=>{const value=await result.read(...args);change();return value;}};
  }return result;
 },()=>readProjectContext(project,{resolveTarget:f.resolveTarget}).then(context=>{assert.match(context,/unavailable/);assert.doesNotMatch(context,/INTENDED_TEXT|SUBSTITUTED_TEXT/);}));
 assert.equal(changed,true);
});

for(const mode of ['short reads','premature EOF','read error','growth','same-size edit'])test('bounded workspace reader handles '+mode+' and closes its handle',async t=>{
 const f=await fixture(t);let reads=0,closed=0;
 await patchFs(t,'open',original=>async(file,...rest)=>{
  const handle=await original(file,...rest);
  return {stat:handle.stat.bind(handle),read:async(buffer,offset,length,position)=>{
   reads++;
   if(mode==='premature EOF'&&reads>1)return {bytesRead:0};
   if(mode==='read error')throw Error('Synthetic IO error');
   const result=await handle.read(buffer,offset,Math.min(length,3),position);
   if(reads===1&&mode==='growth')await fs.appendFile(path.join(f.left,'note.txt'),'ADDED');
   if(reads===1&&mode==='same-size edit')await fs.writeFile(path.join(f.left,'note.txt'),'X'.repeat('INTENDED_TEXT'.length));
   return result;
  },close:async()=>{closed++;await handle.close();}};
 },async()=>{
  const work=readWorkspaceInput('choice/note.txt',{resolveTarget:f.resolveTarget,maxBytes:256*1024});
  if(mode==='short reads')assert.equal((await work).bytes.toString(),'INTENDED_TEXT');
  else await assert.rejects(work,mode==='read error'?/Synthetic IO error/:/changed/);
 });
 assert.equal(closed,1);assert.ok(reads>0);
});

test('helper limits include existing chat assets and reject oversized workspace files before open',async t=>{
 const f=await fixture(t),bytes=imageBytes('INTENDED_TEXT');let opened=0;
 const asset={mimeType:'image/png',bytes:MAX_ASSET_BYTES-bytes.length,dataBase64:'synthetic-accounted-asset'};
 await patchFs(t,'open',original=>async(...args)=>{opened++;return original(...args);},async()=>{
  const images=await readHelperImages({image_ids:['a'],image_paths:['left/icon.png']},{assets:{get:async()=>asset},canReadAsset:()=>true,resolveTarget:f.resolveTarget});
  assert.equal(images.reduce((sum,image)=>sum+image.bytes,0),MAX_ASSET_BYTES);assert.equal(opened,1);
  await assert.rejects(readHelperImages({image_ids:['a'],image_paths:['left/icon.png']},{assets:{get:async()=>({...asset,bytes:asset.bytes+1})},canReadAsset:()=>true,resolveTarget:f.resolveTarget}),/byte limit/);
  assert.equal(opened,1,'oversize rejection happens before open');
 });
});

test('private inputs are excluded for both consumers before content IO',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.dataDir,'note.txt'),'PRIVATE_SYNTHETIC');await fs.symlink(f.dataDir,path.join(f.workspace,'private'),linkType);let opened=0;
 await patchFs(t,'open',original=>async(...args)=>{opened++;return original(...args);},async()=>{
  const context=await readProjectContext({...project,files:['private/note.txt']},{resolveTarget:f.resolveTarget});assert.match(context,/unavailable/);assert.doesNotMatch(context,/PRIVATE_SYNTHETIC/);
  await assert.rejects(readHelperImages({image_paths:['private/note.txt']},{resolveTarget:f.resolveTarget}),/outside|account stores/);
 });assert.equal(opened,0);
});

test('scoped concurrent reads ignore UI workspace focus but reject a changed initiating chat folder',{timeout:10000},async t=>{
 const f=await fixture(t),context=new AsyncLocalStorage(),settings={workspace:f.outside};
 const tools=new WorkspaceTools({dataDir:f.dataDir,getSettings:()=>({workspace:context.getStore()?.workspace||settings.workspace})});
 let chatWorkspace=f.left;const make=workspace=>createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>workspace===f.left?chatWorkspace:workspace,run:operation=>context.run({workspace},operation)});
 const left=make(f.left),right=make(f.right);let release,opened;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>opened=resolve);t.after(()=>release());
 await patchFs(t,'open',original=>async(file,...rest)=>{const handle=await original(file,...rest);if(String(file)===path.join(f.left,'note.txt')){opened();await gate;}return handle;},async()=>{
  const pending=readWorkspaceInput('note.txt',{resolveTarget:left,maxBytes:100});await ready;
  settings.workspace=f.dataDir;
  assert.equal((await readWorkspaceInput('note.txt',{resolveTarget:right,maxBytes:100})).bytes.toString(),'SUBSTITUTED_TEXT');
  release();assert.equal((await pending).bytes.toString(),'INTENDED_TEXT');
 });
 chatWorkspace=f.right;await assert.rejects(readWorkspaceInput('note.txt',{resolveTarget:left,maxBytes:100}),/changed/);
});

for(const kind of ['project','helper'])test(kind+' detects a configured workspace junction redirected after validation',async t=>{
 const f=await fixture(t),workspaceAlias=path.join(f.root,'workspace-choice');await fs.symlink(f.left,workspaceAlias,linkType);f.settings.workspace=workspaceAlias;let redirected=false;
 await patchFs(t,'stat',original=>async(file,...rest)=>{
  const result=await original(file,...rest);if(!redirected&&String(file).startsWith(f.left)){redirected=true;await fs.rm(workspaceAlias);await fs.symlink(f.right,workspaceAlias,linkType);}return result;
 },()=>kind==='project'?readProjectContext({...project,files:['note.txt']},{resolveTarget:f.resolveTarget}).then(context=>{assert.match(context,/unavailable/);assert.doesNotMatch(context,/INTENDED_TEXT|SUBSTITUTED_TEXT/);}):assert.rejects(readHelperImages({image_paths:['icon.png']},{resolveTarget:f.resolveTarget}),/changed/));
 assert.equal(redirected,true);
});

test('workspace reader enforces exact byte bounds and ignores access-time changes',async t=>{
 const f=await fixture(t);let opened=0;
 await patchFs(t,'open',original=>async(file,...rest)=>{
  opened++;const handle=await original(file,...rest);
  return {stat:async(...args)=>{const info=await handle.stat(...args);info.atimeNs+=1n;return info;},read:handle.read.bind(handle),close:handle.close.bind(handle)};
 },async()=>{
  assert.equal((await readWorkspaceInput('left/note.txt',{resolveTarget:f.resolveTarget,maxBytes:13})).bytes.toString(),'INTENDED_TEXT');
  await assert.rejects(readWorkspaceInput('left/note.txt',{resolveTarget:f.resolveTarget,maxBytes:12}),/byte limit/);assert.equal(opened,1);
 });
 await fs.writeFile(path.join(f.left,'empty.txt'),'');assert.equal((await readWorkspaceInput('left/empty.txt',{resolveTarget:f.resolveTarget,maxBytes:0})).bytes.length,0);
 for(const maxBytes of [-1,Infinity,1.1])await assert.rejects(readWorkspaceInput('left/note.txt',{resolveTarget:f.resolveTarget,maxBytes}),/bounded/);
});

test('a failed second image prevents any partial image batch from reaching the helper',async t=>{
 const f=await fixture(t);let reads=0,delivered=false;
 await assert.rejects(readHelperImages({image_paths:['left/icon.png','missing.png']},{resolveTarget:async value=>{reads++;return f.resolveTarget(value);}}).then(images=>{delivered=true;return images;}),/ENOENT/);
 assert.ok(reads>1);assert.equal(delivered,false);
});

for(const referenceOnly of [false,true])test('scoped reader rejects a chat folder change during its final resolution ('+(referenceOnly?'reference':'bytes')+')',{timeout:10000},async t=>{
 const f=await fixture(t),context=new AsyncLocalStorage();let chatWorkspace=f.left,resolutions=0,release,paused;
 const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>paused=resolve);t.after(()=>release());
 const tools=new WorkspaceTools({dataDir:f.dataDir,getSettings:()=>({workspace:context.getStore()?.workspace||f.workspace})});
 const resolveTarget=createWorkspaceInputTarget({workspaceTools:tools,workspace:f.left,getWorkspace:()=>chatWorkspace,run:async operation=>{
  const result=await context.run({workspace:f.left},operation);
  if(++resolutions===(referenceOnly?3:4)){paused();await gate;}
  return result;
 }});
 const pending=readWorkspaceInput('note.txt',{resolveTarget,maxBytes:100,include:()=>!referenceOnly});
 const rejected=assert.rejects(pending,/changed/);await ready;chatWorkspace=f.right;release();await rejected;
 assert.equal(resolutions,referenceOnly?3:4,'the final production resolution was reached');
});
