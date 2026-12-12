import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';

const MAX_BYTES=8*1024*1024;
const unpack=result=>JSON.parse(result.content[0].text);
const changed=/changed|limit|exceeds|regular.*file/i;
const linkType=process.platform==='win32'?'junction':'dir';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-workspace-read-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace'),left=path.join(workspace,'left'),other=path.join(root,'other');
 for(const folder of [dataDir,workspace,left,other])await fs.mkdir(folder);
 await fs.mkdir(path.join(other,'left'));await fs.writeFile(path.join(other,'left','note.txt'),'SYNTHETIC_OTHER!');
 const file=path.join(left,'note.txt');await fs.writeFile(file,'SYNTHETIC_SOURCE');await fs.writeFile(path.join(other,'note.txt'),'SYNTHETIC_OTHER!');
 const settings={workspace},approvals=[];
 const tools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async request=>{approvals.push(request);return true;}});
 return {root,dataDir,workspace,left,other,file,settings,tools,approvals,read:async(args={})=>unpack(await tools.call('workspace_read',{path:'left/note.txt',...args},'synthetic'))};
}
async function patchFs(t,patches,work){
 for(const [method,replace] of Object.entries(patches))t.mock.method(fs,method,replace(fs[method]));
 syncBuiltinESMExports();
 try{return await work();}finally{t.mock.restoreAll();syncBuiltinESMExports();}
}
async function rejectsRead(f){
 await assert.rejects(async()=>{const result=await f.read();assert.fail('Unexpected successful read: '+result.totalCharacters+' characters; prefix '+JSON.stringify(result.text.slice(0,40)));},changed);
}

for(const mode of ['growth','replacement','truncation'])test('workspace_read rejects '+mode+' after its size observation',async t=>{
 const f=await fixture(t);let mutations=0;
 await patchFs(t,{stat:original=>async(file,...args)=>{
  const info=await original(file,...args);
  if(String(file)===f.file&&!mutations++){
   if(mode==='growth')await fs.appendFile(f.file,Buffer.alloc(MAX_BYTES,120));
   if(mode==='replacement'){await fs.rename(f.file,f.file+'.saved');await fs.writeFile(f.file,'SYNTHETIC_OTHER!');}
   if(mode==='truncation')await fs.truncate(f.file,0);
  }
  return info;
 }},()=>rejectsRead(f));
 assert.ok(mutations>0,'the real file metadata boundary was reached');
});

test('workspace_read rejects an ancestor redirected immediately before opening content',async t=>{
 const f=await fixture(t);let redirected=false;
 const redirect=async file=>{if(String(file)===f.file&&!redirected){redirected=true;await fs.rename(f.left,path.join(f.workspace,'saved-left'));await fs.symlink(f.other,f.left,linkType);}};
 await patchFs(t,{
  readFile:original=>async(file,...args)=>{await redirect(file);return original(file,...args);},
  open:original=>async(file,...args)=>{await redirect(file);return original(file,...args);}
 },()=>rejectsRead(f));
 assert.equal(redirected,true);
});

test('workspace_read withholds completed bytes if the selected workspace changes during IO',async t=>{
 const f=await fixture(t);let switched=false;
 const switchWorkspace=()=>{switched=true;f.settings.workspace=f.other;};
 await patchFs(t,{
  readFile:original=>async(file,...args)=>{const value=await original(file,...args);if(String(file)===f.file)switchWorkspace();return value;},
  open:original=>async(file,...args)=>{
   const handle=await original(file,...args);if(String(file)!==f.file)return handle;
   const read=handle.read.bind(handle);handle.read=async(...input)=>{const result=await read(...input);switchWorkspace();return result;};return handle;
  }
 },()=>rejectsRead(f));
 assert.equal(switched,true);
});

test('exact 8 MiB reads consume the initial byte count with requests no larger than 256 KiB',async t=>{
 const f=await fixture(t);await fs.writeFile(f.file,Buffer.alloc(MAX_BYTES,120));
 let total=0,closed=0,opened=0;const requests=[];
 await patchFs(t,{open:original=>async(file,...args)=>{
  const handle=await original(file,...args);if(String(file)!==f.file)return handle;opened++;
  const read=handle.read.bind(handle),close=handle.close.bind(handle);
  handle.read=async(buffer,offset,length,position)=>{requests.push({offset,length,position});const result=await read(buffer,offset,length,position);total+=result.bytesRead;return result;};
  handle.close=async()=>{closed++;return close();};return handle;
 }},async()=>{const result=await f.read({offset:MAX_BYTES-2,limit:2});assert.match(result.sha256,/^[a-f0-9]{64}$/);assert.deepEqual(result,{path:'left/note.txt',sha256:result.sha256,text:'xx',totalCharacters:MAX_BYTES,nextOffset:null});});
 assert.equal(total,MAX_BYTES);assert.equal(opened,1);assert.equal(closed,1);assert.ok(requests.length>1);
 assert.ok(requests.every(row=>row.length>0&&row.length<=256*1024&&row.position===row.offset));
});

