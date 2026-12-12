import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync,utimesSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {AudioInspectionTools,inspectWavHandle,AUDIO_INSPECT_TOOL} from '../desktop/audio-inspection.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {ScopedToolDiscovery} from '../desktop/scoped-tool-discovery.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {PIPELINE_READ_TOOLS} from '../desktop/tool-pipeline.mjs';
import {AUDIO_EVENT_CASES,AUDIO_EVENT_QUESTIONS,makeEventWav,eventTriples} from './support/audio-event-cases.mjs';

async function fixture(t,{approve=async()=>true,live=()=>true}={}){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-audio-events-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const workspace=path.join(base,'workspace'),dataDir=path.join(base,'private');await fs.mkdir(workspace);await fs.mkdir(dataDir);
 const approvals=[],workspaceTools=new WorkspaceTools({dataDir,getSettings:()=>({workspace}),approve});
 const tools=new AudioInspectionTools({workspaceTools,live,approve:async request=>{approvals.push(request);return approve(request);}});
 return {workspace,tools,approvals,async put(c,name='signal.wav'){const bytes=Buffer.isBuffer(c)?c:makeEventWav(c);await fs.writeFile(path.join(workspace,name),bytes);return bytes;},call:args=>tools.call({path:'signal.wav',...args},'synthetic')};
}
const first=AUDIO_EVENT_CASES[0];
function chunkAt(bytes,id){for(let at=12;at+8<=bytes.length;){if(bytes.toString('latin1',at,at+4)===id)return at;const length=bytes.readUInt32LE(at+4);at+=8+length+(length%2);}throw Error('Synthetic chunk not found: '+id);}
for(const c of AUDIO_EVENT_CASES)test('frozen locations and unchanged aggregates: '+c.id,async t=>{
 const f=await fixture(t),bytes=await f.put(c),legacy=await f.call({}),result=await f.call({timeline:{}});
 assert.deepEqual(eventTriples(result),c.expected);const {timeline,...aggregate}=result;assert.deepEqual(aggregate,legacy);
 assert.equal(timeline.matchingEvents,c.expected.length);assert.equal(timeline.nextFromFrame,null);assert.equal(timeline.truncated,false);
 for(const e of timeline.events){assert.equal(e.startSeconds,e.startFrame/c.rate);assert.equal(e.endSeconds,e.endFrame/c.rate);}
 assert.deepEqual(await fs.readFile(path.join(f.workspace,'signal.wav')),bytes);assert.match(timeline.signalSha256,/^[0-9a-f]{64}$/);
 assert.ok(Buffer.byteLength(JSON.stringify(result))<=65536);assert.equal(f.approvals.length,2);assert.equal(f.approvals[1].action.kind,'read');
});
test('frozen corpus has exactly 24 independently declared questions and all six sample encodings',()=>{
 assert.equal(AUDIO_EVENT_QUESTIONS.length,24);assert.deepEqual([...new Set(AUDIO_EVENT_CASES.map(c=>c.code+':'+c.bits))].sort(),['1:16','1:24','1:32','1:8','3:32','3:64']);
});
for(const sizes of [[1],[2],[7],[1,3,2,11,4]])test('pinned continuation exactly once with sizes '+sizes,async t=>{
 const f=await fixture(t);await f.put({code:3,bits:64,channels:2,rate:1000,frames:1000,extraSample:(frame,ch)=>frame%6<2?0:frame%6<4?(ch===frame%2?-1:.5):.25});
 const all=await f.call({timeline:{minQuietSeconds:.001,limit:100}}),seen=[];let fromFrame=0,pin,index=0,total=0;
 do{const result=await f.call({timeline:{minQuietSeconds:.001,fromFrame,limit:sizes[index++%sizes.length]},...(pin?{expectedSignalSha256:pin}:{})});
  const page=result.timeline;pin??=page.signalSha256;assert.equal(page.signalSha256,pin);assert.equal(page.matchingEvents,334-total);assert.equal(page.returnedEvents,page.events.length);
  if(page.truncated){assert.ok(page.nextFromFrame>fromFrame);assert.equal(page.events.length,sizes[(index-1)%sizes.length]);}
  seen.push(...page.events);total+=page.events.length;fromFrame=page.nextFromFrame;
 }while(fromFrame!==null);
 const expected=Array.from({length:167},(_,i)=>[['quiet',i*6,i*6+2],['full-scale',i*6+2,Math.min(i*6+4,1000)]]).flat();
 assert.equal(seen.length,334);assert.equal(new Set(seen.map(e=>e.startFrame)).size,334);assert.deepEqual(seen.map(e=>[e.kind,e.startFrame,e.endFrame]),expected);assert.deepEqual(seen.slice(0,100),all.timeline.events);
 assert.equal(seen.at(-1).endFrame,1000);
});
test('whole-start cursor excludes an overlapping run; EOF is empty and beyond EOF is explicit',async t=>{
 const f=await fixture(t);await f.put(first);const a=await f.call({timeline:{}}),pin=a.timeline.signalSha256;
 const middle=await f.call({timeline:{fromFrame:100},expectedSignalSha256:pin});assert.deepEqual(eventTriples(middle),first.expected.slice(1));
 const eof=await f.call({timeline:{fromFrame:first.frames},expectedSignalSha256:pin});assert.deepEqual(eof.timeline.events,[]);assert.equal(eof.timeline.matchingEvents,0);
 await assert.rejects(f.call({timeline:{fromFrame:first.frames+1},expectedSignalSha256:pin}),/beyond/);
});
test('quiet minimum uses ceil(rate*seconds), inclusive amplitude, and all channels',async t=>{
 const f=await fixture(t);const c={code:3,bits:64,channels:2,rate:100,frames:150,quiet:[[0,25],[40,66],[90,116]],quietValue:.001,extraSample:(frame,ch)=>frame>=90&&frame<116&&ch===1?.0010000001:undefined};await f.put(c);
 const a=await f.call({timeline:{minQuietSeconds:.2501}});assert.equal(a.timeline.minimumQuietFrames,26);assert.deepEqual(eventTriples(a),[['quiet',40,66]]);
 const b=await f.call({timeline:{minQuietSeconds:.25}});assert.deepEqual(eventTriples(b),[['quiet',0,25],['quiet',40,66]]);
});
test('full-scale runs join alternating channels and both signs, including out-of-range finite float',async t=>{
 const f=await fixture(t);await f.put({code:3,bits:64,channels:2,rate:1000,frames:8,extraSample:(frame,ch)=>frame<6?(ch===frame%2?(frame%2?-1:1.1):.25):.25});
 const r=await f.call({timeline:{}});assert.deepEqual(eventTriples(r),[['full-scale',0,6]]);assert.equal(r.channels.reduce((s,c)=>s+c.fullScaleSamples,0),6);
});
for(const value of [null,[],true,'yes',0,{extra:1},{minQuietSeconds:0},{minQuietSeconds:31},{minQuietSeconds:NaN},{minQuietSeconds:Infinity},{minQuietSeconds:'1'},{limit:0},{limit:101},{limit:1.1},{limit:'2'},{fromFrame:-1},{fromFrame:.5},{fromFrame:Number.MAX_SAFE_INTEGER+1},{fromFrame:1},{limit:undefined}])test('invalid timeline fails before approval: '+String(JSON.stringify(value)),async t=>{
 const f=await fixture(t);await assert.rejects(f.call({timeline:value}),/timeline|Continuation|Supply/);assert.equal(f.approvals.length,0);assert.equal(f.tools.active.size,0);
});
for(const value of [null,'','abc','g'.repeat(64),42])test('invalid signal pin fails before approval: '+value,async t=>{
 const f=await fixture(t);await assert.rejects(f.call({timeline:{},expectedSignalSha256:value}),/expectedSignalSha256/);assert.equal(f.approvals.length,0);
});
test('pin requires timeline and malformed/unknown argument contracts stay explicit',async t=>{
 const f=await fixture(t);await assert.rejects(f.call({expectedSignalSha256:'a'.repeat(64)}),/requires timeline/);await assert.rejects(f.call({upload:true}),/only/);assert.equal(f.approvals.length,0);
 assert.equal(AUDIO_INSPECT_TOOL.inputSchema.additionalProperties,false);assert.equal(AUDIO_INSPECT_TOOL.inputSchema.properties.timeline.additionalProperties,false);
});
test('sample and interpreted-format changes refuse an old pin before returning a result',async t=>{
 const f=await fixture(t);await f.put(first);const r=await f.call({timeline:{}}),pin=r.timeline.signalSha256;
 await f.put({...first,extraSample:(frame)=>frame===350?.5:undefined});await assert.rejects(f.call({timeline:{},expectedSignalSha256:pin}),/signal differs/);assert.equal(f.tools.active.size,0);
 await f.put({...first,rate:2000});await assert.rejects(f.call({timeline:{},expectedSignalSha256:pin}),/signal differs/);
 await f.put(first);const restored=await f.call({timeline:{},expectedSignalSha256:pin.toUpperCase()});assert.equal(restored.timeline.signalSha256,pin);
});
test('identity excludes metadata and trailing bytes; independent data-prefix digest agrees',async t=>{
 const f=await fixture(t),bytes=await f.put(first),a=await f.call({timeline:{}});const metadata=Buffer.from(bytes);metadata[20]^=1;await f.put(Buffer.concat([metadata,Buffer.from('trailing bytes')]));
 const b=await f.call({timeline:{},expectedSignalSha256:a.timeline.signalSha256});assert.equal(b.timeline.signalSha256,a.timeline.signalSha256);assert.notEqual(b.trailingBytes,a.trailingBytes);assert.match(b.timeline.identity,/excludes RIFF metadata/);
 const at=chunkAt(bytes,'data')+8,data=bytes.subarray(at,at+first.frames*first.channels*first.bits/8);
 const expected=createHash('sha256').update('Exomina WAV signal v1\n').update(JSON.stringify([first.code,first.channels,first.rate,first.bits,first.frames])+'\n').update(data).digest('hex');assert.equal(expected,a.timeline.signalSha256);
});
test('empty WAV has no invented events and retains a reproducible signal identity',async t=>{
 const f=await fixture(t);await f.put({...first,frames:0,quiet:[],full:[]});const r=await f.call({timeline:{}});assert.equal(r.timeline.matchingEvents,0);assert.deepEqual(r.timeline.events,[]);assert.equal(r.timeline.nextFromFrame,null);assert.equal(r.frames,0);
});
test('truncated data and nonfinite samples never produce an event receipt',async t=>{
 const f=await fixture(t),bytes=makeEventWav(first);await f.put(bytes.subarray(0,bytes.length-1));await assert.rejects(f.call({timeline:{}}),/Truncated/);
 const nonfinite=makeEventWav({...first,code:3,bits:64,frames:5,quiet:[],full:[]});nonfinite.writeDoubleLE(Infinity,chunkAt(nonfinite,'data')+8);await f.put(nonfinite);await assert.rejects(f.call({timeline:{}}),/non-finite/);assert.equal(f.tools.active.size,0);
});
test('short handle reads hash only actual bytes and keep absolute frame positions',async t=>{
 const f=await fixture(t);await f.put(AUDIO_EVENT_CASES[2]);const h=await fs.open(path.join(f.workspace,'signal.wav'));try{
  const size=(await h.stat()).size,whole=await inspectWavHandle(h,size,{timeline:{}});
  const short={read:(buffer,offset,length,position)=>h.read(buffer,offset,Math.min(length,7),position)};
  assert.deepEqual(await inspectWavHandle(short,size,{timeline:{}}),whole);
 }finally{await h.close();}
});
test('data before fmt and odd padded chunks do not change signal coordinate identity',async t=>{
 const f=await fixture(t),bytes=await f.put(first),original=await f.call({timeline:{}});
 const formatAt=chunkAt(bytes,'fmt '),dataAt=chunkAt(bytes,'data');const fmt=bytes.subarray(formatAt,dataAt),data=bytes.subarray(dataAt);
 const odd=Buffer.from('JUNK\x01\0\0\0x\0','latin1'),body=Buffer.concat([Buffer.from('WAVE'),odd,data,fmt]),head=Buffer.alloc(8);head.write('RIFF');head.writeUInt32LE(body.length,4);await f.put(Buffer.concat([head,body]));
 const changed=await f.call({timeline:{},expectedSignalSha256:original.timeline.signalSha256});assert.deepEqual(changed.timeline,original.timeline);
});
test('denial, live revocation and stopped chats produce no map and release the active slot',async t=>{
 const denied=await fixture(t,{approve:async()=>false});await denied.put(first);await assert.rejects(denied.call({timeline:{}}),/declined/);assert.equal(denied.tools.active.size,0);
 let checks=0;const revoked=await fixture(t,{live:(_id,file)=>!file||++checks<8});await revoked.put(AUDIO_EVENT_CASES[6]);await assert.rejects(revoked.call({timeline:{}}),/cancelled/);assert.equal(revoked.tools.active.size,0);
});
test('options are captured before an asynchronous approval',async t=>{
 const timeline={minQuietSeconds:.25,limit:1};const f=await fixture(t,{approve:async()=>{timeline.limit=100;timeline.minQuietSeconds=30;return true;}});await f.put(first);
 const r=await f.call({timeline});assert.equal(r.timeline.limit,1);assert.equal(r.timeline.minQuietSeconds,.25);assert.equal(r.timeline.events.length,1);
});
test('all file content is validated even after a page has enough events',async t=>{
 const f=await fixture(t),c={code:3,bits:64,channels:1,rate:1000,frames:40000,full:[[1,2]]},bytes=makeEventWav(c);bytes.writeDoubleLE(NaN,chunkAt(bytes,'data')+8+39999*8);await f.put(bytes);
 await assert.rejects(f.call({timeline:{limit:1}}),/non-finite/);assert.equal(f.tools.active.size,0);
});
test('100-event eight-channel page stays below full serialized 64 KiB budget',async t=>{
 const f=await fixture(t);await f.put({code:3,bits:64,channels:8,rate:384000,frames:60000,extraSample:frame=>frame%600<400?0:-1});
 const r=await f.call({timeline:{minQuietSeconds:.001,limit:100}});assert.equal(r.timeline.events.length,100);assert.equal(r.timeline.matchingEvents,200);assert.equal(r.timeline.truncated,true);assert.ok(Buffer.byteLength(JSON.stringify(r))<65536);
});
test('different locations can have identical legacy evidence: reverse PCM8 frames',async t=>{
 const f=await fixture(t),bytes=await f.put(first),legacy=await f.call({}),before=await f.call({timeline:{}});
 const reversed=Buffer.from(bytes),at=chunkAt(reversed,'data')+8;reversed.subarray(at,at+first.frames).reverse();await f.put(reversed);
 assert.deepEqual(await f.call({}),legacy);const after=await f.call({timeline:{}});
 assert.deepEqual(eventTriples(after),[['quiet',0,400],['full-scale',598,600],['quiet',700,1000]]);assert.notDeepEqual(after.timeline.events,before.timeline.events);assert.notEqual(after.timeline.signalSha256,before.timeline.signalSha256);
});
test('normal schema discovery carries optional arguments, ordinary authorization is unchanged and pipeline stays excluded',async t=>{
 const f=await fixture(t);await f.put(first);const discovery=new ScopedToolDiscovery({getCatalog:()=>[AUDIO_INSPECT_TOOL],getScope:()=> 'synthetic-run',getEligible:()=>true,evaluate:()=>({decision:'ask'})});
 const ref=(await discovery.discover({query:'audio_inspect'},'synthetic')).results[0].ref,detail=await discovery.details({ref},'synthetic');
 assert.deepEqual(detail.inputSchema,AUDIO_INSPECT_TOOL.inputSchema);assert.ok(detail.inputSchema.properties.expectedSignalSha256);assert.equal(detail.execution.requiresOrdinaryAuthorization,true);
 await f.call({timeline:{}});assert.deepEqual(hostAction('audio_inspect',{path:'signal.wav',timeline:{}}),{kind:'read',tool:'audio_inspect',target:'signal.wav'});assert.equal(f.approvals.length,1);assert.equal(PIPELINE_READ_TOOLS.includes('audio_inspect'),false);
});
for(const [code,bits,quietEdge,loudEdge,belowRail,rail] of [
 [1,8,0,1/128,126/128,127/128],[1,16,32/32768,33/32768,32766/32768,32767/32768],
 [1,24,8388/8388608,8389/8388608,8388606/8388608,8388607/8388608],
 [1,32,2147483/2147483648,2147484/2147483648,2147483646/2147483648,2147483647/2147483648],
 [3,32,.0009999999310821295,.001,.9999999403953552,1],[3,64,.001,.0010000000000000002,1-Number.EPSILON,1]
])test('measured threshold and both rails at format boundaries '+code+':'+bits,async t=>{
 const f=await fixture(t),samples=[0,quietEdge,-quietEdge,loudEdge,belowRail,rail,-1,.25];
 await f.put({code,bits,channels:1,rate:1000,frames:samples.length,extraSample:frame=>samples[frame]});
 const r=await f.call({timeline:{minQuietSeconds:.001}});assert.deepEqual(eventTriples(r),[['quiet',0,3],['full-scale',5,7]]);
});
test('timeline file replacement while approval is open is refused',async t=>{
 let f;f=await fixture(t,{approve:async()=>{await fs.rename(path.join(f.workspace,'signal.wav'),path.join(f.workspace,'prior.wav'));await f.put(first);return true;}});await f.put(first);
 await assert.rejects(f.call({timeline:{}}),/changed while approval/);assert.equal(f.tools.active.size,0);
});
test('timeline rejects a detected change between sample buffers before returning mixed evidence',async t=>{
 let f,checks=0,bytes;f=await fixture(t,{live:(_id,file)=>{if(file&&++checks===8){const changed=Buffer.from(bytes);changed[changed.length-1]^=1;writeFileSync(file,changed);utimesSync(file,new Date(),new Date(Date.now()+5000));}return true;}});bytes=await f.put(AUDIO_EVENT_CASES[6]);
 await assert.rejects(f.call({timeline:{}}),/changed during/);assert.equal(f.tools.active.size,0);
});
test('cancellation during approval releases the slot for a later explicit call',async t=>{
 let live=true,firstApproval=true;const f=await fixture(t,{live:()=>live,approve:async()=>{if(firstApproval){live=false;firstApproval=false;}return true;}});await f.put(first);
 await assert.rejects(f.call({timeline:{}}),/cancelled/);assert.equal(f.tools.active.size,0);live=true;assert.deepEqual(eventTriples(await f.call({timeline:{}})),first.expected);
});
