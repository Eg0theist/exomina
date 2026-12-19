// Actual logic-host qualification only. Synthetic engine data and owned temp files.
import assert from 'node:assert/strict';

export const liveFeatureScript = `
exomina.automations.handle('poll', async () => {
  const run = (await exomina.storage.get('live-starts') || 0) + 1;
  await exomina.storage.set('live-starts', run);
  await exomina.chats.list();
  await exomina.storage.set('live-finished', run);
});
`;
const id='broken-controls',key=id+'\n'+'poll';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const controlObservation=state=>state&&{enabled:state.enabled===true,running:state.running===true,lastStatus:typeof state.lastStatus==='string'?state.lastStatus.slice(0,40):null,lastError:typeof state.lastError==='string'?state.lastError.slice(0,300):null};
const failureObservation=value=>value&&typeof value==='object'?{
  current:controlObservation(value.current),reopened:controlObservation(value.reopened),
  ...Object.fromEntries(['actualHost','entered','gateSettled','frameAborted','runAborted','framePresent','mountPresent','mountAborted'].filter(key=>typeof value[key]==='boolean').map(key=>[key,value[key]])),
  ...Object.fromEntries(['pending','inflight','sequence','suppressed'].filter(key=>Number.isFinite(value[key])).map(key=>[key,value[key]])),
  storedCounters:Object.fromEntries(['live-starts','live-finished'].filter(key=>Number.isFinite(value.stored?.[key])).map(key=>[key,value.stored[key]]))
}:typeof value==='number'&&Number.isFinite(value)?{value}:{};
export async function waitForLiveFeatureLogic(work,accept,timeout=7000,stage='observation'){
  const end=Date.now()+timeout;
  while(true){
    const value=await work();if(accept(value))return value;
    if(Date.now()>=end){
      let observation;
      try{observation=failureObservation(value);}catch{observation={observationUnavailable:true};}
      const label=typeof stage==='string'?stage.slice(0,96):'observation';
      const error=Error('Live logic observation timed out ('+label+'): '+JSON.stringify(observation));
      error.liveLogicObservation={stage:label,...observation};throw error;
    }
    await delay(20);
  }
}
const until=waitForLiveFeatureLogic;

// Do not reopen the control and data files while the fixture is replacing them.
// The SDK acknowledgment tells us when to read, never what to accept.
export async function readCompletedRun(progress,snapshot,sequence,stage){
  await until(progress,value=>value.sequence===sequence&&value.finished===sequence&&
    value.gateSettled&&!value.running&&value.inflight===0,7000,stage);
  const saved=await snapshot();
  assert.equal(saved.sequence,sequence);
  assert.equal(saved.stored['live-finished'],sequence,'A fresh read must confirm the completed run.');
  assert.equal(saved.inflight,0);
  assert.equal(saved.current.running,false);
  return saved;
}