test('one byte over 8 MiB keeps the existing limit message without opening content',async t=>{
 const f=await fixture(t);await fs.writeFile(f.file,Buffer.alloc(MAX_BYTES+1,120));let opened=0;
 await patchFs(t,{open:original=>async(...args)=>{opened++;return original(...args);}},()=>assert.rejects(f.read(),error=>error.message==='This text file exceeds the 8 MiB reading limit.'));
 assert.equal(opened,0);
});

test('decode after bounded byte reads preserves split UTF-8, invalid-byte replacement and character pagination',async t=>{
 const f=await fixture(t),prefix='x'.repeat(256*1024-1),text=prefix+'🧪Grüße 世界',bytes=Buffer.concat([Buffer.from(text),Buffer.from([0xff,0xc3])]);await fs.writeFile(f.file,bytes);
 const expected=bytes.toString('utf8'),offset=prefix.length,limit=8,result=await f.read({offset,limit});
 assert.match(result.sha256,/^[a-f0-9]{64}$/);
 assert.deepEqual(result,{path:'left/note.txt',sha256:result.sha256,text:expected.slice(offset,offset+limit),totalCharacters:expected.length,nextOffset:offset+limit});
 const end=await f.read({offset:expected.length-2});assert.equal(end.text,'��');assert.equal(end.nextOffset,null);
});

test('short reads advance in bytes without retrying or corrupting Unicode',async t=>{
 const f=await fixture(t),text='Grüße 世界 🧪';await fs.writeFile(f.file,text);let reads=0,closed=0;const positions=[];
 await patchFs(t,{open:original=>async(...args)=>{
  const handle=await original(...args),read=handle.read.bind(handle),close=handle.close.bind(handle);
  handle.read=async(buffer,offset,length,position)=>{reads++;positions.push(position);return read(buffer,offset,Math.min(length,3),position);};
  handle.close=async()=>{closed++;return close();};return handle;
 }},async()=>assert.equal((await f.read()).text,text));
 assert.equal(reads,Math.ceil(Buffer.byteLength(text)/3));assert.deepEqual(positions,Array.from({length:reads},(_,i)=>i*3));assert.equal(closed,1);
});

for(const mode of ['zero','negative','fraction','NaN','infinite','overrun','missing'])test('invalid read progress '+mode+' rejects once and closes the descriptor',async t=>{
 const f=await fixture(t);let reads=0,closed=0,opened=0;
 await patchFs(t,{open:original=>async(...args)=>{
  const handle=await original(...args),close=handle.close.bind(handle);opened++;
  handle.read=async(_buffer,_offset,length)=>{reads++;return {bytesRead:{zero:0,negative:-1,fraction:0.5,NaN:NaN,infinite:Infinity,overrun:length+1,missing:undefined}[mode]};};
  handle.close=async()=>{closed++;return close();};return handle;
 }},()=>rejectsRead(f));
 assert.equal(reads,1);assert.equal(opened,1);assert.equal(closed,1);
});

for(const mode of ['growth','truncation','same-size edit','replacement'])test('a '+mode+' during reading cannot return a partial or substituted result',async t=>{
 const f=await fixture(t);let reads=0,closed=0,requested=0;
 await patchFs(t,{open:original=>async(...args)=>{
  const handle=await original(...args),read=handle.read.bind(handle),close=handle.close.bind(handle);
  handle.read=async(buffer,offset,length,position)=>{
   requested+=length;const result=await read(buffer,offset,length,position);
   if(!reads++){
    if(mode==='growth')await fs.appendFile(f.file,Buffer.alloc(MAX_BYTES,120));
    if(mode==='truncation')await fs.truncate(f.file,0);
    if(mode==='same-size edit')await fs.writeFile(f.file,'X'.repeat(16));
    if(mode==='replacement'){await fs.rename(f.file,f.file+'.saved');await fs.writeFile(f.file,'SYNTHETIC_OTHER!');}
   }return result;
  };
  handle.close=async()=>{closed++;return close();};return handle;
 }},()=>rejectsRead(f));
 assert.equal(requested,16,'only the initial file size was requested');assert.equal(reads,1);assert.equal(closed,1);
});

