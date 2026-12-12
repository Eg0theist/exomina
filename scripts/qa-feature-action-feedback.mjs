// Production-built App journeys; all profiles and generated renderer output are
// owned by the existing OS-temp feature-host fixture. No real provider calls.
import assert from 'node:assert/strict';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,accept,timeout=7000){
  const end=Date.now()+timeout;
  while(true){const value=await work();if(accept(value))return value;if(Date.now()>=end)throw Error('Feature feedback observation timed out: '+JSON.stringify(value));await delay(20);}
}
const geometry=locator=>locator.evaluate(element=>{
  const r=element.getBoundingClientRect();let top=0,bottom=innerHeight;
  for(let parent=element.parentElement;parent;parent=parent.parentElement){if(/auto|scroll|hidden/.test(getComputedStyle(parent).overflowY)){const p=parent.getBoundingClientRect();top=Math.max(top,p.top);bottom=Math.min(bottom,p.bottom);}}
  return {top:r.top,bottom:r.bottom,height:r.height,viewport:innerHeight,viewportWidth:innerWidth,clipTop:top,clipBottom:bottom,visible:r.top>=top&&r.bottom<=bottom};
});
async function visual(app,page,onVisual,name){
  if(!onVisual)return;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  // The hidden compositor can trail the DOM; allow its scheduled paint to land.
  await delay(250);
  await onVisual(name,await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.capturePage().then(image=>image.resize({width:1000}).toJPEG(60).toString('base64'))));
}

