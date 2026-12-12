import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {LiveFollowups} from '../desktop/live-followups.mjs';
import {uploadInlineText} from '../desktop/upload-source.mjs';
import {fixture,textUpload,png} from './support/upload-disposal-fixture.mjs';

const changed=/attachment.*changed|cannot be verified|original file again/i;
const image={name:'source.png',mimeType:'image/png',dataBase64:png};
const bytesHash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sections=input=>input.context.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));

for(const [name,bytes,expected] of [
 ['UTF-8 BOM',Buffer.from('\uFEFFOriginal 🧪'),'Original 🧪'],
 ['malformed UTF-8',Buffer.from([0xc3,0x28]),null],
 ['NUL text',Buffer.from('A\0B'),null],
 ['UTF-16 BOM without guessing',Buffer.from([0xff,0xfe,0x41,0]),null],
 ['exact 256 KiB',Buffer.from('x'.repeat(256*1024)),'x'.repeat(256*1024)],
 ['over 256 KiB',Buffer.from('x'.repeat(256*1024+1)),null],
 ['empty legacy bytes',Buffer.alloc(0),''],
])test(`verified inline decoding: ${name}`,()=>{
 assert.equal(uploadInlineText(bytes,'source.txt'),expected);
});
test('unknown extensions do not gain inline text',()=>assert.equal(uploadInlineText(Buffer.from('SOURCE'),'source.bin'),null));

for(const suffix of ['txt','md','markdown','csv','tsv','json','jsonl','xml','html','css','js','jsx','ts','tsx','py','mjs','cjs','yaml','yml','toml','ini','log','sql','sh','ps1','svg'])test(`publication and verification recognize .${suffix}`,()=>{
 assert.equal(uploadInlineText(Buffer.from('SOURCE'),`SOURCE.${suffix.toUpperCase()}`),'SOURCE');
});

test('input retains the 120000 UTF-16-unit budget across files and existing surrogate slicing',async t=>{
 const f=await fixture(t),one=await f.put(textUpload('one.txt','x'.repeat(119999)+'🧪END')),two=await f.put(textUpload('two.txt','SECOND'));
 const result=sections(await f.uploads.input(f.uploads.resolve([one.uploadId,two.uploadId])));
 assert.equal(result[0].text,'x'.repeat(119999)+'\ud83e');assert.equal(result[0].text.length,120000);assert.equal(result[0].truncated,true);
 assert.equal(result[1].text,'');assert.equal(result[1].truncated,true);
});

for(const action of ['replace-before-open','grow-after-stat','edit-during-read','unlink-during-read','root-switch-during-read','close-fails'])test(`bounded source observation: ${action}`,async t=>{
 const f=await fixture(t),a=await f.put(textUpload('source.txt','x'.repeat(180000))),file=f.location(a);
 let entered=false,closed=false,readBytes=0,largestRead=0;
 const index=await f.bytes();
 f.hook('open',async(real,opened,flags,...args)=>{
  if(String(opened)!==file||typeof flags!=='number')return real(opened,flags,...args);
  if(action==='replace-before-open'&&!entered){entered=true;await fs.rename(file,file+'.old');await fs.writeFile(file,Buffer.alloc(a.bytes,121));}
  const handle=await real(opened,flags,...args),read=handle.read.bind(handle),close=handle.close.bind(handle),stat=handle.stat.bind(handle);let stats=0;
  handle.stat=async(...values)=>{const result=await stat(...values);if(action==='grow-after-stat'&&++stats===1&&!entered){entered=true;await fs.appendFile(file,'APPEND');}return result;};
  handle.read=async(buffer,offset,length,position)=>{
   largestRead=Math.max(largestRead,length);const result=await read(buffer,offset,length,position);readBytes+=result.bytesRead;
   if(!entered&&['edit-during-read','unlink-during-read','root-switch-during-read'].includes(action)){
    entered=true;
    if(action==='edit-during-read'){const writer=await real(file,'r+');try{await writer.write(Buffer.from('y'),0,1,100000);}finally{await writer.close();}}
    if(action==='unlink-during-read')await fs.rename(file,file+'.moved');
    if(action==='root-switch-during-read')f.settings.workspace=f.root;
   }
   return result;
  };
  handle.close=async()=>{await close();closed=true;if(action==='close-fails')throw Error('Synthetic close failure');};
  return handle;
 });
 await assert.rejects(f.uploads.input(f.uploads.resolve([a.uploadId])),action==='root-switch-during-read'?/folder changed|account stores/i:action==='close-fails'?/Synthetic close failure/:changed);
 assert.equal(closed,true);assert.equal(await f.bytes(),index);assert.ok(largestRead<=64*1024);assert.ok(readBytes<=a.bytes+1);
 if(action!=='close-fails')assert.equal(entered,true);
});

