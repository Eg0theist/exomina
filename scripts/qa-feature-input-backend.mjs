// Synthetic feature and IPC shell. Real package registry, sandbox and durable saves.
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {isFeatureAction,invokeFeatureAction} from '../desktop/feature-actions.mjs';
import {featureDispatchObserver} from './qa-feature-dispatch.mjs';
import {waitingBackend} from './qa-waiting-backend.mjs';
import {directoryPreviewTrials} from './qa-feature-directory-preview.mjs';

export const INPUT_FEATURE_ID='input-board';
const inputPage=`<!doctype html><meta charset="utf-8"><style>body{background:#151924;color:#edf1ff;font:15px system-ui;padding:16px}input{display:block;width:85%;padding:8px;margin:12px 0}button{padding:8px;margin:4px}output,pre{display:block;white-space:pre-wrap}</style>
<h1>Input board</h1><label>Board text<input id="text" autocomplete="off"></label><button id="save">Save board</button><button id="read">Read board</button><output id="status">Loading</output><pre id="value"></pre><canvas id="paint" width="200" height="32" aria-label="Synthetic saved-board paint receipt" style="display:block"></canvas>
<script>
window.qaInput={documentId:[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join(''),events:[],saves:0};for(const type of ['pointerdown','click','keydown','input'])document.addEventListener(type,event=>{qaInput.events.push({type,id:event.target.id,trusted:event.isTrusted});if(qaInput.events.length>256)qaInput.events.shift();},true);
// Keep hover receipts independent of the clicks, keystrokes and saves under test.
document.addEventListener('pointermove',event=>{
 if(event.isTrusted)qaInput.pointer={id:event.target.id,sequence:(qaInput.pointer?.sequence??0)+1};
},true);
(async()=>{await exomina.ready();const status=document.querySelector('#status'),value=document.querySelector('#value'),text=document.querySelector('#text');
const paint=generation=>{const canvas=document.querySelector('#paint'),ctx=canvas.getContext('2d'),code=location.hostname.slice(1)+qaInput.documentId+generation.toString(16).padStart(8,'0');ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(0,0,200,32);const bits=[...code].flatMap(hex=>[3,2,1,0].map(shift=>(parseInt(hex,16)>>shift)&1));for(let i=0;i<bits.length;i++){const gray=bits[i]?224:32;ctx.fillStyle='rgb('+gray+','+gray+','+gray+')';ctx.fillRect(4+(i%48)*4,4+Math.floor(i/48)*4,4,4);}qaInput.paintCode=code;};
document.querySelector('#save').onclick=async()=>{const supplied=text.value;status.textContent='Saving';try{await exomina.storage.set('board',supplied);qaInput.saves++;qaInput.savedValue=supplied;status.textContent='Saved '+supplied;}catch(e){status.textContent='Failed '+e.message;}};
document.querySelector('#read').onclick=async()=>{const stored=await exomina.storage.get('board');value.textContent=JSON.stringify(stored);if(qaInput.saves>0&&stored===qaInput.savedValue&&status.textContent==='Saved '+stored)paint(qaInput.saves);};
paint(0);
status.textContent='Ready';
})().catch(e=>{document.querySelector('#status').textContent=e.message;});
</script>`;
const files=version=>[
 {name:'exomina-feature.json',text:JSON.stringify({id:INPUT_FEATURE_ID,name:'Input board',description:'Synthetic input lifecycle qualification.',version,apiVersion:2,app:{page:{file:'page.html',title:'Input board'},panel:{file:'page.html',title:'Input board'}}})},
 {name:'page.html',text:inputPage}
];
export async function featureInputBackend({root,emit=()=>{}}){
 const shell=await waitingBackend({profile:path.join(root,'app-data'),emit,observe:event=>{
  if(event.kind==='dispatch'||event.kind==='ipc'&&(event.method==='chat.send'||event.method==='notes.enqueue'||event.method.startsWith('connections.')))throw Error('Unexpected fixture dispatch');
 }});
 shell.store.state.settings.interfaceView='advanced';
 let servers=[];
 const packages=await new FeaturePackages({root:path.join(root,'features'),changed:event=>emit(event||{type:'state.changed'}),getServers:()=>servers,saveServers:async rows=>{servers=rows;},approve:async()=>true,external:{status:[],async disconnect(){},async refresh(){}}}).init();
 const sandbox=new FeatureSandbox({packages,emit});
 const install=async version=>{const preview=packages.prepare(files(version),'content-hit');await packages.activate(preview.previewId,'content-hit');sandbox.sync();emit({type:'state.changed'});};
 await install('1.0.0');
 const calls=[];
 const directoryTrial=directoryPreviewTrials({root,packages,files:files('1.2.0'),owner:'content-hit'});
 return {
  shell,packages,sandbox,calls,install,dispatchProbe:featureDispatchObserver(sandbox),
  async toggle(enabled){await packages.call({action:enabled?'enable':'disable',id:INPUT_FEATURE_ID},'content-hit');sandbox.sync();emit({type:'state.changed'});},
  directoryTrial,
  preview(){return directoryTrial('stable');},
  async fresh(){const reopened=new FeatureSandbox({packages});const mount=await reopened.mount({id:INPUT_FEATURE_ID,placement:'page'});try{return await reopened.call(mount.token,'storage.get',{key:'board'});}finally{reopened.unmount(mount.token);}},
  async saved(){try{return JSON.parse(await readFile(sandbox.storeFile(INPUT_FEATURE_ID),'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}},
  async invoke(method,payload={}){
   calls.push({method,token:payload.token,bridge:payload.method});
   if(isFeatureAction(method))return invokeFeatureAction(method,payload,{packages,sandbox,
    getConversations:()=>shell.store.state.conversations,isPrivate:id=>shell.store.state.conversations.find(chat=>chat.id===id)?.private===true,
    getCurrentTheme:()=>shell.store.state.settings.appearance?.theme});
   if(method.startsWith('features.'))throw Error('Unexpected input fixture feature call: '+method);
   return shell.invoke(null,method,payload);
  },
  async close(){await Promise.all([...sandbox.saves.values()]);await packages.queue;await packages.persistence;await packages.previewSaves;await shell.close();}
 };
}