test('a lexical alias redirected after open rejects before any content read',async t=>{
 const f=await fixture(t),alias=path.join(f.workspace,'choice');await fs.symlink(f.left,alias,linkType);let reads=0,closed=0;
 await patchFs(t,{open:original=>async(...args)=>{
  const handle=await original(...args),read=handle.read.bind(handle),close=handle.close.bind(handle);
  await fs.unlink(alias);await fs.symlink(f.other,alias,linkType);
  handle.read=async(...input)=>{reads++;return read(...input);};handle.close=async()=>{closed++;return close();};return handle;
 }},()=>assert.rejects(f.read({path:'choice/note.txt'}),/changed|outside/i));
 assert.equal(reads,0);assert.equal(closed,1);
});

test('empty ordinary files skip content IO but still validate and close',async t=>{
 const f=await fixture(t);await fs.writeFile(f.file,'');let reads=0,closed=0,stats=0;
 await patchFs(t,{open:original=>async(...args)=>{
  const handle=await original(...args),close=handle.close.bind(handle),stat=handle.stat.bind(handle);
  handle.read=async()=>{reads++;throw Error('Unexpected read of empty file');};handle.stat=async(...input)=>{stats++;return stat(...input);};handle.close=async()=>{closed++;return close();};return handle;
 }},async()=>{const result=await f.read();assert.match(result.sha256,/^[a-f0-9]{64}$/);assert.deepEqual(result,{path:'left/note.txt',sha256:result.sha256,text:'',totalCharacters:0,nextOffset:null});});
 assert.equal(reads,0);assert.equal(closed,1);assert.ok(stats>=2,'empty files still receive pre/post descriptor checks');
});

test('stable directory aliases and hard-linked ordinary files retain content and lexical response paths',async t=>{
 const f=await fixture(t),alias=path.join(f.workspace,'choice');await fs.symlink(f.left,alias,linkType);await fs.link(f.file,path.join(f.left,'linked.txt'));
 for(const name of ['choice/note.txt','left/linked.txt']){const result=await f.read({path:name});assert.match(result.sha256,/^[a-f0-9]{64}$/);assert.deepEqual(result,{path:name,sha256:result.sha256,text:'SYNTHETIC_SOURCE',totalCharacters:16,nextOffset:null});}
});

test('edits completed during approval become the read baseline and a later explicit retry works',async t=>{
 const f=await fixture(t);let approvals=0;
 f.tools.approve=async()=>{approvals++;await fs.writeFile(f.file,'APPROVED_EDIT');return true;};
 assert.equal((await f.read()).text,'APPROVED_EDIT');assert.equal(approvals,1);
 f.tools.approve=async()=>true;await fs.writeFile(f.file,'EXPLICIT_RETRY');assert.equal((await f.read()).text,'EXPLICIT_RETRY');
});

test('directory and binary inputs reject without returning a result',async t=>{
 const f=await fixture(t);let opened=0;
 await patchFs(t,{open:original=>async(...args)=>{opened++;return original(...args);}},()=>assert.rejects(f.read({path:'left'}),/regular.*file/i));assert.equal(opened,0);
 await fs.writeFile(f.file,'BINARY\0DATA');await assert.rejects(f.read(),/binary/i);
});

for(const mode of ['open','descriptor stat','read','final path stat','close','read and close'])test('IO failure at '+mode+' is not retried and closure is attempted',async t=>{
 const f=await fixture(t),failure=Object.assign(Error('Synthetic '+mode+' error'),{code:'EIO'}),closeFailure=Error('Synthetic secondary close error');let opened=0,closed=0,readCalls=0,pathStats=0;
 await patchFs(t,{
  stat:original=>async(file,...args)=>{const result=await original(file,...args);if(String(file)===f.file&&++pathStats===2&&mode==='final path stat')throw failure;return result;},
  open:original=>async(...args)=>{
   opened++;if(mode==='open')throw failure;
   const handle=await original(...args),stat=handle.stat.bind(handle),read=handle.read.bind(handle),close=handle.close.bind(handle);
   handle.stat=async(...input)=>{if(mode==='descriptor stat')throw failure;return stat(...input);};
   handle.read=async(...input)=>{readCalls++;if(mode==='read'||mode==='read and close')throw failure;return read(...input);};
   handle.close=async()=>{closed++;await close();if(mode==='close')throw failure;if(mode==='read and close')throw closeFailure;};return handle;
  }
 },()=>assert.rejects(f.read(),error=>error===failure));
 assert.equal(opened,1);assert.equal(closed,mode==='open'?0:1);assert.ok(readCalls<=1);
});