test('a dishonest growth read cannot exceed its declared read bound or return partial input',async t=>{
 const f=await fixture(t),a=await f.put(textUpload());let closed=false;
 f.hook('open',async(real,file,flags,...rest)=>{const h=await real(file,flags,...rest);if(String(file)===f.location(a)&&typeof flags==='number'){const close=h.close.bind(h);h.read=async(_buffer,_offset,length)=>({bytesRead:length+1});h.close=async()=>{await close();closed=true;};}return h;});
 await assert.rejects(f.uploads.input(f.uploads.resolve([a.uploadId])),changed);assert.equal(closed,true);
});

test('metadata-restored same-size changes during asset lookup are refused by content',async t=>{
 const f=await fixture(t),one=await f.put(textUpload('source.txt','VERSION_A')),two=await f.put(image),file=f.location(one),before=await fs.stat(file),get=f.assets.get.bind(f.assets);
 f.assets.get=async(...args)=>{const asset=await get(...args);await fs.writeFile(file,'VERSION_B');await fs.utimes(file,before.atime,before.mtime);return asset;};
 await assert.rejects(f.uploads.input(f.uploads.resolve([one.uploadId,two.uploadId])),changed);assert.equal(await fs.readFile(file,'utf8'),'VERSION_B');
});

for(const mode of ['text-before','image-before','text-during','last-source-during','unchanged'])test(`real LiveFollowups preparation: ${mode}`,async t=>{
 const f=await fixture(t),a=await f.put(mode==='image-before'?image:textUpload('source.txt','VERSION_A')),items=[a];
 if(mode==='text-during')items.push(await f.put(image));
 if(mode==='last-source-during')items.unshift(await f.put(image));
 if(mode==='text-before')await fs.writeFile(f.location(a),'VERSION_B');
 if(mode==='image-before')await fs.truncate(f.location(a),20);
 if(['text-during','last-source-during'].includes(mode)){const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{const asset=await get(...args);await fs.writeFile(f.location(a),'VERSION_B');return asset;};}
 let steers=0,answers=0,saves=0;const run={message:{id:'reply'},cancelled:false},chat={id:'synthetic',messages:[]};
 const agent=new LiveFollowups({getRun:()=>run,getChat:()=>chat,save:async()=>{saves++;},emit:()=>{},stop:()=>{},
  prepare:async payload=>{const records=f.uploads.resolve(payload.attachments),input=await f.uploads.input(records);return {selection:{provider:'synthetic',model:'inert'},prompt:input.context,images:input.images,files:input.files,attachments:records.map(r=>r.attachment)};},
  steer:async()=>{steers++;return false;},execute:async request=>{answers++;assert.match(request.prompt,/VERSION_A/);assert.equal(await fs.readFile(request.files[0].path,'utf8'),'VERSION_A');return {text:'Synthetic answer'};},
 });
 const send=()=>agent.send({conversationId:'synthetic',text:'Inspect the source.',provider:'synthetic',attachments:items.map(a=>a.uploadId)});
 if(mode==='unchanged'){await send();await agent.settle('synthetic');assert.equal(steers,1);assert.equal(answers,1);assert.ok(saves>0);}
 else{await assert.rejects(send(),changed);assert.equal(steers,0);assert.equal(answers,0);assert.equal(saves,0);assert.deepEqual(run.message.followups,[]);assert.equal(agent.inputs.size,0);assert.equal(agent.pending.size,0);}
});

test('source verification never reads more than two acknowledged 20 MiB passes',async t=>{
 const f=await fixture(t),data=Buffer.alloc(20*1024*1024,120),a=await f.put({name:'maximum.bin',dataBase64:data.toString('base64')}),file=f.location(a);
 let bytesRead=0,opens=0,maxRead=0;
 f.hook('open',async(real,opened,flags,...rest)=>{const h=await real(opened,flags,...rest);if(String(opened)===file&&typeof flags==='number'){opens++;const read=h.read.bind(h);h.read=async(buffer,offset,length,position)=>{maxRead=Math.max(maxRead,length);const result=await read(buffer,offset,length,position);bytesRead+=result.bytesRead;return result;};}return h;});
 const before=await f.bytes(),result=await f.uploads.input(f.uploads.resolve([a.uploadId]));assert.equal(bytesRead,2*data.length);assert.equal(opens,2);assert.equal(maxRead,64*1024);assert.equal(result.files.length,1);assert.equal(sections(result)[0].text,undefined);assert.equal(bytesHash(await fs.readFile(file)),a.sha256);assert.equal(await f.bytes(),before);
});
