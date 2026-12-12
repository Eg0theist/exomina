// Synthetic data only. Real FeaturePackages, FeatureSandbox and filesystem saves.
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {readFile} from 'node:fs/promises';

const deferred=()=>{let resolve;const promise=new Promise(ok=>{resolve=ok;});return {promise,resolve};};
const featurePage=`<!doctype html><meta charset="utf-8"><style>body{background:#151924;color:#edf1ff;font:16px system-ui;padding:24px}textarea{display:block;width:85%;height:90px;margin:12px 0}button{padding:8px;margin:4px}output,pre{display:block;white-space:pre-wrap;margin:12px 0}</style>
<h1>Storage board</h1><label>Board text<textarea id="text"></textarea></label><button id="save">Save board</button><button id="read">Read saved board</button><button id="burst">Save 24 cards</button><output id="status">Loading</output><pre id="value"></pre>
<script>(async()=>{await exomina.ready();const status=document.querySelector('#status'),value=document.querySelector('#value'),text=document.querySelector('#text');
const show=async(fn,success)=>{status.textContent='Saving';try{await fn();status.textContent=success;}catch(e){status.textContent='Save failed: '+e.message;}};
document.querySelector('#save').onclick=()=>show(()=>exomina.storage.set('board',text.value),'Saved board');
document.querySelector('#read').onclick=async()=>{window.qaRead='waiting';try{value.textContent=JSON.stringify(await exomina.storage.get('board'));window.qaRead='done';}catch(e){value.textContent=e.message;window.qaRead='failed';}};
document.querySelector('#burst').onclick=()=>show(()=>Promise.all(Array.from({length:24},(_,i)=>exomina.storage.set('card-'+i,{i,text:'card '+i}))),'Saved 24 cards');
window.qaClicks=[];document.addEventListener('click',event=>window.qaClicks.push({id:event.target.id,at:Date.now()}),true);status.textContent='Ready';})().catch(e=>{document.querySelector('#status').textContent=e.message;});</script>`;
const files=version=>[{name:'exomina-feature.json',text:JSON.stringify({id:'storage-board',name:'Storage board',description:'Synthetic save qualification.',version,apiVersion:2,app:{page:{file:'page.html',title:'Storage board'}}})},{name:'page.html',text:featurePage}];

export async function featureStorageBackend({root,emit=()=>{}}){
  let servers=[];
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  const sandbox=new FeatureSandbox({packages,emit});
  const install=async version=>{const preview=packages.prepare(files(version),'fixture');await packages.activate(preview.previewId,'fixture');sandbox.sync();};
  await install('1.0.0');
  const original=sandbox.atomic.bind(sandbox),gates=[];let hold=null,fail=false,entered=0,writes=0;const calls=[];
  sandbox.atomic=async(...args)=>{
    if(args[0]===sandbox.storeFile('storage-board')){
      writes++;entered++;const gate=hold;hold=null;if(gate)await gate.promise;
      if(fail){fail=false;throw Error('Synthetic feature storage write failed');}
    }
    return original(...args);
  };
  return {
    sandbox,packages,install,
    hold(){const gate=deferred();hold=gate;gates.push(gate);return entered;},
    release(){for(const gate of gates.splice(0))gate.resolve();},
    failNext(){fail=true;},
    stats(){return {entered,writes,calls};},
    async saved(){return JSON.parse(await readFile(sandbox.storeFile('storage-board'),'utf8'));},
    async fresh(){const other=new FeatureSandbox({packages}),mount=await other.mount({id:'storage-board',placement:'page'});return other.call(mount.token,'storage.get',{key:'board'});},
    preview(){const preview=packages.prepare(files('1.2.0'),'fixture');return {previewId:preview.previewId,conversationId:'fixture'};},
    async invoke(method,payload={}){
      calls.push({method,token:payload.token,storageMethod:payload.method,key:payload.args?.key});
      if(method==='features.mount')return sandbox.mount({...payload,owner:payload.conversationId});
      if(method==='features.unmount')return sandbox.unmount(payload.token);
      if(method==='features.bridge')return sandbox.call(payload.token,payload.method,payload.args);
      throw Error('Unexpected fixture call: '+method);
    },
    async close(){this.release();await Promise.all([...sandbox.saves.values()]);}
  };
}