// Capture is a declared readiness condition for this hidden-window fixture,
// independent of optional visual reporting. It never changes scrollTop or
// dispatches DOM input; native/installed/no-capture behavior is a separate scope.
const capturePaint=app=>app.evaluate(async({BrowserWindow})=>{
  const window=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().includes('index.html'));
  const image=await window.webContents.capturePage();
  return {applied:window.getContentSize(),zoomFactor:window.webContents.getZoomFactor(),paint:image.getSize()};
});
export function checkFeedbackViewport(receipt){
  for(const key of ['requested','applied','observed']){
    assert.equal(receipt[key]?.length,2,'Both viewport axes are required');
    assert.ok(receipt[key].every(value=>Number.isInteger(value)&&value>0),'Invalid '+key+' viewport');
  }
  assert.equal(receipt.zoomFactor,1,'Viewport evidence requires the fixture zoom of 1');
  for(let axis=0;axis<2;axis++){
    assert.ok(Math.abs(receipt.applied[axis]-receipt.requested[axis])<=1,'Applied size differs from requested content size');
    assert.ok(Math.abs(receipt.observed[axis]-receipt.applied[axis])<=1,'Renderer viewport has not reached native content size');
  }
  return true;
}
async function resizeFeedbackViewport(app,page,size){
  await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().includes('index.html')).setContentSize(...size),size);
  const started=performance.now();let stable=0,previous,paints=0;
  const receipt=await until(async()=>{
    const native=await capturePaint(app);paints++;
    const dom=await page.evaluate(()=>({observed:[innerWidth,innerHeight],dpr:devicePixelRatio}));
    return {requested:size,...native,...dom};
  },receipt=>{
    try{checkFeedbackViewport(receipt);}catch{stable=0;previous=undefined;return false;}
    const current=JSON.stringify([receipt.applied,receipt.observed]);
    stable=current===previous?stable+1:1;previous=current;return stable>=2;
  });
  return {...receipt,paints,elapsedMs:performance.now()-started,roundingTolerance:1};
}
const panelMetrics=panel=>panel.evaluate(element=>{
  const style=getComputedStyle(element),last=element.lastElementChild;
  // scrollHeight/clientHeight are integers but native scroll offsets and edges
  // can be fractional at non-integer display scales. Observe the last content
  // edge directly instead of pretending the rounded difference is exact.
  const bottomGap=last.getBoundingClientRect().bottom+parseFloat(style.paddingBottom)+parseFloat(style.borderBottomWidth)-element.getBoundingClientRect().bottom;
  return {clientHeight:element.clientHeight,scrollHeight:element.scrollHeight,scrollTop:element.scrollTop,bottomGap,
    viewport:[innerWidth,innerHeight],focused:element===document.activeElement};
});
export function checkFeedbackKeyboard(receipt){
  const {before,captureOnly,after,keys}=receipt;
  assert.ok(captureOnly.paints>0&&captureOnly.elapsedMs>=200,'Capture-only control must run without a key');
  for(const view of [before,captureOnly.after,after]){
    assert.ok(Number.isFinite(view.scrollTop)&&view.scrollTop>=0&&Number.isFinite(view.bottomGap),'Invalid scroll position/edge');
    assert.ok(Number.isFinite(view.clientHeight)&&view.clientHeight>0&&Number.isFinite(view.scrollHeight)&&view.scrollHeight>view.clientHeight+1,'Positive overflow is required');
    assert.equal(view.clientHeight,before.clientHeight,'Panel geometry changed during keyboard observation');
    assert.equal(view.scrollHeight,before.scrollHeight,'Panel contents changed during keyboard observation');
    assert.deepEqual(view.viewport,before.viewport,'Viewport changed during keyboard observation');
    assert.equal(view.focused,true,'Feedback must own focus');
  }
  assert.ok(before.scrollTop<=1&&captureOnly.after.scrollTop<=1,'Capture alone must not scroll the panel');
  assert.equal(keys.length,1,'Exactly one End key is required');
  const key=keys[0];
  assert.equal(key.key,'End');assert.equal(key.trusted,true,'Keyboard input must be trusted');
  assert.equal(key.targetIsPanel,true,'End must target the feedback panel');
  assert.equal(key.focused,true,'Feedback must own focus at key delivery');
  assert.equal(key.propagationObserved,true,'Cancellation must be checked after propagation');
  assert.equal(key.prevented,false,'End must retain its native default action');
  assert.ok(key.beforeTop<=1,'End must start at the top');
  const maximum=after.scrollHeight-after.clientHeight;
  assert.ok(after.scrollTop>before.scrollTop&&Math.abs(after.scrollTop-maximum)<=2&&Math.abs(after.bottomGap)<=1,'End must reach the content edge, not merely start scrolling');
  return true;
}
async function observeFeedbackKeyboard(app,page,panel){
  await panel.focus();await capturePaint(app);
  const before=await panelMetrics(panel),captureStart=performance.now();let paints=0;
  do{await capturePaint(app);paints++;await delay(25);}while(performance.now()-captureStart<200);
  const captureOnly={paints,elapsedMs:performance.now()-captureStart,after:await panelMetrics(panel)};
  assert.ok(before.scrollTop<=1&&captureOnly.after.scrollTop<=1,'Capture-only control scrolled without End');
  await panel.evaluate(element=>{
    element.__qaFeedbackKeys=[];
    const listener=event=>{
      if(event.key!=='End')return;
      const receipt={key:event.key,trusted:event.isTrusted,targetIsPanel:event.target===element,focused:document.activeElement===element,beforeTop:element.scrollTop};
      element.__qaFeedbackKeys.push(receipt);
      setTimeout(()=>{receipt.prevented=event.defaultPrevented;receipt.propagationObserved=true;},0);
    };
    element.addEventListener('keydown',listener,{passive:true});
    element.__qaFeedbackRemove=()=>element.removeEventListener('keydown',listener);
  });
  const started=performance.now();let keyboardPaints=0;
  try{
    await page.keyboard.press('End'); // One input, one fixed observation deadline.
    let bottomSamples=0;
    const after=await until(async()=>{
      await capturePaint(app);keyboardPaints++;
      return panelMetrics(panel);
    },view=>{
      bottomSamples=Math.abs(view.bottomGap)<=1?bottomSamples+1:0;
      return bottomSamples>=2;
    },Math.max(0,7000-(performance.now()-started)));
    const keys=await panel.evaluate(element=>element.__qaFeedbackKeys);
    const receipt={before,captureOnly,after,keys,keyboardPaints,elapsedMs:performance.now()-started};
    checkFeedbackKeyboard(receipt);return receipt;
  }finally{await panel.evaluate(element=>{element.__qaFeedbackRemove();delete element.__qaFeedbackRemove;delete element.__qaFeedbackKeys;});}
}

