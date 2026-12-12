import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {normalizeAppearance,validateAppearance} from '../../desktop/themes.mjs';
import {beginSettingsTransaction} from '../../desktop/runtime-settings-transaction.mjs';
import {createCoalescedRefresh} from '../../src/coalesced-refresh.js';
import {applyAppearance} from '../../src/appearance.js';
import {createAppearanceUpdates} from '../../src/appearance-updates.js';
import {createUsageUpdates} from '../../src/usage-updates.js';
import {createChatReadUpdates} from '../../src/chat-read-updates.js';
import {refreshAppState,createSettingsActions} from '../../src/app-settings-actions.js';
import {normalizeRules} from '../../desktop/permissions.mjs';
import {spellcheckSettings} from '../../desktop/spellcheck.mjs';
import {normalizeSounds} from '../../desktop/sound-settings.mjs';
import {normalizeModelPreferences} from '../../desktop/model-preferences.mjs';

export const plain=value=>JSON.parse(JSON.stringify(value));
export const turn=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
function documentFixture(){
 const properties=new Map(),classes=new Set();
 const root={dataset:{},style:{setProperty:(key,value)=>properties.set(key,value),removeProperty:key=>properties.delete(key)},classList:{add:value=>classes.add(value),remove:value=>classes.delete(value)}};
 return {root,properties,document:{documentElement:root,baseURI:'https://example.invalid/',querySelector:()=>({setAttribute:()=>{}})}};
}

