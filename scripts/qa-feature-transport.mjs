// QA-only transport composition. Production preload and guard code are imported,
// never copied. The dispatcher remains synthetic and all HTTP(S) stays denied.
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,accept,label,ms=6000){
 const end=Date.now()+ms;
 while(true){const value=await work();if(accept(value))return value;if(Date.now()>=end)throw Error('Feature transport observation timed out: '+label);await wait(20);}
}
// Electron allows one onBeforeRequest listener. The production listener decides
// first; the fixture adds unconditional HTTP(S) isolation. The current production
// guard is synchronous; missing/invalid/multiple callbacks and exceptions deny.
export function composeFeatureQaRequest(guard,record=()=>{}){
 return (details,callback)=>{
  let decision,count=0,failed=false;
  try{guard(details,value=>{count++;decision=value;});}catch{failed=true;}
  const valid=count===1&&decision!==null&&typeof decision==='object'&&!Array.isArray(decision)
   &&Object.keys(decision).every(key=>key==='cancel')&&(decision.cancel===undefined||typeof decision.cancel==='boolean');
  const guardCancelled=valid&&!failed?decision.cancel===true:null;
  const http=/^https?:/i.test(details.url||'');
  const cancel=failed||!valid||guardCancelled===true||http;
  record({url:details.url,guardCancelled,guardFailed:failed||!valid,http,finalCancelled:cancel,guardCallbacks:count});
  callback(cancel?{cancel:true}:{});
 };
}

export function assertFeatureQaTransport(report){
 assert.equal(report?.productionPreload,true,'Production preload must be configured and exercised');
 assert.match(report?.preloadSourceSha256||'',/^[a-f0-9]{64}$/);
 assert.equal(report?.productionGuards,true,'Production guards must be installed');
 assert.equal(report?.channel,'studio:invoke');
 assert.equal(report?.syntheticDispatcher,true);
 assert.equal(report?.qaInvokeHandler,false);
 assert.equal(report?.probe?.passed,true,'Transport probes must finish');
 assert.equal(report.probe.authorizedBackendCalls,1);
 assert.equal(report.probe.rejectedBackendCalls,0);
 assert.equal(report.probe.otherRendererRejected,true);
 assert.equal(report.probe.unexpectedDocumentRejected,true);
 assert.equal(report.probe.ownedEventReceived,true);
 assert.equal(report.probe.otherEventReceived,false);
 assert.equal(report.probe.ownedBridgeFrozen,true);
 assert.equal(report.probe.otherBridgeFrozen,true);
 for(const prefs of [report.preferences,report.probe.otherPreferences]){
  assert.equal(prefs.contextIsolation,true);
  assert.equal(prefs.sandbox,true);assert.equal(prefs.nodeIntegration,false);
  assert.equal(prefs.nodeIntegrationInSubFrames,false);
 }
 assert.ok(report.admitted>0);assert.ok(report.rejected>=2);
 assert.deepEqual(report.requestContract,{syntheticDetails:true,allowedScheme:true,blockedFeatureExternal:true,blockedTopLevelHttp:true,callbacksOnce:true});
 return true;
}

