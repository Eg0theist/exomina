// Synthetic fixture only; the production package registry, control loader and
// feature storage writer remain in use. No real chats, accounts or model calls.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {invokeFeatureAction} from '../desktop/feature-actions.mjs';
import {featureDispatchObserver} from './qa-feature-dispatch.mjs';
import {liveFeatureScript,attachLiveFeatureLogic} from './qa-feature-live-logic.mjs';

const damagedText='{"off":{"chats":true}';
const restored={placements:{page:true,panel:false},off:{chats:true},limits:{aiPerDay:3,tasksPerDay:2},autoTasks:false,automations:{poll:{enabled:false}}};
const files=(id,name,liveLogic)=>[
  {name:'exomina-feature.json',text:JSON.stringify({id,name,description:'Synthetic saved-controls qualification.',version:'1.0.0',apiVersion:2,permissions:{chats:true,notes:true,memory:true,tasks:true,ai:true},app:{page:{file:'page.html',title:name},panel:{file:'page.html',title:name},script:'logic.js',automations:[{id:'poll',title:'Poll',every:15}]}})},
  {name:'page.html',text:'<!doctype html><h1>Synthetic feature</h1>'},
  {name:'logic.js',text:liveLogic?liveFeatureScript:'// Inert synthetic automation; never executed.'}
];
export async function featureHostRecoveryBackend({root,emit=()=>{},liveLogic=false,runtimeRoot}){
  let servers=[];const effects=[],calls=[],events=[],notifications={suppress:false,withheld:0};
  const packages=await new FeaturePackages({root,approve:async()=>true,getServers:()=>servers,saveServers:async value=>{servers=value;},external:{status:[],async disconnect(){},async refresh(){}}}).init();
  for(const [id,name]of [['broken-controls','Unavailable controls'],['healthy-controls','Healthy controls']]){
    const preview=packages.prepare(files(id,name,liveLogic),'fixture');await packages.activate(preview.previewId,'fixture');
  }
  const make=()=>new FeatureSandbox({packages,emit:event=>{events.push(event);if(event.type==='state.changed'&&notifications.suppress){notifications.withheld++;return;}emit(event);},engine:{allowed:()=>true,listChats:()=>{effects.push('chats');return [];}},askAI:async()=>{effects.push('ai');throw Error('No fixture model requests allowed.');}});
  const sandbox=make(),file=sandbox.hostFile('broken-controls');
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,damagedText);
  const {token}=await sandbox.mount({id:'broken-controls',placement:'page'});
  const atomic=sandbox.atomic.bind(sandbox);
  let failControlWrite=false,stopProbe=null;
  const failedControlWrites=[];
  const ownedInvocations=new Set();
  sandbox.atomic=async(...args)=>{
    if(failControlWrite&&args[0]===file){
      failControlWrite=false;
      failedControlWrites.push({controlChange:typeof args[2]==='function',automationEnabled:JSON.parse(args[1]).automations?.poll?.enabled});
      throw Error('Synthetic saved-control write failed.');
    }
    return atomic(...args);
  };
  const fixture={
    sandbox,packages,calls,events,notifications,failedControlWrites,dispatchProbe:featureDispatchObserver(sandbox),
    failNextControlWrite(){failControlWrite=true;},
    installStopProbe({restartFails=false}={}){
      assert.equal(sandbox.running.size,0,'Previous fixture invocation must settle first.');
      stopProbe={invocations:0,restarts:0,signal:null};
      sandbox.logic={
        async invoke(id,kind,name,_args,{signal}){
          assert.equal(id,'broken-controls');assert.equal(kind,'automation');assert.equal(name,'poll');
          const probe=stopProbe;probe.invocations++;probe.signal=signal;
          const pending=new Promise((resolve,reject)=>{
            const abort=()=>reject(Error('Synthetic automation cancelled.'));
            if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
          });
          ownedInvocations.add(pending);
          try{await pending;}finally{ownedInvocations.delete(pending);}
        },
        async restart(id){
          assert.equal(id,'broken-controls');stopProbe.restarts++;
          if(restartFails)throw Error('Synthetic script restart failed.');
        }
      };
    },
    async stopProbeSnapshot(){
      return {invocations:stopProbe.invocations,restarts:stopProbe.restarts,signalAborted:stopProbe.signal?.aborted===true,
        current:(await sandbox.hostView('broken-controls')).automations.poll,
        reopened:(await make().hostView('broken-controls')).automations.poll};
    },
    async controlSnapshot(){return sandbox.hostView('broken-controls');},
    async controlsReopen(){return make().hostView('broken-controls');},
    async invoke(method,payload={}){
      calls.push({method,id:payload.id});
      return invokeFeatureAction(method,payload,{packages,sandbox,
        getConversations:()=>fixture.shell?.store.state.conversations||[{id:'fixture'}],
        isPrivate:id=>fixture.shell?.store.state.conversations.find(chat=>chat.id===id)?.private===true,
        getCurrentTheme:()=>fixture.shell?.store.state.settings.appearance?.theme});
    },
    async damagedProbe(){
      await assert.rejects(sandbox.call(token,'chats.list',{}),{code:'FEATURE_HOST_UNAVAILABLE'});
      await assert.rejects(sandbox.setAccess('broken-controls',{key:'chats',on:true}),{code:'FEATURE_HOST_UNAVAILABLE'});
      assert.equal(await readFile(file,'utf8'),damagedText);assert.deepEqual(effects,[]);
      // The shared transactional own-data writer must still work even while
      // engine controls cannot be read. This is deliberately not a full pause.
      await sandbox.call(token,'storage.set',{key:'board',value:'own data remains available'});
      const fresh=make(),mount=await fresh.mount({id:'broken-controls',placement:'page'});
      assert.equal(await fresh.call(mount.token,'storage.get',{key:'board'}),'own data remains available');
      fresh.unmount(mount.token);
      assert.equal(await readFile(file,'utf8'),damagedText);
      return {engineDenied:true,setterDenied:true,damagedBytesUnchanged:true,engineEffects:effects.length,ownDataReopened:true};
    },
    async restore(){await writeFile(file,JSON.stringify(restored));},
    async recoveredProbe(){
      const view=await sandbox.hostView('broken-controls');assert.equal(view.error,undefined);
      assert.deepEqual(view.access,{chats:false,notes:true,memory:true,tasks:true});assert.deepEqual(view.placements,restored.placements);assert.deepEqual(view.limits,restored.limits);
      assert.equal(view.autoTasks,false);assert.equal(view.automations.poll.enabled,false);assert.equal(view.automations.poll.lastRun,null);
      await assert.rejects(sandbox.call(token,'chats.list',{}),/switched off/);
      assert.deepEqual(effects,[]);
      return {access:view.access,placements:view.placements,limits:view.limits,autoTasks:view.autoTasks,automationEnabled:view.automations.poll.enabled,engineDenied:true};
    },
    async healthyReopen(){
      const fresh=make(),view=await fresh.hostView('healthy-controls');assert.equal(view.access.chats,false);
      return {chatAccessOffAfterFreshSandbox:true};
    },
    async close(){
      for(const run of sandbox.running.values())run.controller.abort();
      await Promise.allSettled([...ownedInvocations]);
      await new Promise(resolve=>setImmediate(resolve));
      for(const mount of [...sandbox.mounts.values()])sandbox.unmount(mount.token);
      await Promise.all([...sandbox.saves.values()]);
      assert.equal(sandbox.running.size,0,'Owned automation invocation did not settle.');
    }
  };
  if(liveLogic)await attachLiveFeatureLogic(fixture,{runtimeRoot});
  return fixture;
}