// Loaded in the Electron main fixture only; no fake invoke or restart in positives.
export async function attachLiveFeatureLogic(qa,{runtimeRoot}){
  const {FeatureLogicHost}=await import('../desktop/feature-host.mjs');
  const {sandbox}=qa,logic=new FeatureLogicHost({sandbox,runtimeRoot});
  let gate=null,last=null,sequence=0,suppressed=0;
  const close=qa.close.bind(qa),restart=logic.restart.bind(logic),call=sandbox.call.bind(sandbox);
  // Observe SDK attribution while preserving real dispatch and its return value.
  sandbox.call=(token,method,args,options)=>{
    if(options?.source==='logic'&&method==='chats.list'){
      assert.ok(gate);assert.equal(gate.sdkRequest,undefined);
      gate.sdkRequest={token,method,source:options.source};
    }
    const probe=gate,result=call(token,method,args,options);
    if(options?.source==='logic'&&probe?.sdkRequest?.token===token&&
       (method==='chats.list'||(method==='storage.set'&&args?.key==='live-finished'))){
      result.then(()=>{
        if(method==='storage.set')probe.finished=args.value;
      },error=>{
        const code=String(error?.code||'');
        probe.failure=method+' '+(/^(EPERM|EBUSY|EACCES|ENOENT)$/.test(code)?code:'rejected');
      });
    }
    return result;
  };
  sandbox.engine.listChats=async()=>{
    assert.ok(gate,'An actual script must have an armed synthetic engine gate.');
    assert.equal(gate.entered,false,'Exactly one engine call per admitted run.');
    gate.entered=true;gate.frame=logic.frames.get(id);
    assert.ok(gate.frame,'Engine call must come from a real tracked frame.');
    gate.mount=sandbox.mounts.get(gate.frame.token);
    gate.run=sandbox.running.get(key);
    gate.pending=[...logic.pending.keys()];
    assert.equal(gate.pending.length,1);
    const pending=logic.pending.get(gate.pending[0]);
    assert.equal(pending.id,id);assert.equal(pending.token,gate.frame.token);
    assert.deepEqual(gate.sdkRequest,{token:gate.frame.token,method:'chats.list',source:'logic'});
    assert.ok(gate.run);assert.equal(gate.frame.id,id);
    try{await gate.promise;return [];}finally{gate.settled=true;}
  };
  const ownData=async()=>Object.fromEntries((await sandbox.loadStore(id)).map.entries());
  const data=async()=>Object.fromEntries(Object.entries(await ownData()).map(([key,value])=>[key,JSON.parse(value)]));
  qa.live={
    arm({suppressRestart=false}={}){
      assert.equal(sandbox.running.size,0);
      assert.ok(!gate||gate.settled,'Previous gate must be released before another run.');
      let release;const promise=new Promise(resolve=>{release=resolve;});
      gate={sequence:++sequence,entered:false,settled:false,promise,release,suppressRestart};last=gate;
      // Negative control alone withholds restart, leaving production invoke intact.
      logic.restart=suppressRestart?async()=>{suppressed++;}:restart;
    },
    async progress(){
      const probe=last;
      if(probe.failure)throw Error('Live logic run '+probe.sequence+' failed at '+probe.failure);
      const running=sandbox.running.has(key);
      if(probe.finished===probe.sequence&&!running)await sandbox.saves.get('host:'+id);
      return {sequence:probe.sequence,finished:probe.finished,gateSettled:probe.settled,
        entered:probe.entered,framePresent:!!probe.frame&&logic.frames.get(id)===probe.frame,
        running,inflight:sandbox.inflight.get('feature:'+id)||0};
    },
    async snapshot(){
      const probe=last,frame=probe?.frame;
      const frames=logic.window&&!logic.window.isDestroyed()?await logic.window.webContents.executeJavaScript(
        "[...document.querySelectorAll('iframe')].map(frame=>({src:frame.src,sandbox:frame.getAttribute('sandbox')}))"
      ):[];
      return {
        actualHost:logic instanceof FeatureLogicHost,sdkRequest:probe?.sdkRequest,
        failedControlWrites:qa.failedControlWrites.map(value=>({...value})),
        entered:probe?.entered===true,gateSettled:probe?.settled===true,sequence:probe?.sequence,
        token:frame?.token,frameAborted:frame?.controller.signal.aborted===true,
        runAborted:probe?.run?.controller.signal.aborted===true,
        framePresent:!!frame&&logic.frames.get(id)===frame,
        mountPresent:!!frame&&sandbox.mounts.get(frame.token)===probe.mount,
        mountAborted:probe?.mount?.controller.signal.aborted===true,
        pending:logic.pending.size,inflight:sandbox.inflight.get('feature:'+id)||0,
        iframes:frames,stored:await data(),suppressed,
        current:(await qa.controlSnapshot()).automations.poll,
        reopened:(await qa.controlsReopen()).automations.poll
      };
    },
    release(){gate?.release();},
    async staleTokenRejected(){
      await assert.rejects(sandbox.call(last.frame.token,'storage.get',{key:'live-starts'},{source:'logic'}),/closed or replaced/);
      return true;
    },
    async close(){
      logic.restart=restart;
      logic.close();gate?.release();
      await until(()=>sandbox.inflight.size,n=>n===0);
      await close();
      assert.equal(logic.frames.size,0);assert.equal(logic.pending.size,0);
    }
  };
  qa.close=()=>qa.live.close();
}

// Same oracle is used on normal Stop and on the withheld-restart negative trace.
export function assertLiveStop(trace){
  assert.equal(trace.actualHost,true);
  assert.equal(trace.runAborted,true);
  assert.equal(trace.frameAborted,true,'Stop must abort the actual frame controller.');
  assert.equal(trace.mountAborted,true);
  assert.equal(trace.framePresent,false);
  assert.equal(trace.mountPresent,false);
  assert.equal(trace.pending,0);
  assert.equal(trace.iframes.some(frame=>frame.src.includes('m'+trace.token+'/')),false,'Old iframe must be detached.');
  assert.equal(trace.current.running,false);
  assert.equal(trace.current.lastStatus,'stopped');
}

