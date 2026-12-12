import {createHash} from 'node:crypto';
import {setImmediate as tick} from 'node:timers/promises';
import {ImageSupport} from '../../desktop/image-support.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
export function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(check){for(let n=0;n<50;n++){if(check())return;await tick();}throw Error('Synthetic boundary was not reached.');}
function classify(error){
 const text=String(error?.message||error);
 if(/could not safely save/.test(text))return 'save-failure';
 if(/did not return an image/.test(text))return 'empty';
 if(/stopp|no longer running/i.test(text))return 'stopped';
 return 'other-error';
}
export function outcome(work){return work.then(value=>({status:'success',text:value.content?.[0]?.text||''}),error=>({status:classify(error),text:error.message}));}
function status(work){return work.then(()=> 'success',error=>classify(error));}
export function fixture({storeFailure='',publishFailure='',gateStage=''}={}){
 const runs=new Map([['parent',{message:{id:'reply-a'},workspaceBinding:{workspace:'/synthetic/project'}}],['other',{message:{id:'reply-b'}}]]);
 const requests=[],published=[],events=[],approvals=[],cancelled=[],reads=[],writes=[];
 const gates=[],boundary=deferred(),release=deferred();let usageChecks=0;
 const assets={put:async(data,{mimeType}={})=>{
   writes.push(data);
   if(gateStage==='storage'){boundary.resolve();await release.promise;}
   if(data===storeFailure)throw Error('PRIVATE_STORAGE_DETAIL');
   return {id:digest(data),sha256:digest(data),bytes:Buffer.byteLength(data),mimeType:mimeType||'image/png'};
 },get:async id=>{reads.push(id);return null;}};
 const providers={cancel:id=>cancelled.push(id),run:async input=>{
   const gate=deferred();requests.push(input);gates.push(gate);await gate.promise;return {text:''};
 }};
 const host=new ImageSupport({assets,getRun:id=>runs.get(id),getWorkspace:()=>'/synthetic/fallback',getProviders:()=>providers,isConnected:()=>true,
   checkUsage:async()=>{usageChecks++;if(gateStage==='usage-first'&&usageChecks===1||gateStage==='usage-second'&&usageChecks===2){boundary.resolve();await release.promise;}return true;},
   approve:async request=>{approvals.push(request);if(gateStage==='approval'){boundary.resolve();await release.promise;}return true;},
   publish:async(id,attachment)=>{if(attachment.id===digest(publishFailure))throw Error('PRIVATE_PUBLICATION_DETAIL');published.push({id,attachment,owner:runs.get(id)?.message.id});},
   emit:event=>events.push(event)});
 return {host,runs,requests,published,events,approvals,cancelled,assets,writes,reads,boundary,release,
   start:(label,id='parent')=>outcome(host.call('image_generate',{prompt:label},id)),
   ready:n=>until(()=>requests.length===n),
   emit:(index,data,mimeType='image/png')=>host.handle({type:mimeType==='video/mp4'?'chat.media.generated':'chat.image.generated',conversationId:requests[index].conversationId,dataBase64:data,mimeType}),
   native:(data,mimeType='image/png')=>host.handle({type:mimeType==='video/mp4'?'chat.media.generated':'chat.image.generated',conversationId:'parent',dataBase64:data,mimeType}),
   complete:index=>gates[index].resolve(),
   summary:()=>({publications:published.map(p=>({parent:p.id,id:p.attachment.id,kind:p.attachment.kind,owner:p.owner})),launches:requests.length,approvals:approvals.length,pixelLeak:JSON.stringify(published).includes('dataBase64')}),
 };
}
const resultStatuses=async works=>(await Promise.all(works)).map(r=>r.status);
async function drain(f,ids=['parent']){return Promise.all(ids.map(id=>status(f.host.finish(id))));}
const item=(name,family,expected,run)=>({name,family,expected,run});
export const mediaOwnershipCases=[];

