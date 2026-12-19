import {readFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createDraftStore,updateDraft,restoreDraft,moveDraft} from '../../src/chat-drafts.js';
import {createLargePasteAttachment,largePasteNotice} from '../../src/large-paste.js';
import {ChatUploads} from '../../desktop/chat-uploads.mjs';
import {AssetStore} from '../../desktop/assets.mjs';
import {WorkspaceTools} from '../../desktop/workspace-tools.mjs';

const source=await readFile(process.env.EXOMINA_ATTACHMENT_APP_SOURCE||new URL('../../src/App.jsx',import.meta.url),'utf8');
const main=await readFile(new URL('../../desktop/main.mjs',import.meta.url),'utf8');
const attachmentSource=await readFile(new URL('../../src/ChatAttachments.jsx',import.meta.url),'utf8');
function section(text,start,end){
 const from=text.indexOf(start),to=text.indexOf(end,from);
 assert.ok(from>=0&&to>from,'actual source markers exist: '+start);
 return text.slice(from,to);
}
const sendSource=section(source,'  async function sendMessage(event, dictated) {','  function jumpChat(');
const addSource=section(source,'  async function addAttachments(files) {','  function pasteAttachments(');
const pasteSource=section(source,'  function pasteAttachments(event) {','  async function sendMessage(');
const base64Source=section(attachmentSource,'export function fileBase64(file) {','export function AttachmentDraft(').replace('export function','function');
const putSource=section(main,"    case 'attachment.put':","    case 'asset.save':");
const lockSource=source.match(/  const uploadLock = useRef\([^\n]+/)[0];
const picker=source.match(/onChange=\{(event => \{ addAttachments\(event.target.files\); event.target.value = ''; \})\}/)?.[1];
const drop=source.match(/onDrop=\{(event => \{ if \(isDesktop && event.dataTransfer.files.length\) \{ event.preventDefault\(\); addAttachments\(event.dataTransfer.files\); \} \})\}/)?.[1];
const button=source.split('\n').find(line=>line.includes('aria-label="Attach files"'));
const disabled=button?.match(/disabled=\{([^}]+)\}/)?.[1];
assert.ok(picker&&drop&&disabled,'actual picker/drop/attach-button expressions exist');
const plain=value=>JSON.parse(JSON.stringify(value));
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
export function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
export function file(name='follow-up.txt',body='Synthetic follow-up',options={}){
 const bytes=Buffer.isBuffer(body)?body:Buffer.from(body);
 return {name,size:bytes.length,type:name.endsWith('.png')?'image/png':'text/plain',base64:bytes.toString('base64'),...options};
}

