import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';
import {outcomeFileOpenFlags} from '../desktop/outcome-file.mjs';
import {OutcomeMarks} from '../desktop/outcome-marks.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){
 const base=await fs.mkdtemp(path.join(tmpdir(),'exomina-outcome-file-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const dataDir=path.join(base,'data'),workspace=path.join(base,'workspace'),other=path.join(base,'other');
 const left=path.join(workspace,'left'),right=path.join(workspace,'right'),alias=path.join(workspace,'choice');
 for(const dir of [dataDir,workspace,other,left,right])await fs.mkdir(dir);
 for(const [dir,bytes]of [[left,'ACCEPTED_LEFT'],[right,'OTHER_BYTES'],[other,'OTHER_PROJECT'],[dataDir,'SYNTHETIC_PRIVATE']])await fs.writeFile(path.join(dir,'result.txt'),bytes);
 await fs.symlink(left,alias,linkType);
 const settings={workspace},tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>{throw Error('No extra approval should be requested.');}});
 const resolveTarget=createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>settings.workspace});
 const chat={id:'chat',messages:[]},store={state:{conversations:[chat]}};let resolver=resolveTarget,denied=false,saves=0;
 const service=new OutcomeMarks({store,save:async()=>{saves++;},fileTargetFor:id=>{assert.equal(id,'chat');return resolver;},evaluate:()=>denied?{decision:'deny',reason:'SYNTHETIC_DENIED'}:{decision:'allow'}});
 const call=async(args={})=>(await service.call({action:'check',kind:'file',path:'choice/result.txt',...args},'chat')).mark;
 const changeLink=async target=>{await fs.rm(alias);await fs.symlink(target,alias,linkType);};
 return {base,dataDir,workspace,other,left,right,alias,settings,tools,resolveTarget,service,chat,call,changeLink,setResolver:fn=>resolver=fn,deny:()=>denied=true,saves:()=>saves};
}
async function patchFs(t,method,replace,work){
 const original=fs[method];t.mock.method(fs,method,replace(original));syncBuiltinESMExports();
 try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
function noObservation(mark,status='unavailable'){
 assert.equal(mark.status,status,JSON.stringify(mark));assert.equal(mark.observed,undefined,'changed/denied IO must not publish partial observations');
}

test('stable plain, linked, empty, binary and hard-linked files keep coherent receipts',async t=>{
 const f=await fixture(t);
 for(const name of ['left/result.txt','choice/result.txt']){
  const mark=await f.call({path:name,sha256:hash('ACCEPTED_LEFT').toUpperCase(),minBytes:13});
  assert.equal(mark.status,'verified');assert.equal(mark.observed.bytes,13);assert.equal(mark.observed.sha256,hash('ACCEPTED_LEFT'));assert.ok(Number.isFinite(Date.parse(mark.observed.modifiedAt)));
 }
 for(const [name,bytes]of [['empty.bin',Buffer.alloc(0)],['bytes.bin',Buffer.from([0,255,1,128])]]){
  await fs.writeFile(path.join(f.workspace,name),bytes);const mark=await f.call({path:name,sha256:hash(bytes),minBytes:0});assert.equal(mark.status,'verified');assert.equal(mark.observed.bytes,bytes.length);
 }
 await fs.link(path.join(f.left,'result.txt'),path.join(f.workspace,'hard.txt'));
 assert.equal((await f.call({path:'hard.txt',sha256:hash('ACCEPTED_LEFT')})).status,'verified');
});

test('stable missing, nonfile, short and wrong-hash results remain truthful contradictions',async t=>{
 const f=await fixture(t);
 const missing=await f.call({path:'missing.txt'});assert.equal(missing.status,'contradicted');assert.deepEqual(missing.observed,{exists:false});
 const notDirectory=await f.call({path:'left/result.txt/nested'});assert.equal(notDirectory.status,'contradicted');assert.deepEqual(notDirectory.observed,{exists:false});
 const directory=await f.call({path:'left'});assert.equal(directory.status,'contradicted');assert.deepEqual(directory.observed,{exists:true,file:false});
 const short=await f.call({minBytes:99,sha256:'0'.repeat(64)});assert.equal(short.status,'contradicted');assert.equal(short.observed.bytes,13);assert.equal(short.observed.sha256,undefined);
 const wrong=await f.call({sha256:'0'.repeat(64)});assert.equal(wrong.status,'contradicted');assert.equal(wrong.observed.sha256,hash('ACCEPTED_LEFT'));
});

for(const replacement of ['right','other','dataDir'])test('redirect after workspace validation cannot verify '+replacement+' bytes',async t=>{
 const f=await fixture(t);let reached=false;
 f.setResolver(async value=>{const target=await f.resolveTarget(value);if(!reached){reached=true;await f.changeLink(f[replacement]);}return target;});
 const mark=await f.call({sha256:hash(replacement==='right'?'OTHER_BYTES':replacement==='other'?'OTHER_PROJECT':'SYNTHETIC_PRIVATE')});
 assert.equal(reached,true);noObservation(mark);assert.equal(f.saves(),1);
});

test('request hash, minimum, path and claim stay bound while resolution awaits',async t=>{
 const f=await fixture(t),args={action:'check',kind:'file',path:'choice/result.txt',claim:'Submitted artifact',sha256:'0'.repeat(64),minBytes:999};let reached=false;
 f.setResolver(async value=>{const target=await f.resolveTarget(value);if(!reached){reached=true;delete args.sha256;args.minBytes=0;args.path='right/result.txt';args.claim='MUTATED';args.kind='process_running';}return target;});
 const mark=(await f.service.call(args,'chat')).mark;
 assert.equal(mark.status,'contradicted');assert.equal(mark.kind,'file');assert.equal(mark.subject,'file choice/result.txt');assert.equal(mark.claim,'Submitted artifact');assert.equal(mark.observed.bytes,13);assert.match(mark.reason,/999/);assert.equal(args.kind,'process_running','caller object remains independent');
});

test('a submitted hash is retained independently of the minimum-size check',async t=>{
 const f=await fixture(t),args={action:'check',kind:'file',path:'left/result.txt',sha256:'0'.repeat(64)};let reached=false;
 f.setResolver(async value=>{const target=await f.resolveTarget(value);if(!reached){reached=true;args.sha256=hash('ACCEPTED_LEFT');}return target;});
 const mark=(await f.service.call(args,'chat')).mark;assert.equal(mark.status,'contradicted');assert.equal(mark.observed.sha256,hash('ACCEPTED_LEFT'));assert.match(mark.reason,/hash differs/);
});

for(const boundary of ['metadata','open','read','final authorization'])test('file replacement at '+boundary+' cannot mix size and hash',async t=>{
 const f=await fixture(t),file=path.join(f.left,'result.txt');let reached=false;
 const replace=async()=>{if(reached)return;reached=true;await fs.rename(file,file+'.original');await fs.writeFile(file,'REPLACED_LONGER_BYTES');};
 let mark;
 if(boundary==='final authorization'){
  let count=0;f.setResolver(async value=>{const target=await f.resolveTarget(value);if(++count===4)await replace();return target;});
  mark=await f.call({sha256:hash('REPLACED_LONGER_BYTES')});
 }else{
  const method=boundary==='metadata'?'lstat':'open';
  mark=await patchFs(t,method,original=>async function(location,...rest){
   if(boundary==='open'&&String(location)===file)await replace();
   const result=await original(location,...rest);
   if(boundary==='metadata'&&String(location)===file)await replace();
   if(boundary==='read'&&String(location)===file){const read=result.read.bind(result);result.read=async(...args)=>{const value=await read(...args);await replace();return value;};}
   return result;
  },()=>f.call({sha256:hash('REPLACED_LONGER_BYTES')}));
 }
 assert.equal(reached,true,'intended production IO boundary reached');noObservation(mark);
});

for(const operation of ['grow','truncate','overwrite'])test('same-inode '+operation+' during hashing is detected',async t=>{
 const f=await fixture(t),file=path.join(f.left,'result.txt');let reached=false;
 const mark=await patchFs(t,'open',original=>async function(location,...rest){
  const handle=await original(location,...rest);
  if(String(location)===file){const read=handle.read.bind(handle);handle.read=async(...args)=>{const value=await read(...args);if(!reached){reached=true;if(operation==='grow')await fs.appendFile(file,'GROWTH');else if(operation==='truncate')await fs.truncate(file,0);else await fs.writeFile(file,'SAME_LEN_EDIT');}return value;};}
  return handle;
 },()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 assert.equal(reached,true);noObservation(mark);
});

test('short reads are accumulated with bounded requests and exact byte offsets',async t=>{
 const f=await fixture(t),bytes=Buffer.alloc(700123,123),file=path.join(f.left,'large.bin');await fs.writeFile(file,bytes);const reads=[];let closed=0;
 const mark=await patchFs(t,'open',original=>async function(location,...rest){
  const handle=await original(location,...rest);if(String(location)===file){const read=handle.read.bind(handle),close=handle.close.bind(handle);handle.read=async(buffer,offset,length,position)=>{const requested=Math.min(length,65537),result=await read(buffer,offset,requested,position);reads.push({offset,length,position,bytes:result.bytesRead,bufferBytes:buffer.length});return result;};handle.close=async()=>{closed++;return close();};}return handle;
 },()=>f.call({path:'left/large.bin',sha256:hash(bytes)}));
 assert.equal(mark.status,'verified');assert.equal(mark.observed.bytes,bytes.length);assert.equal(mark.observed.sha256,hash(bytes));assert.equal(closed,1);assert.ok(reads.length>3);assert.ok(reads.every(read=>read.offset===0&&read.length<=256*1024&&read.bufferBytes<=256*1024));assert.equal(reads.reduce((n,read)=>n+read.bytes,0),bytes.length);
 for(let i=1;i<reads.length;i++)assert.equal(reads[i].position,reads[i-1].position+reads[i-1].bytes);
});

test('premature EOF closes the handle and cannot publish a partial hash',async t=>{
 const f=await fixture(t);let closed=0,reached=false;
 const mark=await patchFs(t,'open',original=>async function(...args){const handle=await original(...args),close=handle.close.bind(handle);handle.read=async()=>{reached=true;return {bytesRead:0};};handle.close=async()=>{closed++;return close();};return handle;},()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 assert.equal(reached,true);assert.equal(closed,1);noObservation(mark);
});

for(const mismatch of ['minimum','hash'])test('a '+mismatch+' contradiction still rejects late target redirection',async t=>{
 const f=await fixture(t);let count=0,reached=false;
 f.setResolver(async value=>{const result=await f.resolveTarget(value);if(++count===3){reached=true;await f.changeLink(f.right);}return result;});
 const mark=await f.call(mismatch==='minimum'?{minBytes:999}:{sha256:'0'.repeat(64)});assert.equal(reached,true);noObservation(mark);
});

test('configured workspace changes are rejected even when the new alias reaches the same directory',async t=>{
 const f=await fixture(t),second=path.join(f.base,'project-alias');await fs.symlink(f.workspace,second,linkType);let reached=false;
 f.setResolver(async value=>{const result=await f.resolveTarget(value);if(!reached){reached=true;f.settings.workspace=second;}return result;});
 noObservation(await f.call());assert.equal(reached,true);
});

test('replaced workspace directory identity is rejected even if the original file was moved back',async t=>{
 const f=await fixture(t);let count=0,reached=false;
 f.setResolver(async value=>{if(++count===2){reached=true;await fs.rename(f.workspace,f.workspace+'.old');await fs.mkdir(f.workspace);await fs.rename(path.join(f.workspace+'.old','left'),f.left);await fs.symlink(f.left,f.alias,linkType);}return f.resolveTarget(value);});
 noObservation(await f.call({sha256:hash('ACCEPTED_LEFT')}));assert.equal(reached,true);
});

for(const stage of ['before','during read','before persistence'])test('permission denial '+stage+' retains no observed data',async t=>{
 const f=await fixture(t);let reached=false,closed=0;let mark;
 if(stage==='before'){f.deny();mark=await f.call();}
 else if(stage==='before persistence'){
  let release,done;f.service.queue=new Promise(resolve=>release=resolve);
  const observed=new Promise(resolve=>done=resolve),check=f.service.check.bind(f.service);
  f.service.check=async(...args)=>{const result=await check(...args);reached=true;done();return result;};
  const pending=f.call({sha256:hash('ACCEPTED_LEFT')});await observed;f.deny();release();mark=await pending;
 }else mark=await patchFs(t,'open',original=>async function(...args){const handle=await original(...args),read=handle.read.bind(handle),close=handle.close.bind(handle);handle.read=async(...values)=>{const result=await read(...values);reached=true;f.deny();return result;};handle.close=async()=>{closed++;return close();};return handle;},()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 noObservation(mark,'refused');if(stage==='during read'){assert.equal(reached,true);assert.equal(closed,1);}assert.equal(f.chat.outcomeMarks.at(-1).observed,undefined);
});

for(const value of [-1,.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'2',null])test('invalid minimum '+String(value)+' is rejected before IO',async t=>{
 const f=await fixture(t);f.setResolver(()=>{throw Error('Unexpected IO');});await assert.rejects(f.call({minBytes:value}),/nonnegative safe integer/);assert.equal(f.saves(),0);
});

test('trusted target records are required; absolute strings are not silently authorized',async t=>{
 const f=await fixture(t);f.setResolver(async()=>path.join(f.left,'result.txt'));noObservation(await f.call());
});

test('outside and private selections are refused without file data',async t=>{
 const f=await fixture(t);
 noObservation(await f.call({path:'../other/result.txt'}),'refused');
 f.settings.workspace=f.dataDir;
 f.setResolver(createWorkspaceInputTarget({workspaceTools:f.tools,workspace:f.dataDir,getWorkspace:()=>f.settings.workspace}));
 noObservation(await f.call({path:'result.txt'}),'refused');
});

test('read failure closes the descriptor and publishes no size or partial hash',async t=>{
 const f=await fixture(t);let closed=0,reached=false;
 const mark=await patchFs(t,'open',original=>async(...args)=>{
  const handle=await original(...args),close=handle.close.bind(handle);
  handle.read=async()=>{reached=true;throw Object.assign(Error('SYNTHETIC_READ_FAILURE'),{code:'EIO'});};
  handle.close=async()=>{closed++;return close();};return handle;
 },()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 assert.equal(reached,true);assert.equal(closed,1);noObservation(mark);assert.match(mark.reason,/SYNTHETIC_READ_FAILURE/);
});

test('a substituted final link to the original inode cannot bypass entry checks',async t=>{
 const f=await fixture(t),file=path.join(f.left,'result.txt');let reached=false;
 const mark=await patchFs(t,'open',original=>async(location,...rest)=>{
  if(String(location)===file&&!reached){reached=true;await fs.rename(file,file+'.original');await fs.symlink(file+'.original',file,'file');}
  return original(location,...rest);
 },()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 assert.equal(reached,true);noObservation(mark);
});

test('an opened replacement directory cannot become a verified file',async t=>{
 const f=await fixture(t),file=path.join(f.left,'result.txt');let reached=false;
 const mark=await patchFs(t,'open',original=>async(location,...rest)=>{
  if(String(location)===file&&!reached){reached=true;await fs.rename(file,file+'.original');await fs.mkdir(file);}
  return original(location,...rest);
 },()=>f.call());
 assert.equal(reached,true);noObservation(mark);
});

test('unsupported file positions are rejected before opening or allocating a hash buffer',async t=>{
 const f=await fixture(t),file=path.join(f.left,'result.txt');let reached=false;
 const mark=await patchFs(t,'lstat',original=>async(location,...rest)=>{
  const info=await original(location,...rest);
  if(String(location)===file){reached=true;return Object.assign(Object.create(info),{size:BigInt(Number.MAX_SAFE_INTEGER)+1n});}
  return info;
 },()=>f.call({sha256:hash('ACCEPTED_LEFT')}));
 assert.equal(reached,true);noObservation(mark);assert.match(mark.reason,/supported verification range/);
});

test('unverifiable directory identity cannot produce a receipt with observations',async t=>{
 const f=await fixture(t);let reached=false;
 const mark=await patchFs(t,'lstat',original=>async(location,...rest)=>{
  const info=await original(location,...rest);
  if(String(location)===f.workspace){reached=true;return Object.assign(Object.create(info),{ino:0n});}return info;
 },()=>f.call());
 assert.equal(reached,true);noObservation(mark);
});

test('ordinary unrelated directory activity does not invalidate a stable file observation',async t=>{
 const f=await fixture(t);let count=0;
 f.setResolver(async value=>{const target=await f.resolveTarget(value);if(++count===2)await fs.writeFile(path.join(f.workspace,'unrelated.txt'),'OTHER_WORK');return target;});
 const mark=await f.call({sha256:hash('ACCEPTED_LEFT')});assert.equal(mark.status,'verified');assert.equal(mark.observed.sha256,hash('ACCEPTED_LEFT'));
});

test('POSIX open flags require no-follow and nonblocking support; Windows uses explicit identity checks',()=>{
 assert.equal(outcomeFileOpenFlags({platform:'linux',flags:{O_RDONLY:0,O_NOFOLLOW:128,O_NONBLOCK:4}}),132);
 assert.equal(outcomeFileOpenFlags({platform:'win32',flags:{O_RDONLY:0}}),0);
 for(const flags of [{O_RDONLY:0},{O_RDONLY:0,O_NOFOLLOW:0,O_NONBLOCK:4},{O_RDONLY:0,O_NOFOLLOW:128},{O_NOFOLLOW:128,O_NONBLOCK:4}])assert.throws(()=>outcomeFileOpenFlags({platform:'linux',flags}),/flags are unavailable/);
});