export async function runFeatureActionFeedbackJourneys({app,page,onVisual,baseline=false}){
  const report={baseline,readiness:'Hidden capture-conditioned painting; native defaults, no DOM input or scroll mutation',checks:{}};
  try{
  await app.evaluate(async()=>{
    for(let i=0;i<5;i++){
      const preview=qa.packages.prepare([{name:'exomina-feature.json',text:JSON.stringify({id:'feedback-tail-'+i,name:'Trailing fixture '+i,description:'Inert fixture makes the installed list longer than a window.',version:'1.0.0',apiVersion:2,app:{page:{file:'page.html'}}})},{name:'page.html',text:'<!doctype html><h1>Inert fixture</h1>'}],'feedback-fixture');
      await qa.packages.activate(preview.previewId,'feedback-fixture');
    }
    const invoke=qa.invoke.bind(qa);
    qa.feedback={holdDisable:false,failViews:false,failAfterLimit:false,limitWrites:0};
    qa.invoke=async(method,payload)=>{
      if(method==='features.view'&&qa.feedback.failViews)throw Error('Synthetic feature-list refresh failed.');
      if(method==='features.hosts'&&qa.feedback.failHosts)throw Error('Synthetic host-list refresh failed.');
      if(method==='features.change'){
        if(qa.feedback.holdDisable)await new Promise(resolve=>{qa.feedback.release=resolve;});
      }
      const result=await invoke(method,payload);
      if(method==='features.access'&&qa.feedback.failHostsAfterAccess)qa.feedback.failHosts=true;
      if(method==='features.limits'){qa.feedback.limitWrites++;if(qa.feedback.failAfterLimit)qa.feedback.failViews=true;}
      return result;
    };
  });
  const broken=page.getByRole('article',{name:'Unavailable controls installed feature',exact:true});
  const healthy=page.getByRole('article',{name:'Healthy controls installed feature',exact:true});
  const chat=broken.getByRole('checkbox',{name:'Read your chats',exact:true});
  const limit=broken.getByRole('spinbutton',{name:'AI requests per day',exact:true});
  const failure=page.getByRole('alert').filter({hasText:'Synthetic saved-control write failed.'});
  const ready=()=>until(()=>chat.isEnabled(),Boolean);
  await ready();await app.evaluate(()=>qa.failNextControlWrite());
  await chat.click();await failure.waitFor();await ready();
  // Reading geometry does not scroll the alert into view.
  report.checks.failedControl={alert:await geometry(failure),control:await geometry(chat),text:await failure.textContent(),checked:await chat.isChecked()};
  await visual(app,page,onVisual,baseline?'baseline-hidden-feedback':'visible-control-feedback');

  await app.evaluate(()=>{qa.feedback.holdDisable=true;});
  await healthy.getByRole('button',{name:'Turn off',exact:true}).click();
  await until(()=>app.evaluate(()=>!!qa.feedback.release),Boolean);
  report.checks.duringUnrelatedAction={failureCount:await failure.count()};
  await app.evaluate(()=>{qa.feedback.holdDisable=false;qa.feedback.release();delete qa.feedback.release;});
  await until(()=>healthy.locator('.inline-status').textContent(),text=>text.trim()==='Off');await ready();
  report.checks.afterUnrelatedAction={failureCount:await failure.count()};

  // A real successful control write followed by failed list reads.
  await app.evaluate(()=>{qa.feedback.failAfterLimit=true;});
  await limit.fill('7');await limit.blur();
  const refreshError=page.getByRole('alert').filter({hasText:'Synthetic feature-list refresh failed.'});
  await refreshError.waitFor();await ready();
  report.checks.refreshFailure={text:await refreshError.textContent(),displayedLimit:await limit.inputValue(),...await app.evaluate(async()=>({savedLimit:(await qa.controlsReopen()).limits.aiPerDay,writes:qa.feedback.limitWrites}))};
  await visual(app,page,onVisual,baseline?'baseline-refresh-misreport':'completed-save-refresh-warning');
  if(baseline){
    report.observedFailures={offscreen:!report.checks.failedControl.alert.visible,unrelatedActionErasedFailure:report.checks.afterUnrelatedAction.failureCount===0,completedSaveMisreported:!/completed|saved|updated/i.test(report.checks.refreshFailure.text)};
    await app.evaluate(()=>{qa.feedback.failViews=false;qa.feedback.failAfterLimit=false;});
    return report;
  }
  assert.equal(report.checks.failedControl.alert.visible,true,JSON.stringify(report.checks.failedControl));
  assert.match(report.checks.failedControl.text,/Unavailable controls/);assert.match(report.checks.failedControl.text,/Read your chats/);
  assert.equal(report.checks.failedControl.checked,false);
  assert.equal(report.checks.duringUnrelatedAction.failureCount,1);
  assert.equal(report.checks.afterUnrelatedAction.failureCount,1);
  assert.match(report.checks.refreshFailure.text,/completed.*list could not refresh/i);
  assert.equal(report.checks.refreshFailure.savedLimit,7);assert.equal(report.checks.refreshFailure.writes,1);assert.equal(report.checks.refreshFailure.displayedLimit,'7');
  await app.evaluate(()=>{qa.feedback.failViews=false;qa.feedback.failAfterLimit=false;});
  await page.getByRole('button',{name:'Refresh feature list',exact:true}).click();
  await refreshError.waitFor({state:'hidden'});await ready();
  assert.equal(await limit.inputValue(),'7');assert.equal(await failure.count(),1);
  assert.equal(await app.evaluate(()=>qa.feedback.limitWrites),1);
  report.checks.explicitRefresh={passed:true,savedValueRestored:true,unrelatedFailureRetained:true,mutationCount:1};

  await chat.click();await until(()=>chat.isChecked(),Boolean);await ready();
  assert.equal(await failure.count(),0);
  const healthyNotice=page.getByRole('status').filter({hasText:'Healthy controls is off.'});
  assert.equal(await healthyNotice.count(),1);
  await page.getByRole('button',{name:'Dismiss Healthy controls: Turn off feedback',exact:true}).click();
  assert.equal(await healthyNotice.count(),0);
  report.checks.retryAndDismissal={passed:true,ownFailureReplaced:true,unrelatedNoticePreservedUntilDismissal:true};

  // The Stop persistence failure uses the real sandbox, with an owned inert
  // stand-in invocation; real script-frame retirement has separate tests.
  const automation=broken.locator('.feature-automation').filter({hasText:'Poll'});
  await app.evaluate(()=>qa.installStopProbe());
  await automation.getByRole('button',{name:'Run now',exact:true}).click();
  const stop=automation.getByRole('button',{name:'Stop',exact:true});await stop.waitFor();await ready();
  await app.evaluate(()=>qa.failNextControlWrite());await stop.click();
  await failure.waitFor();await ready();
  assert.match(await failure.textContent(),/Poll.*Stop/);
  const stopGeometry=await geometry(failure);assert.equal(stopGeometry.visible,true,JSON.stringify(stopGeometry));
  const probe=await app.evaluate(()=>qa.stopProbeSnapshot());assert.equal(probe.signalAborted,true);assert.equal(probe.restarts,1);assert.equal(probe.current.running,false);
  report.checks.stopFeedback={passed:true,geometry:stopGeometry,signalAborted:true,restarts:1};
  await visual(app,page,onVisual,'visible-stop-feedback');

  // Keep a control in focus while reading feedback at the smaller supported
  // desktop sizes, without scrolling the feedback into view for the assertion.
  report.checks.sizes=[];
  for(const size of [[1100,760],[900,650]]){
    const viewport=await resizeFeedbackViewport(app,page,size);
    const target=automation.getByRole('button',{name:'Run now',exact:true});
    await automation.getByRole('button',{name:'Turn on',exact:true}).focus();await page.keyboard.press('Tab');await delay(80);
    const control=await geometry(target),alert=await geometry(failure);
    checkFeedbackViewport({...viewport,observed:[control.viewportWidth,control.viewport]});
    checkFeedbackViewport({...viewport,observed:[alert.viewportWidth,alert.viewport]});
    const focused=await target.evaluate(element=>element===document.activeElement);
    const overlap=control.top<alert.bottom&&control.bottom>alert.top;
    assert.equal(alert.visible,true,JSON.stringify({size,alert}));assert.equal(control.visible,true,JSON.stringify({size,control}));assert.equal(focused,true);assert.equal(overlap,false,JSON.stringify({size,control,alert}));
    report.checks.sizes.push({size,viewport,control,alert,focused,overlap});
  }
  await visual(app,page,onVisual,'short-window-feedback');
  // A long error stays inside the bounded region; keyboard users can scroll
  // the details, with ordinary Tab navigation leaving the region again.
  await app.evaluate(()=>{
    const invoke=qa.invoke;qa.invoke=(method,payload)=>method==='features.export'?Promise.reject(Error('Synthetic share failed. '+ 'Readable error detail. '.repeat(100))):invoke(method,payload);
  });
  await broken.getByRole('button',{name:'Share…',exact:true}).click();
  const shareError=page.getByRole('alert').filter({hasText:'Synthetic share failed.'});await shareError.waitFor();await ready();
  const panel=page.getByRole('region',{name:'Feature action feedback',exact:true});
  const latestLabel=await geometry(shareError.locator('strong'));assert.equal(latestLabel.visible,true,JSON.stringify(latestLabel));
  const keyboard=await observeFeedbackKeyboard(app,page,panel);
  const bounded=await panel.evaluate(element=>({height:element.getBoundingClientRect().height,max:innerHeight*.28,scrollable:element.scrollHeight>element.clientHeight,scrollTop:element.scrollTop,hidden:!!element.closest('[aria-hidden="true"], [inert]')}));
  assert.ok(bounded.height<=bounded.max+1,JSON.stringify(bounded));assert.equal(bounded.scrollable,true);assert.equal(bounded.hidden,false);
  assert.ok(bounded.scrollTop>0,JSON.stringify(bounded));
  const tabLimit=await panel.getByRole('button').count()+1;
  let tabSteps=0,inside=true;
  while(inside&&tabSteps<tabLimit){
    await page.keyboard.press('Tab');tabSteps++;
    inside=await panel.evaluate(element=>element.contains(document.activeElement));
  }
  assert.equal(inside,false,'Ordinary Tab navigation must leave the feedback region');
  report.checks.boundedKeyboardFeedback={passed:true,...bounded,keyboard,tabSteps,leftRegion:true};
  await visual(app,page,onVisual,'keyboard-scrolled-feedback');

  await app.evaluate(()=>{qa.feedback.failHostsAfterAccess=true;});
  await chat.click();
  const hostWarning=page.getByRole('alert').filter({hasText:'Synthetic host-list refresh failed.'});await hostWarning.waitFor();await ready();
  assert.match(await hostWarning.textContent(),/Action completed/);
  assert.equal((await app.evaluate(()=>qa.controlsReopen())).access.chats,false);
  const writes=await app.evaluate(()=>qa.calls.filter(call=>call.method==='features.access'&&call.id==='broken-controls').length);
  await app.evaluate(()=>{qa.feedback.failHostsAfterAccess=false;qa.feedback.failHosts=false;});
  await page.getByRole('button',{name:'Refresh feature list',exact:true}).click();await hostWarning.waitFor({state:'hidden'});await ready();
  assert.equal(await chat.isChecked(),false);
  assert.equal(await app.evaluate(()=>qa.calls.filter(call=>call.method==='features.access'&&call.id==='broken-controls').length),writes);
  report.checks.hostRefresh={passed:true,completedAccessPreserved:true,explicitReadOnlyRefresh:true};

  const removed=page.getByRole('article',{name:'Trailing fixture 4 installed feature',exact:true});
  await removed.getByRole('button',{name:'Remove feature',exact:true}).click();await removed.waitFor({state:'hidden'});
  const removedNotice=page.getByRole('status').filter({hasText:'Trailing fixture 4: Remove feature'});
  await removedNotice.waitFor();assert.match(await removedNotice.textContent(),/Feature removed.*data was kept/);
  assert.equal((await geometry(removedNotice.locator('strong'))).visible,true);
  report.checks.removedTarget={passed:true,contextRetainedAfterRowDisappeared:true};
  report.passed=true;return report;
  }catch(error){error.feedback=report;throw error;}
}