// Runs actual upload/send handlers, picker/drop/paste callbacks, fileBase64 and
// attachment.put dispatch with the real upload/workspace/asset backend. FileReader,
// React setters and chat-send transport are controlled. No React render, Electron,
// native picker, clipboard, real provider or account is exercised.
export async function attachmentFixture(t,{id=null,privateChat=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'exomina-attachment-transition-'));
 const dataDir=path.join(root,'data'),workspace=path.join(root,'workspace');
 await mkdir(dataDir);await mkdir(workspace);
 const settings={workspace},assets=new AssetStore(dataDir);await assets.init();
 const workspaceTools=new WorkspaceTools({dataDir,getSettings:()=>settings,approve:async()=>true});
 const backend=new ChatUploads({dataDir,assets,workspaceTools});await backend.init();
 t.after(async()=>{assets.close();await rm(root,{recursive:true,force:true});});
 const host=vm.createContext({chatUploads:backend});
 vm.runInContext("globalThis.put=payload=>{switch('attachment.put'){"+putSource+"}};",host);
 const store=createDraftStore(),calls=[],errors=[],reads=[],uploads=[],sends=[],attachmentUpdates=[],uploadStates=[];
 let selected=id,attachmentState={},data={conversations:id?[{id,messages:[]}]:[]},uploading=false,paused=false,navigation=0;
 const selectedRef={current:id},navigationRef={current:0};
 const refs=vm.createContext({useRef:initial=>({current:initial})});
 vm.runInContext(lockSource+'\nglobalThis.lock=uploadLock;',refs);
 const lock=refs.lock;
 function updateAttachments(change){
  const apply=()=>{
   const previous=attachmentState,next=typeof change==='function'?change(previous):change;
   attachmentState=next;
  };
  if(paused)attachmentUpdates.push(apply);else apply();
 }
 class Reader{
  readAsDataURL(input){
   const entry={input,done:false,finish:()=>{
    if(entry.done)return;entry.done=true;
    if(input.readFailure)this.onerror();
    else {this.result='data:'+input.type+';base64,'+input.base64;this.onload();}
   }};
   reads.push(entry);
   if(!input.deferRead)queueMicrotask(entry.finish);
  }
 }
 function invoke(method,payload){
  calls.push({method,...plain(payload)});
  if(method==='attachment.put'){
   const response=deferred(),stored=host.put(payload),entry={payload:plain(payload),response,stored};
   uploads.push(entry);
   return Promise.all([stored,response.promise]).then(([attachment])=>attachment);
  }
  if(method==='chat.send'){
   backend.resolve(payload.attachments);
   const response=deferred();sends.push({payload:plain(payload),response});return response.promise;
  }
  if(method==='conversations.discard')return Promise.resolve({});
  throw Error('Unexpected method: '+method);
 }
 function render({isPrivate=privateChat,running=false,isDesktop=true,voiceActive=false}={}){
  const renderId=selected,key=renderId||(isPrivate?'new-private':'new');
  const context={
   draftKey:key,attachmentKey:key,draftAttachments:attachmentState[key]||[],
   selectedId:renderId,selectedRef,temporaryNavigation:navigationRef,
   draftStore:store,setDrafts:store.update,updateDraft,restoreDraft,moveDraft,
   setDraft:change=>store.update(previous=>updateDraft(previous,key,change)),
   setAttachmentDrafts:updateAttachments,uploadLock:lock,uploading,
   attachmentFeedback:{report(){},clear(){}},
   setUploading:value=>{uploading=value;uploadStates.push(value);},
   setSelectedId:change=>{selected=typeof change==='function'?change(selected):change;selectedRef.current=selected;},
   setData:change=>{data=typeof change==='function'?change(data):change;},
   setError:value=>{if(value)errors.push(value);},setNotice:()=>{},displayError:error=>error.message||String(error),
   setChatProviderOverrides:()=>{},setDraftPermission:()=>{},setDraftTask:()=>{},setTaskSetupDraft:()=>{},
   isDesktop,privateChat:isPrivate,running,
   draftPermission:null,draftCouncil:false,setDraftCouncil(){},draftTask:null,draftProject:'',activeProvider:'synthetic-provider',activeModel:'auto',
   activeEffort:'',activeSpeed:'',selectedModel:null,settings,data:{workbench:{}},
   conversation:renderId?{id:renderId}:null,parseComposerCommand:()=>null,temporarySupported:()=>true,
   transportOnline:true,connection:{},canUseConnection:()=>true,api:{invoke},stickRef:{current:false},
   voice:{active:voiceActive,stop:async()=>{}},refresh:async()=>{},FileReader:Reader,
   quotePaste:()=>null,createLargePasteAttachment,largePasteNotice,document:{execCommand:()=>false},requestAnimationFrame:()=>{}
  };
  vm.createContext(context);
  vm.runInContext(base64Source+'\n'+addSource+'\n'+pasteSource+'\n'+sendSource+
   '\nglobalThis.add=addAttachments;globalThis.send=sendMessage;globalThis.paste=pasteAttachments;'+
   '\nglobalThis.pick='+picker+';globalThis.drop='+drop+';globalThis.attachDisabled=()=>('+disabled+');',context);
  return {context,add:context.add,send:()=>context.send(),paste:context.paste,pick:context.pick,drop:context.drop,attachDisabled:context.attachDisabled};
 }
 return {root,workspace,backend,assets,store,calls,errors,reads,uploads,sends,lock,uploadStates,render,
  edit:(key,text)=>store.update(previous=>updateDraft(previous,key,text)),
  attach:(key,items)=>updateAttachments(previous=>({...previous,[key]:items})),
  attachments:()=>plain(attachmentState),selected:()=>selected,uploading:()=>uploading,
  navigate:id=>{selected=id;selectedRef.current=id;navigationRef.current=++navigation;},
  pauseAttachmentUpdates:()=>{paused=true;},
  flushAttachmentUpdates:()=>{paused=false;while(attachmentUpdates.length)attachmentUpdates.shift()();},
  releaseUpload:async index=>{uploads[index].response.resolve();return uploads[index].stored;},
  rejectUpload:(index,message='Synthetic upload reply failure')=>uploads[index].response.reject(Error(message)),
  resolveSend:(index=0,id='created')=>sends[index].response.resolve({conversationId:id}),
  rejectSend:(index=0)=>sends[index].response.reject(Error('Synthetic send rejection')),
  async waitUpload(index=0){
   for(let i=0;i<100&&!uploads[index];i++)await turn();
   assert.ok(uploads[index],'expected upload request '+index);return uploads[index].stored;
  }
 };
}
