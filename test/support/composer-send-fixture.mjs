import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createDraftStore,updateDraft,restoreDraft,moveDraft} from '../../src/chat-drafts.js';
import {VoiceSession} from '../../src/voice-session.js';

const appSource=await readFile(new URL('../../src/App.jsx',import.meta.url),'utf8');
const start=appSource.indexOf('  async function sendMessage(event, dictated) {');
const end=appSource.indexOf('  function jumpChat(',start);
assert.ok(start>=0&&end>start,'actual App sendMessage markers exist');
export const handlerSource=appSource.slice(start,end);
const plain=value=>JSON.parse(JSON.stringify(value));
export const file=id=>({uploadId:id,name:id+'.txt',kind:'file',bytes:12});
export function deferred(){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}

// Executes the actual App handler and draft store with render-local snapshots.
// VoiceSession.stop is real, with a deferred synthetic host response. No React,
// Electron, microphone, transport, permissions or provider is exercised.
export function composerFixture({id='origin',running=false,voiceActive=true,holdSend=false,sendFailure=null}={}){
 const store=createDraftStore(),calls=[],errors=[],voiceStates=[];
 const shutdown=deferred(),response=deferred();
 let selected=id,attachmentState={},data={conversations:id?[{id,title:'Fixture',messages:[]}]:[]};
 let navigation=0;
 const session=new VoiceSession({
  invoke:(method,payload)=>{calls.push({method,...plain(payload)});return shutdown.promise;},
  current:()=>({settings:{}}),update:value=>voiceStates.push(plain(value)),
  draft:()=>{},send:()=>{},unschedule:()=>{}
 });
 session.mode=voiceActive?'dictation':'';session.sessionId=voiceActive?'synthetic-voice':'';
 const navigationRef={current:0},selectedRef={current:id};
 const invoke=async(method,payload)=>{
  calls.push({method,...plain(payload)});
  if(method==='conversations.discard')return {};
  assert.equal(method,'chat.send');
  if(sendFailure)throw Error(sendFailure);
  if(holdSend)return response.promise;
  return {conversationId:payload.conversationId||'created'};
 };
 function render({dictated,running:busy=running,active=voiceActive}={}){
  const renderId=selected,key=renderId||'new';
  const context={
   temporaryNavigation:navigationRef,selectedRef,draftKey:key,
   draftStore:store,updateDraft,restoreDraft,moveDraft,setDrafts:store.update,
   setDraft:change=>store.update(previous=>updateDraft(previous,key,change)),
   setAttachmentDrafts:change=>{attachmentState=typeof change==='function'?change(attachmentState):change;},
   setSelectedId:change=>{selected=typeof change==='function'?change(selected):change;selectedRef.current=selected;},
   setData:change=>{data=typeof change==='function'?change(data):change;},
   setError:value=>errors.push(value),displayError:error=>error.message||String(error),
   setChatProviderOverrides:()=>{},
   isDesktop:true,privateChat:false,selectedId:renderId,draftPermission:null,draftCouncil:false,setDraftCouncil(){},draftTask:null,draftProject:'',
   draftAttachments:attachmentState[key]||[],attachmentKey:key,
   activeProvider:'synthetic-provider',activeModel:'auto',activeEffort:'',activeSpeed:'',
   selectedModel:null,settings:{},data:{workbench:{}},conversation:renderId?{id:renderId}:null,
   parseComposerCommand:()=>null,temporarySupported:()=>true,
   voice:{active,stop:()=>session.stop()},running:busy,
   uploadLock:{current:false},uploading:false,attachmentFeedback:{report(){},clear(){}},
   transportOnline:true,connection:{},canUseConnection:()=>true,
   api:{invoke},stickRef:{current:false},refresh:async()=>{},
  };
  vm.createContext(context);
  vm.runInContext(handlerSource+'\nglobalThis.submit=sendMessage;',context);
  return {send:()=>context.submit(null,dictated),context};
 }
 return {store,calls,errors,voiceStates,session,shutdown,response,render,
  text:(key,text)=>store.update(previous=>updateDraft(previous,key,text)),
  attach:(key,items)=>{attachmentState={...attachmentState,[key]:items};},
  attachments:()=>plain(attachmentState),selected:()=>selected,data:()=>plain(data),
  navigate:(id)=>{selected=id;selectedRef.current=id;navigationRef.current=++navigation;},
  sends:()=>calls.filter(item=>item.method==='chat.send'),
 };
}