export async function runLiveFeatureLogicJourneys(options){
  const report={};
  try{return await exerciseLiveFeatureLogicJourneys({...options,report});}
  catch(error){try{error.liveLogicReport=report;}catch{/* Preserve the original failure. */}throw error;}
}
async function exerciseLiveFeatureLogicJourneys({app,page,broken,onVisual,report}){
  const automation=broken.locator('.feature-automation').filter({hasText:'Poll'});
  const run=automation.getByRole('button',{name:'Run now',exact:true});
  const stop=automation.getByRole('button',{name:'Stop',exact:true});
  const state=automation.locator('.feature-muted').last();
  const snapshot=()=>app.evaluate(()=>qa.live.snapshot());
  const progress=()=>app.evaluate(()=>qa.live.progress());
  const ready=()=>until(()=>run.isEnabled(),Boolean);
  let starts=0;
  async function start(options){
    await ready();await app.evaluate((_electron,options)=>qa.live.arm(options),options||{});
    await run.click();await stop.waitFor();
    const running=await until(snapshot,value=>value.entered&&value.stored['live-starts']===starts+1,7000,'start:engine gate');
    starts++;
    assert.equal(running.actualHost,true);
    assert.equal(running.framePresent,true);assert.equal(running.mountPresent,true);
    assert.equal(running.frameAborted,false);assert.equal(running.gateSettled,false);
    assert.equal(running.pending,1);assert.equal(running.inflight,1);
    assert.deepEqual(running.sdkRequest,{token:running.token,method:'chats.list',source:'logic'});
    const iframe=running.iframes.find(frame=>frame.src.includes('m'+running.token+'/'));
    assert.ok(iframe);assert.match(iframe.src,/^exomina-feature:\/\//);assert.equal(iframe.sandbox,'allow-scripts');
    assert.match(await state.textContent(),/^Running now/);
    await until(()=>broken.getByRole('checkbox',{name:'Read your chats',exact:true}).isEnabled(),Boolean);
    return running;
  }
  async function stopped({saveFails=false}={}){
    const running=await start();
    const previousFailures=running.failedControlWrites.length;
    if(saveFails)await app.evaluate(()=>qa.failNextControlWrite());
    await stop.click();
    if(saveFails)await page.getByRole('alert').filter({hasText:'Synthetic saved-control write failed.'}).waitFor();
    await stop.waitFor({state:'hidden'});await ready();
    const beforeRelease=await until(snapshot,value=>!value.framePresent&&!value.iframes.some(frame=>frame.src.includes('m'+running.token+'/')),7000,saveFails?'failedOffSave:frame retirement':'savedOff:frame retirement');
    assertLiveStop(beforeRelease);
    assert.equal(beforeRelease.failedControlWrites.length,previousFailures+(saveFails?1:0));
    if(saveFails)assert.deepEqual(beforeRelease.failedControlWrites.at(-1),{controlChange:true,automationEnabled:false});
    const enabled=saveFails;
    assert.equal(beforeRelease.current.enabled,enabled);
    assert.equal(beforeRelease.reopened.enabled,enabled);
    assert.match(await state.textContent(),enabled?/^On/:/^Off/);
    assert.match(await state.textContent(),/\(stopped\)/);
    assert.equal(await app.evaluate(()=>qa.live.staleTokenRejected()),true);
    await app.evaluate(()=>qa.live.release());
    const afterRelease=await until(snapshot,value=>value.gateSettled&&value.inflight===0,7000,'stopped:engine response settled');
    assertLiveStop(afterRelease);
    assert.equal(afterRelease.stored['live-finished'],undefined,'Stopped script must not resume after its engine response.');
    return {passed:true,running,beforeRelease,afterRelease};
  }
  report.failedOffSave=await stopped({saveFails:true});
  report.savedOff=await stopped();
  assert.notEqual(report.failedOffSave.running.token,report.savedOff.running.token);
  if(onVisual){
    await automation.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const jpeg=await app.evaluate(({BrowserWindow})=>{
      const window=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/renderer/index.html'));
      if(!window)throw Error('Built App window unavailable for capture.');
      return window.webContents.capturePage().then(image=>image.resize({width:840}).toJPEG(45).toString('base64'));
    });
    await onVisual('live-logic-stopped',jpeg);
  }

  const rerun=await start();
  assert.notEqual(rerun.token,report.savedOff.running.token);
  await app.evaluate(()=>qa.live.release());
  const completed=await readCompletedRun(progress,snapshot,starts,'explicitRerun:complete');
  assert.equal(completed.current.lastStatus,'ok');
  assert.equal(completed.reopened.enabled,false,'Run now does not turn scheduling on.');
  assert.equal(completed.framePresent,true);assert.equal(completed.pending,0);
  report.explicitRerun={passed:true,running:rerun,completed};

  const negative=await start({suppressRestart:true});
  await stop.click();await stop.waitFor({state:'hidden'});await ready();
  const stillLive=await snapshot();
  assert.equal(stillLive.runAborted,true);
  assert.equal(stillLive.framePresent,true);assert.equal(stillLive.mountPresent,true);
  assert.equal(stillLive.frameAborted,false);
  assert.equal(stillLive.pending,0);
  assert.equal(stillLive.suppressed,1);
  assert.throws(()=>assertLiveStop(stillLive),/actual frame controller/);
  await app.evaluate(()=>qa.live.release());
  const continued=await readCompletedRun(progress,snapshot,starts,'withheldRestart:continued');
  assert.equal(continued.token,negative.token);
  report.withheldRestart={passed:true,oracleRejected:true,stillLive,continued};
  return report;
}