export async function installFeatureQaTransport({window,rendererFile,root,session,ipcMain,invoke,probeCount}){
 const {BrowserWindow}=await import('electron');
 const {guardFeatureNavigation,blockFeatureRequests}=await import('../desktop/feature-host.mjs');
 const rendererUrl=pathToFileURL(rendererFile).href,preload=path.join(root,'desktop/preload.cjs');
 const preloadSourceSha256=createHash('sha256').update(await readFile(preload)).digest('hex');
 const contents=window.webContents;
 let trustedDocument=false,admitted=0,rejected=0,guard;
 const requests=[],navigation=[],rejections=[];
 const record=row=>{requests.push(row);if(requests.length>48)requests.shift();};
 blockFeatureRequests({webRequest:{onBeforeRequest:handler=>{guard=handler;session.webRequest.onBeforeRequest(composeFeatureQaRequest(handler,record));}}});
 guardFeatureNavigation(contents);
 contents.on('will-frame-navigate',event=>{
  if(event.isMainFrame)return;
  let from='',initiator='';try{from=event.frame?.url||'';}catch{}try{initiator=event.initiator?.url||'';}catch{}
  navigation.push({url:event.url,from,initiator,prevented:typeof event.defaultPrevented==='boolean'?event.defaultPrevented:null});if(navigation.length>32)navigation.shift();
 });
 contents.on('did-start-navigation',details=>{if(details.isMainFrame&&!details.isSameDocument)trustedDocument=false;});
 contents.on('did-frame-navigate',(_event,url,_code,_status,isMainFrame)=>{if(isMainFrame)trustedDocument=url===rendererUrl;});
 contents.on('did-finish-load',()=>{trustedDocument=!contents.isDestroyed()&&contents.mainFrame.url===rendererUrl;});
 ipcMain.handle('studio:invoke',(event,method,payload)=>{
  let reason;
  try{
   if(contents.isDestroyed()||event.sender!==contents)reason='sender';
   else if(!event.senderFrame||event.senderFrame!==contents.mainFrame||event.senderFrame.parent!==null)reason='frame';
   else if(!trustedDocument||event.senderFrame.url!==rendererUrl)reason='document';
  }catch{reason='unavailable';}
  if(reason){rejected++;rejections.push({reason,method:String(method).slice(0,64)});if(rejections.length>24)rejections.shift();throw Error('Untrusted feature QA app frame');}
  admitted++;return invoke(method,payload);
 });
 const preferences=win=>{
  const value=win.webContents.getLastWebPreferences();
  if(typeof value.preload==='string')assert.equal(path.resolve(value.preload),path.resolve(preload));
  return {preloadPathExposed:typeof value.preload==='string',contextIsolation:value.contextIsolation===true,
   sandbox:value.sandbox===true,nodeIntegration:value.nodeIntegration===true,nodeIntegrationInSubFrames:value.nodeIntegrationInSubFrames===true};
 };
 const requestContract=(()=>{
  const check=(details,expectedGuard,expectedFinal)=>{
   let calls=0,receipt;composeFeatureQaRequest(guard,row=>{receipt=row;})(details,value=>{calls++;assert.equal(value.cancel===true,expectedFinal);});
   assert.equal(calls,1);assert.equal(receipt.guardCallbacks,1);assert.equal(receipt.guardCancelled,expectedGuard);assert.equal(receipt.guardFailed,false);
  };
  const source='exomina-feature://m'+'a'.repeat(32)+'/page.html';
  check({url:source,frame:{url:source}},false,false);
  check({url:'https://example.invalid/feature-qa',frame:{url:source}},true,true);
  check({url:'https://example.invalid/feature-qa',frame:{url:rendererUrl}},false,true);
  return {syntheticDetails:true,allowedScheme:true,blockedFeatureExternal:true,blockedTopLevelHttp:true,callbacksOnce:true};
 })();
 const transport={};
 // Keep the report value separate from the callable probe.
 let probeReport;
 transport.snapshot=()=>({productionPreload:true,preloadFile:'desktop/preload.cjs',preloadSourceSha256,preloadEvidence:'constructor path and source hash, exercised real bridge; runtime preferences may omit path',productionGuards:true,channel:'studio:invoke',syntheticDispatcher:true,qaInvokeHandler:false,
  preferences:preferences(window),probe:probeReport,requestContract,admitted,rejected,rejections:[...rejections],requests:[...requests],navigation:[...navigation]});
 transport.probe=async()=>{
  await until(()=>trustedDocument,Boolean,'initial trusted document');
  const marker=randomUUID(),before=probeCount();
  const ownedBridgeFrozen=await contents.executeJavaScript('Object.isFrozen(window.studio)');
  assert.equal(ownedBridgeFrozen,true);
  assert.deepEqual(await contents.executeJavaScript('studio.invoke("qa.transport.probe",'+JSON.stringify({marker})+')'),{marker});
  assert.equal(probeCount(),before+1);
  const afterAuthorized=probeCount();
  let other;
  try{
   other=new BrowserWindow({show:false,width:300,height:200,webPreferences:{preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
   other.webContents.setWindowOpenHandler(()=>({action:'deny'}));
   await other.loadURL('data:text/html,<title>Feature transport negative</title>');
   const otherBridgeFrozen=await other.webContents.executeJavaScript('Object.isFrozen(window.studio)');
   assert.equal(otherBridgeFrozen,true);
   const invokeProbe='studio.invoke("qa.transport.probe",{}).then(()=>({rejected:false}),error=>({rejected:true,message:error.message}))';
   const foreign=await other.webContents.executeJavaScript(invokeProbe);
   assert.equal(foreign.rejected,true);assert.match(foreign.message,/Untrusted feature QA app frame/);assert.equal(probeCount(),afterAuthorized);
   const subscribe='window.qaTransportEvents=[];window.qaTransportOff=studio.onEvent(event=>{if(event.type==="qa.transport.event")qaTransportEvents.push(event.marker)});true';
   await contents.executeJavaScript(subscribe);await other.webContents.executeJavaScript(subscribe);
   contents.send('studio:event',{type:'qa.transport.event',marker});
   await until(()=>contents.executeJavaScript('qaTransportEvents.slice()'),rows=>rows.length===1&&rows[0]===marker,'owned event');
   assert.deepEqual(await other.webContents.executeJavaScript('qaTransportEvents.slice()'),[]);
   const otherPreferences=preferences(other);
   await contents.executeJavaScript('qaTransportOff();true');
   await window.loadURL('data:text/html,<title>Unexpected feature QA document</title>');
   const unexpected=await contents.executeJavaScript(invokeProbe);
   assert.equal(unexpected.rejected,true);assert.match(unexpected.message,/Untrusted feature QA app frame/);assert.equal(probeCount(),afterAuthorized);
   assert.ok(rejections.some(row=>row.reason==='sender'&&row.method==='qa.transport.probe'));
   assert.ok(rejections.some(row=>row.reason==='document'&&row.method==='qa.transport.probe'));
   await window.loadFile(rendererFile);
   await until(()=>trustedDocument,Boolean,'restored trusted document');
   probeReport={passed:true,authorizedBackendCalls:1,rejectedBackendCalls:probeCount()-afterAuthorized,otherRendererRejected:true,unexpectedDocumentRejected:true,
    ownedEventReceived:true,otherEventReceived:false,ownedBridgeFrozen,otherBridgeFrozen,otherPreferences,directSubframeIpc:'unexercised: production subframes have no studio bridge'};
   assertFeatureQaTransport(transport.snapshot());
   return probeReport;
  }finally{if(other&&!other.isDestroyed())other.destroy();}
 };
 transport.probeFeatureFrame=async()=>{
  const find=()=>contents.mainFrame.framesInSubtree.find(frame=>frame!==contents.mainFrame&&frame.url.startsWith('exomina-feature:'));
  const frame=await until(find,Boolean,'feature frame'),original=frame.url;
  assert.equal(await frame.executeJavaScript('typeof window.studio'),'undefined');
  const allowed=original+(original.includes('?')?'&':'?')+'qa_transport=reload',start=navigation.length;
  await frame.executeJavaScript('setTimeout(()=>location.assign('+JSON.stringify(allowed)+'),0);true');
  await until(()=>navigation.slice(start),rows=>rows.some(row=>row.url===allowed),'same-mount navigation');
  const current=await until(find,value=>value?.url===allowed,'reloaded feature frame');
  await until(()=>current.executeJavaScript('({href:location.href,ready:document.readyState})'),value=>value.href===allowed&&value.ready==='complete','reload committed document');
  const outside='exomina-feature://m'+'0'.repeat(32)+'/page.html';
  await current.executeJavaScript('setTimeout(()=>location.assign('+JSON.stringify(outside)+'),0);true');
  await until(()=>navigation.slice(start),rows=>rows.some(row=>row.url===outside),'external feature navigation attempt');
  await wait(100);
  assert.equal(find()?.url,allowed,'Feature must remain on its admitted mount after external navigation: '+JSON.stringify(navigation.slice(start)));
  assert.equal(await find().executeJavaScript('typeof window.studio'),'undefined');
  assert.ok(requests.some(row=>row.url===allowed&&row.guardCancelled===false&&row.finalCancelled===false));
  assert.ok(navigation.slice(start).some(row=>row.url===outside&&row.prevented===true));
  return {passed:true,bridgeAbsent:true,allowedSameMount:true,blockedOtherMountNavigation:true,realAllowedRequest:true,directSubframeIpc:false};
 };
 return transport;
}