for(const bad of [0,1])for(const emptyFirst of [false,true]){
 const good=1-bad;
 mediaOwnershipCases.push(item('empty sibling '+bad+' / '+(emptyFirst?'empty':'image')+' completes first','empty sibling',
 {outcomes:[bad===0?'empty':'success',bad===1?'empty':'success'],published:[digest('good')],finish:['success']},
 async()=>{
   const f=fixture(),works=[f.start('first'),f.start('second')];await f.ready(2);
   f.emit(good,'good');const first=emptyFirst?bad:good;f.complete(first);await works[first];f.complete(1-first);
   const outcomes=await resultStatuses(works),finish=await drain(f);
   return {actual:{outcomes,published:f.published.map(p=>p.attachment.id),finish},detail:f.summary()};
 }));
}
for(const boundary of ['storage','publication'])for(const bad of [0,1])for(const badFirst of [false,true]){
 const good=1-bad;
 mediaOwnershipCases.push(item(boundary+' failure belongs to '+bad+' / '+(badFirst?'bad':'good')+' event first',boundary+' sibling failure',
 {outcomes:[bad===0?'save-failure':'success',bad===1?'save-failure':'success'],published:[digest('good')],finish:['success']},
 async()=>{
   const f=fixture(boundary==='storage'?{storeFailure:'bad'}:{publishFailure:'bad'}),works=[f.start('first'),f.start('second')];await f.ready(2);
   for(const index of badFirst?[bad,good]:[good,bad])f.emit(index,index===bad?'bad':'good');
   f.complete(0);f.complete(1);const outcomes=await resultStatuses(works),finish=await drain(f);
   return {actual:{outcomes,published:f.published.map(p=>p.attachment.id),finish},detail:f.summary()};
 }));
}
for(const mode of ['image with empty child','video with empty child','failure with valid child','image with video child']){
 const failure=mode==='failure with valid child',childVideo=mode==='image with video child';
 mediaOwnershipCases.push(item('native '+mode,'native sibling',
 {outcomes:[failure?'success':'empty'],published:failure?[digest('good')]:[digest('native'),...(childVideo?[digest('child-video')]:[])],finish:[failure?'save-failure':'success']},
 async()=>{
   const f=fixture(failure?{storeFailure:'bad'}:{}),work=f.start('delegate');await f.ready(1);
   f.native(failure?'bad':'native',mode==='video with empty child'?'video/mp4':'image/png');
   if(failure)f.emit(0,'good');if(childVideo)f.emit(0,'child-video','video/mp4');
   f.complete(0);const outcomes=await resultStatuses([work]),finish=await drain(f);
   return {actual:{outcomes,published:f.published.map(p=>p.attachment.id),finish},detail:f.summary()};
 }));
}
for(const stage of ['usage-first','approval','usage-second','storage']){
 mediaOwnershipCases.push(item('stop during '+stage,'stop boundary',
 {outcomes:['stopped'],published:[],launches:stage==='storage'?1:0,approvals:stage==='usage-first'?0:1,finish:['success']},
 async()=>{
   const f=fixture({gateStage:stage}),work=f.start('pending');
   if(stage==='storage'){await f.ready(1);f.emit(0,'held');f.complete(0);}
   await f.boundary.promise;f.host.cancel('parent');f.runs.delete('parent');f.release.resolve();
   // A broken post-usage guard may still launch: release the synthetic provider so the probe remains finite.
   for(let n=0;n<8;n++){await tick();if(f.requests.length)f.complete(0);}
   const outcomes=await resultStatuses([work]),finish=await drain(f);
   return {actual:{outcomes,published:f.published.map(p=>p.attachment.id),launches:f.requests.length,approvals:f.approvals.length,finish},detail:f.summary()};
 }));
}
for(const mode of ['parallel valid','separate chats','identical images','video only']){
 const separate=mode==='separate chats',video=mode==='video only',identical=mode==='identical images';
 mediaOwnershipCases.push(item(mode,'control',
 {outcomes:video?['empty']:separate?['success','save-failure']:['success','success'],
  publications:video?[{parent:'parent',id:digest('video'),kind:'video',owner:'reply-a'}]:
    separate?[{parent:'parent',id:digest('first'),kind:'image',owner:'reply-a'}]:
      [{parent:'parent',id:digest('first'),kind:'image',owner:'reply-a'},{parent:'parent',id:digest(identical?'first':'second'),kind:'image',owner:'reply-a'}],
  finish:separate?['success','success']:['success'],pixelLeak:false},
 async()=>{
   const f=fixture(separate?{storeFailure:'bad'}:{}),works=[f.start('first')];if(!video)works.push(f.start('second',separate?'other':'parent'));await f.ready(video?1:2);
   f.emit(0,video?'video':'first',video?'video/mp4':'image/png');
   if(!video)f.emit(1,separate?'bad':identical?'first':'second');
   f.complete(0);if(!video)f.complete(1);
   const outcomes=await resultStatuses(works),finish=await drain(f,separate?['parent','other']:['parent']);
   const summary=f.summary();return {actual:{outcomes,publications:summary.publications,finish,pixelLeak:summary.pixelLeak},detail:summary};
 }));
}