// Production renderer actions/coordinators and appearance application. React
// scheduling, IPC and the bounded host below are synthetic. This does not
// qualify main's settings dispatcher, native appearance, or installed behavior.
export function appearanceFixture({appearance={},autoRefresh=false,deferSetters=false}={}){
 const initial={appearance:normalizeAppearance(appearance),provider:'codex',sounds:{enabled:true},spellcheck:{enabled:true},modelPreferences:{}};
 const store={state:{settings:plain(initial)},save:async()=>{}};
 let persisted=plain(initial),data={settings:plain(initial),conversations:[],connections:[],usage:{}},error='',busy='',loading=false;
 const calls=[],writes=[],events=[],errors=[],snapshots=[],native=[],queue=[];
 const callScope=new AsyncLocalStorage(),commits=new Set(),replies=new Set();
 store.save=async()=>{
  const call=callScope.getStore();assert.ok(call,'persistence is scoped to a dispatch');
  call.writeEntered=true;writes.push(plain(store.state.settings));
  await call.writeGate.promise;
  if(call.failure&&!call.failedOnce){call.failedOnce=true;throw Error(call.failure);}
  persisted=plain(store.state.settings);
 };
 const surface=documentFixture(),noop=()=>{},ref=current=>({current});
 const appearanceUpdates=ref(createAppearanceUpdates(initial.appearance)),usageUpdates=createUsageUpdates(),chatUpdates=createChatReadUpdates();
 const dataRef=ref(data),pendingModelPreferences=ref(null),appearanceSaves=ref(Promise.resolve()),modelPreferenceSaves=ref(Promise.resolve());
 const setError=value=>{error=value;if(value)errors.push(value);};
 function paint(){
  const savedDocument=globalThis.document,savedWindow=globalThis.window,savedStorage=globalThis.localStorage;
  globalThis.document=surface.document;globalThis.window={dispatchEvent:noop};globalThis.localStorage={setItem:noop};
  try{if(!loading)applyAppearance(normalizeAppearance(data.settings.appearance),{animate:false});}
  finally{globalThis.document=savedDocument;globalThis.window=savedWindow;globalThis.localStorage=savedStorage;}
  snapshots.push({appearance:plain(data.settings.appearance),theme:surface.root.dataset.theme,size:surface.properties.get('--reading-size'),provider:data.settings.provider});
 }
 function applySetter(change){data=typeof change==='function'?change(data):change;dataRef.current=data;paint();}
 const setData=change=>{if(deferSetters)queue.push(change);else applySetter(change);};
 function flush(){while(queue.length)applySetter(queue.shift());}
 const emit=event=>{events.push(plain(event));if(autoRefresh&&event.type==='state.changed')refresh();};
 const applyNativeAppearance=()=>native.push(plain(store.state.settings.appearance));
 // Deliberately limited simulated host. Shared normalizers and transaction
 // ownership are real imports, but this is not a copy/evaluation of main.
 async function invokeHost(payload){
  const allowed=new Set(['appearance','sounds','permissionRules','spellcheck','modelPreferences','model','provider']);
  assert.ok(Object.keys(payload).every(key=>allowed.has(key)),'unsupported synthetic settings field');
  const transaction = await beginSettingsTransaction(store.state.settings, payload);
  try{
   if('appearance'in payload){store.state.settings.appearance=validateAppearance(payload.appearance,store.state.settings.appearance);applyNativeAppearance();}
   if('sounds'in payload)store.state.settings.sounds=normalizeSounds(payload.sounds);
   if('permissionRules'in payload)store.state.settings.permissionRules=normalizeRules(payload.permissionRules);
   if('spellcheck'in payload)store.state.settings.spellcheck=spellcheckSettings({...store.state.settings.spellcheck,...payload.spellcheck});
   if('modelPreferences'in payload)store.state.settings.modelPreferences=normalizeModelPreferences(payload.modelPreferences);
   if('model'in payload){assert.equal(typeof payload.model,'string');store.state.settings.model=payload.model;}
   if('provider'in payload){assert.equal(payload.provider,'codex');store.state.settings.provider=payload.provider;}
   await store.save();emit({type:'state.changed'});transaction.commit();return store.state.settings;
  }catch(error){
   await transaction.rollback({persist:()=>store.save(),onRestore:()=>{if('appearance'in payload)applyNativeAppearance();emit({type:'state.changed'});}});
   throw error;
  }
 }
 const api={invoke:async(method,payload)=>{
  const call={method,payload:payload===undefined?undefined:plain(payload),gate:gate(),writeGate:gate(),writeEntered:false,replyReady:false,result:null,failure:null};
  calls.push(call);
  if(commits.has(calls.length-1))call.writeGate.resolve();
  if(replies.has(calls.length-1))call.gate.resolve();
  if(method==='bootstrap'){
   call.result={settings:plain(store.state.settings),conversations:[],connections:[],spellcheck:plain(store.state.settings.spellcheck),usage:plain(data.usage)};
   call.replyReady=true;await call.gate.promise;
   if(call.failure)throw Error(call.failure);
   return plain(call.result);
  }
  assert.equal(method,'settings.save','only synthetic settings and bootstrap are allowed');
  try{call.result=plain(await callScope.run(call,()=>invokeHost(plain(payload))));}
  catch(error){call.replyReady=true;throw error;}
  call.replyReady=true;await call.gate.promise;
  if(call.transportFailure)throw Error(call.transportFailure);
  return plain(call.result);
 }};
 const refresh=createCoalescedRefresh(()=>refreshAppState({
  api,setLoading:value=>{loading=value;},appearanceUpdates,usageUpdates,chatUpdates,isDesktop:true,selectedRef:ref(null),windowFlag:()=>({}),dataRef,pendingModelPreferences,runsRef:ref({}),
  setRuns:noop,setQueues:noop,setConnectorForms:noop,setApprovals:noop,setTitlesPending:noop,setNotice:noop,setError,setData,mergeChatSnapshot:(_before,next)=>next,displayError:value=>value.message||String(value)
 }));
 // Synthetic UI action boundary; tests here qualify the imported settings
 // functions, not App's generic busy/error wrapper.
 const act=async(name,fn)=>{busy=name;setError('');try{return await fn();}catch(error){setError(error.message||String(error));}finally{busy='';}};
 const actions=createSettingsActions({api,act,appearanceUpdates,appearanceSaves,modelPreferenceSaves,pendingModelPreferences,setData,setError,refresh,displayError:value=>value.message||String(value)});
 paint();
 return {
  calls,writes,events,errors,snapshots,native,surface,
  change:patch=>actions.saveAppearance(plain(patch)),generic:patch=>actions.saveSettings(plain(patch)),sounds:value=>actions.saveSounds(plain(value)),
  preferences:value=>actions.saveModelPreferences(plain(value)),rules:value=>actions.saveSettingsPatch({permissionRules:plain(value)}),spelling:value=>actions.saveSpellcheck(plain(value)),
  refresh,flush,
  usage:value=>{const reconcile=usageUpdates.event(plain(value));setData(previous=>({...previous,usage:reconcile(previous.usage)}));},
  data:()=>plain(data),host:()=>plain(store.state.settings),persisted:()=>plain(persisted),error:()=>error,busy:()=>busy,
  commit:index=>{commits.add(index);calls[index]?.writeGate.resolve();},
  reply:index=>{replies.add(index);calls[index]?.gate.resolve();},
  fail:(index,message='Synthetic save failure')=>{assert.ok(calls[index],'missing synthetic request '+index);calls[index].failure=message;calls[index].writeGate.resolve();},
  loseReply:(index,message='Synthetic lost reply')=>{assert.ok(calls[index],'missing synthetic request '+index);calls[index].transportFailure=message;calls[index].gate.resolve();},
  external:patch=>{if(patch.appearance)store.state.settings.appearance=validateAppearance(plain(patch.appearance),store.state.settings.appearance);for(const[key,value]of Object.entries(patch))if(key!=='appearance')store.state.settings[key]=plain(value);persisted=plain(store.state.settings);},
  settle:async()=>{
   for(let i=0;i<30;i++){
    const count=calls.length;
    for(const call of calls){call.writeGate.resolve();call.gate.resolve();}
    await new Promise(resolve=>setTimeout(resolve,20));flush();
    if(i>=2&&count===calls.length&&calls.every(call=>call.replyReady))break;
   }
  }
 };
}