test('POSIX FIFO replacement before open rejects within an isolated watchdog',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t),moduleUrl=pathToFileURL(path.resolve('desktop/workspace-tools.mjs')).href;
 const code=`
  import fs from 'node:fs/promises';
  import {constants} from 'node:fs';
  import {syncBuiltinESMExports} from 'node:module';
  import {spawnSync} from 'node:child_process';
  const {WorkspaceTools}=await import(process.argv[1]);
  const [dataDir,workspace,file]=process.argv.slice(2),original=fs.open;let replaced=false,nonblock=false;
  fs.open=async(target,flags,...rest)=>{
   if(String(target)===file&&!replaced){replaced=true;await fs.rename(file,file+'.saved');const made=spawnSync('mkfifo',[file],{encoding:'utf8',timeout:2000});if(made.status!==0)throw Error('mkfifo failed: '+made.stderr);nonblock=Boolean(flags&constants.O_NONBLOCK);}
   return original(target,flags,...rest);
  };
  syncBuiltinESMExports();
  const tools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve:async()=>true});
  try{await tools.call('workspace_read',{path:'left/note.txt'},'synthetic');throw Error('FIFO read unexpectedly succeeded');}
  catch(error){if(!/changed|regular.*file/i.test(error.message))throw error;console.log(JSON.stringify({rejected:true,replaced,nonblock}));}
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',code,moduleUrl,f.dataDir,f.workspace,f.file],{encoding:'utf8',timeout:6000,windowsHide:true});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{rejected:true,replaced:true,nonblock:true});
});

for (const [name, text, limit] of [
 ['escaped default', '\u0001'.repeat(40000), undefined],
 ['multibyte extended', '\u4e16\u{1f9ea}'.repeat(20000), 64000],
]) {
 test('plain workspace pages fit the wire budget for ' + name, async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, text);
  const pin = await f.read({find: text[0]});
  const pages = [];
  let offset = 0;
  while (offset !== null) {
   const raw = await f.tools.call('workspace_read', {
    path: 'left/note.txt', offset, limit, expectedSha256: pin.sha256,
   }, 'synthetic');
   const bytes = Buffer.byteLength(JSON.stringify(raw));
   assert.ok(bytes <= 65536, 'serialized result bytes: ' + bytes);
   const page = unpack(raw);
   assert.equal(page.totalCharacters, text.length);
   assert.ok(page.text.length > 0 && page.text.length <= (limit ?? 16000));
   assert.ok(page.text.isWellFormed());
   pages.push(page.text);
   const end = offset + page.text.length;
   assert.equal(page.nextOffset, end === text.length ? null : end);
   offset = page.nextOffset;
  }
  assert.ok(pages.length > 1);
  assert.equal(pages.join(''), text);
  await fs.writeFile(f.file, text + '!');
  await assert.rejects(f.read({offset: 3, expectedSha256: pin.sha256}), /file bytes changed/i);
 });
}

test('plain workspace continuation starts before a split Unicode pair', async t => {
 const f = await fixture(t);
 await fs.writeFile(f.file, 'a\u{1f9ea}b');
 const first = await f.read({limit: 2});
 assert.equal(first.text.isWellFormed(), true);
 assert.equal(first.text, 'a');
 assert.equal(first.nextOffset, 1);
 const second = await f.read({offset: first.nextOffset, limit: 2});
 assert.equal(second.text, '\u{1f9ea}');
 assert.equal(second.nextOffset, 3);
 const last = await f.read({offset: second.nextOffset, limit: 1});
 assert.equal(last.text, 'b');
 assert.equal(last.nextOffset, null);
});

test('plain workspace reads reject offsets and limits that cannot deliver a whole pair', async t => {
 const f = await fixture(t);
 await fs.writeFile(f.file, 'a\u{1f9ea}b');
 await assert.rejects(f.read({offset: 2}), /offset splits a Unicode character/i);
 await assert.rejects(f.read({offset: 1, limit: 1}), /at least 2/i);
 assert.equal((await f.read({offset: 100})).nextOffset, null);
});

