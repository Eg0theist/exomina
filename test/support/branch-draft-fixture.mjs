import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createDraftStore,updateDraft,restoreDraft} from '../../src/chat-drafts.js';
import {branchConversation} from '../../desktop/workbench.mjs';
import {Store} from '../../desktop/store.mjs';
import {createChatReadUpdates,readChatDetail} from '../../src/chat-read-updates.js';

const source=await readFile(process.env.EXOMINA_BRANCH_APP_SOURCE || new URL('../../src/App.jsx',import.meta.url),'utf8');
function section(start,end){
 const from=source.indexOf(start),to=source.indexOf(end,from);
 assert.ok(from>=0&&to>from,'actual App source markers exist: '+start);
 return source.slice(from,to);
}
const branch=section('  async function branch(message,index,text)','  function insertPrompt(');
const select=section('  async function selectConversation(item, hit = null)','  async function updateConversation(');
const act=section('  async function act(name, fn)','  async function saveSettings(');
const navigationRefs=section('  const temporaryNavigation = useRef(0);','  const [draftProject,');
const navigation=section('  function newChat(projectId=','  function openTaskSetup(');
const plain=value=>JSON.parse(JSON.stringify(value));
export const file=id=>Object.freeze({uploadId:id,name:id+'.txt',kind:'file',bytes:12});
function gate(){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
export const turn=()=>new Promise(resolve=>setImmediate(resolve));

// Uses the actual App branch/select/action handlers, draft store and backend
// branch function. Only transport/refresh and React setters are controlled.
// No React rendering, IPC, filesystem persistence, provider, or automatic send.
export function branchFixture({drafts={},attachments={},branchFailure=false,getFailure=false,refreshFailure=false}={}){
 const store=createDraftStore(),calls=[],errors=[],selectedSnapshots=[],branchEditStates=[];
 store.update(Object.freeze({...drafts}));
 const backend=new Store('synthetic'); // Constructor only: never init/save.
 const origin=backend.create('codex');origin.id='origin';origin.title='Synthetic branch';
 origin.messages=[
  {id:'u1',role:'user',content:'First question'},
  {id:'a1',role:'assistant',content:'First answer'},
  {id:'u2',role:'user',content:'Earlier prompt',attachments:[file('earlier')]},
  {id:'a2',role:'assistant',content:'Last answer'}
 ];
 const other=backend.create('codex');other.id='other';other.title='Other conversation';
 const beforeOrigin=plain(origin),reply=gate(),refresh=gate(),get=gate();
 let selected='origin',attachmentState=Object.freeze({...attachments}),result,
  data={conversations:plain(backend.state.conversations)},busy='',page='chat',privateDraft=false;
 const notices=[],pages=[];
 const selectedRef={current:selected};
 const setAttachments=change=>{attachmentState=typeof change==='function'?change(attachmentState):change;};
 const api={invoke:async(method,payload)=>{
  calls.push({method,...plain(payload)});
  if(method==='conversations.branch'){
   if(branchFailure)throw Error('Synthetic branch failure');
   result=branchConversation(backend,payload);result.conversation.id='child';
   await reply.promise;
   return plain(result);
  }
  assert.equal(method,'conversations.get','opening a branch must never send');
  if(payload.id==='child'){await get.promise;if(getFailure)throw Error('Synthetic get failure');}
  return plain(backend.conversation(payload.id));
 }};
 const context={
  structuredClone,api,conversation:origin,draftKey:'origin',draftStore:store,selectedRef,
  useRef:value=>({current:value}),page,settingsScrollRequest:{current:0},
  setPage:value=>{page=value;context.page=value;pages.push(value);},
  setNotice:value=>notices.push(value),setConnectionReturn:()=>{},setConnectionTarget:()=>{},
  setDraftTask:()=>{},setDraftProject:()=>{},setDraftPermission:()=>{},setSidebarOpen:()=>{},
  setTimeout:()=>0,composerRef:{current:null},
  setDrafts:store.update,restoreDraft,updateDraft,
  setDraft:(value,key='origin')=>store.update(previous=>updateDraft(previous,key,value)),
  setAttachmentDrafts:setAttachments,
  setBranchEdit:value=>branchEditStates.push(value),
  setSelectedId:value=>{
   selected=typeof value==='function'?value(selected):value;selectedRef.current=selected;
   selectedSnapshots.push({id:selected,text:store.get(selected),attachments:plain(attachmentState[selected]||[])});
  },
  setBusyAction:value=>{busy=value;},setError:value=>{if(value)errors.push(value);},
  displayError:error=>error.message||String(error),
  refresh:async()=>{
   calls.push({method:'bootstrap'});
   await refresh.promise;
   if(refreshFailure)throw Error('Synthetic refresh failure');
   data={...data,conversations:plain(backend.state.conversations)};
  },
  setData:change=>{data=typeof change==='function'?change(data):change;},
  setTaskSetup:()=>{},setTaskPromptVisible:()=>{},cancelChatHitScroll:()=>{},
  setDraftPrivate:value=>{privateDraft=value;},setOpenEpoch:()=>{},setUnread:()=>{},
  pendingChatHit:{current:null},setChatFindHit:()=>{},setChatFindOpen:()=>{},
  setChatFindQuery:()=>{},conversationSummary:chat=>chat
 };
 // The window asks for chats through chat-request.js; a plain request is enough here.
 context.chatRequest=id=>({id});context.windowFlag=()=>({});
 const chatUpdates=createChatReadUpdates(),runsRef={current:{}};
 context.readConversation=(payload,options={})=>readChatDetail({api,payload,chatUpdates,runsRef,selectedRef,setData:context.setData,...options});
 vm.createContext(context);
 vm.runInContext(navigationRefs+'\n'+act+'\n'+navigation+'\n'+select+'\n'+branch+'\nglobalThis.start=branch;globalThis.select=selectConversation;globalThis.openNew=newChat;',context);
 return {
  store,calls,errors,selectedSnapshots,branchEditStates,beforeOrigin,backend,notices,pages,
  start:(text='Edited branch prompt',message='u2')=>context.start({id:message},origin.messages.findIndex(m=>m.id===message),text),
  branchAfterReply:()=>context.start({id:'a2'},3),
  releaseReply:()=>reply.resolve(),releaseRefresh:()=>refresh.resolve(),releaseGet:()=>get.resolve(),
  edit:(key,text)=>store.update(previous=>updateDraft(previous,key,text)),
  attach:(key,items)=>setAttachments(previous=>({...previous,[key]:Object.freeze(items)})),
  attachments:()=>plain(attachmentState),selected:()=>selected,busy:()=>busy,
  result:()=>plain(result),data:()=>plain(data),
  navigate:id=>context.select({id}),
  go:next=>context.navigate(next),newChat:temporary=>context.openNew('',temporary),
  page:()=>page,privateDraft:()=>privateDraft
 };
}
