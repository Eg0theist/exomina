import {app,BrowserWindow,session} from 'electron';
import {createServer} from 'node:http';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {BrowserPage} from '../desktop/browser.mjs';
import {snapshotSource} from '../desktop/browser-extension/page-source.js';
import {browserStateCases,browserStateFixture} from '../test/support/browser-state-cases.mjs';

// A deliberately strong HTML baseline: parse the actual sanitized DOM response,
// use native default state where HTML has it, and parse exact ARIA declarations.
// This cannot recover dirty checkedness or the indeterminate live property.
function htmlState(html, item) {
  const doc=new DOMParser().parseFromString(html,'text/html'),e=doc.querySelector('#target');
  if(e.tagName==='INPUT'&&['checkbox','radio'].includes(e.type))return {value:e.checked,source:'HTML default checkedness'};
  if(e.tagName==='SUMMARY')return {value:e.parentElement.open,source:'HTML details open'};
  const raw=e.getAttribute('aria-'+item.key);
  if(raw===null)return {value:item.key==='checked'?null:undefined,source:'HTML absent declaration'};
  const tokens=item.key==='checked'&&['radio','switch','menuitemradio'].includes(e.getAttribute('role'))||['expanded','selected'].includes(item.key)?['true','false']:['true','false','mixed'];
  return {value:tokens.includes(raw)?raw==='true'?true:raw==='false'?false:raw:null,source:'HTML aria-'+item.key};
}
export async function runBrowserStateHost({output,reportPath,mode}){
  const report={scope:'24 frozen synthetic questions through real BrowserPage.call/BrowserRuntime and sanitized browser_inspect HTML in a fresh hidden session. CDP source comparison is transport evidence, not an independent semantic oracle.',mode,cases:[],checks:{},measurements:{}};
  let html='',page,win,approved=true,enabled=true,active=true;
  const approvals=[],server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html)});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const decode=result=>JSON.parse(result.content.find(block=>block.type==='text').text);
  const check=async(name,fn)=>{await fn();report.checks[name]=true};
  try{
    const focus=BrowserWindow.getFocusedWindow();
    win=new BrowserWindow({show:false,width:840,height:640,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
    page=new BrowserPage({window:win,browserSession:session.fromPartition('browser-state-'+Date.now()),getSettings:()=>({browserEnabled:enabled}),isActive:()=>active,emit:()=>{},approve:async request=>{approvals.push(request.title);return approved}});
    const call=(name,input={})=>page.call(name,input,'synthetic-state');
    const snapshot=async()=>decode(await call('browser_snapshot',{include_screenshot:false}));
    const evaluate=source=>page.runtime.execute(source);
    const load=async(item)=>{html=browserStateFixture(item);await call('browser_open',{url:origin+'/'+item.id});if(item.setup)await evaluate('(()=>{const target=document.querySelector("#target");'+item.setup+';})()')};
    const targetEntry=async snap=>{const selector=await evaluate('document.querySelector("#target").getAttribute("data-exomina-node")');return snap.elements.find(e=>e.selector==='[data-exomina-node="'+selector+'"]')};
    // The C4 question asks about the visual mixed mark. Keep its native
    // checkedness separately: indeterminate does not determine form submission.
    const stateOf=entry=>entry.states?.indeterminate?.value===true?{value:'mixed',source:'input.indeterminate'}:entry.states?.checked||entry.states?.expanded;
    let baselineMatches=0,snapshotMatches=0,combinedMatches=0,totalSnapshotBytes=0,totalHtmlBytes=0;
    const nativeTruth=[];
    for(const item of browserStateCases){
      await load(item);
      const before=await evaluate('JSON.stringify({checked:target.checked,indeterminate:target.indeterminate,open:target.parentElement?.open})');
      const start=performance.now(),snap=await snapshot(),elapsedMs=performance.now()-start,entry=await targetEntry(snap);
      assert.ok(entry,'Missing target '+item.id);
      const inspected=decode(await call('browser_inspect',{operation:'html',limit:24000}));
      assert.equal(inspected.nextOffset,null,'Fixture unexpectedly exceeds single inspection page');
      const baseline=await evaluate('('+htmlState.toString()+')('+JSON.stringify(inspected.text)+','+JSON.stringify(item)+')');
      const descriptor=stateOf(entry),snapshotValue=descriptor?.value;
      const baselineExact=Object.is(baseline.value,item.expected),snapshotExact=Object.is(snapshotValue,item.expected);
      const combinedValue=descriptor?descriptor.value:baseline.value,combinedExact=Object.is(combinedValue,item.expected);
      baselineMatches+=+baselineExact;snapshotMatches+=+snapshotExact;combinedMatches+=+combinedExact;
      const snapshotBytes=Buffer.byteLength(JSON.stringify(snap)),htmlBytes=Buffer.byteLength(inspected.text);
      totalSnapshotBytes+=snapshotBytes;totalHtmlBytes+=htmlBytes;
      const after=await evaluate('JSON.stringify({checked:target.checked,indeterminate:target.indeterminate,open:target.parentElement?.open})');
      assert.equal(after,before,'Read mutated target '+item.id);
      const expectedReason=['A3'].includes(item.id)?'missing':['A4','D4','S3'].includes(item.id)?'invalid':undefined;
      report.cases.push({id:item.id,family:item.family,expected:item.expected??null,expectedUndefined:item.expected===undefined,expectedSource:item.source??null,expectedReason:expectedReason??null,baseline:baseline.value??null,baselineUndefined:baseline.value===undefined,baselineExact,snapshot:descriptor??null,nativeStates:entry.states??null,snapshotExact,combinedExact,selectorPresent:!!entry.selector,elapsedMs,snapshotBytes,htmlBytes,targetUnchanged:true});
      if(item.family.startsWith('native'))nativeTruth.push({id:item.id,before,entry,html:inspected.text});
      if(mode==='verify'){
        assert.equal(combinedExact,true,'Combined recovery '+item.id);
        if(descriptor){assert.equal(descriptor.source,item.source);assert.equal(descriptor.reason,expectedReason)}
      }
    }
    if(mode==='baseline')report.nativeEvidence=nativeTruth;
    report.measurements={baselineMatches,snapshotMatches,combinedMatches,questions:browserStateCases.length,totalSnapshotBytes,totalHtmlBytes,additionalExact:combinedMatches-baselineMatches};
    report.checks.readsPreserveTargets=true;
    if(mode==='baseline'){
      assert.ok(browserStateCases.length-baselineMatches>=2,'No comparative gap');
      assert.ok(report.cases.every(c=>c.snapshot===null),'Baseline unexpectedly already exposes states');
    }else{
      assert.ok(combinedMatches-baselineMatches>=2,'Comparative gate failed');
      const find=async snap=>{
        const tokens=await evaluate('Object.fromEntries([...document.querySelectorAll("[data-exomina-node]")].filter(e=>e.id).map(e=>[e.id,e.getAttribute("data-exomina-node")]))');
        return Object.fromEntries(Object.entries(tokens).map(([id,token])=>[id,snap.elements.find(e=>e.selector==='[data-exomina-node="'+token+'"]')]));
      };
      await check('nativeCheckboxTransitions',async()=>{
        await load(browserStateCases[0]);
        await evaluate('window.receipts=[];target.addEventListener("click",event=>receipts.push({trusted:event.isTrusted,checked:target.checked,indeterminate:target.indeterminate}))');
        let current=await targetEntry(await snapshot());
        assert.deepEqual(current.states,{checked:{value:false,source:'input.checked'},indeterminate:{value:false,source:'input.indeterminate'}});
        await call('browser_click',{selector:current.selector});
        assert.equal(await evaluate('target.checked'),true);
        current=await targetEntry(await snapshot());
        assert.deepEqual(current.states,{checked:{value:true,source:'input.checked'},indeterminate:{value:false,source:'input.indeterminate'}});
        await evaluate('target.indeterminate=true');
        current=await targetEntry(await snapshot());
        assert.deepEqual(current.states,{checked:{value:true,source:'input.checked'},indeterminate:{value:true,source:'input.indeterminate'}});
        await call('browser_click',{selector:current.selector});
        current=await targetEntry(await snapshot());
        assert.deepEqual(current.states,{checked:{value:false,source:'input.checked'},indeterminate:{value:false,source:'input.indeterminate'}});
        assert.equal(await evaluate('target.indeterminate'),false);
        for(const checked of [false,true])for(const indeterminate of [false,true]){
          await evaluate('target.checked='+checked+';target.indeterminate='+indeterminate);
          current=await targetEntry(await snapshot());
          assert.deepEqual(current.states,{checked:{value:checked,source:'input.checked'},indeterminate:{value:indeterminate,source:'input.indeterminate'}});
        }
        report.trustedReceipts=await evaluate('window.receipts');
        assert.equal(report.trustedReceipts.length,2);assert.ok(report.trustedReceipts.every(e=>e.trusted));
      });
      await check('nativeRadioSemantics',async()=>{
        const item={id:'radio-group',html:'<label><input id="target" type="radio" name="layout" aria-checked="false">Compact</label><label><input id="other" type="radio" name="layout">Wide</label>'};
        await load(item);await evaluate('target.indeterminate=true');
        let found=await find(await snapshot());
        assert.deepEqual(found.target.states,{checked:{value:false,source:'input.checked'}});
        await call('browser_click',{selector:found.target.selector});
        found=await find(await snapshot());assert.equal(found.target.states.checked.value,true);assert.equal(found.other.states.checked.value,false);
        await call('browser_click',{selector:found.other.selector});
        found=await find(await snapshot());assert.equal(found.target.states.checked.value,false);assert.equal(found.other.states.checked.value,true);
        await evaluate('target.type="text";target.value="SYNTHETIC_SECRET_TEXT"');
        found=await find(await snapshot());assert.equal(found.target.states,undefined);
      });
      await check('summaryOwnership',async()=>{
        await load({id:'summary-owners',html:'<details id="outer" open><summary id="target" aria-expanded="false">Outer</summary><summary role="button" id="later">Later</summary><details id="inner"><summary id="nested">Inner</summary><button id="hidden-child">Hidden child</button></details></details><summary id="standalone" role="button">Standalone</summary>'});
        let found=await find(await snapshot());
        assert.deepEqual(found.target.states,{expanded:{value:true,source:'details.open'}});
        assert.deepEqual(found.nested.states,{expanded:{value:false,source:'details.open'}});
        assert.equal(found.later.states,undefined);assert.equal(found.standalone.states,undefined);assert.equal(found['hidden-child'],undefined);
        await call('browser_click',{selector:found.nested.selector});
        found=await find(await snapshot());assert.equal(found.nested.states.expanded.value,true);assert.ok(found['hidden-child']);
        await call('browser_click',{selector:found.target.selector});
        found=await find(await snapshot());assert.equal(found.target.states.expanded.value,false);assert.equal(found.nested,undefined);
      });
      await check('customStatesRemainDeclaredHtml',async()=>{
        for(const item of browserStateCases.filter(c=>['ARIA checked','pressed','selected'].includes(c.family)||c.id==='D3'||c.id==='D4')){
          await load(item);assert.equal((await targetEntry(await snapshot())).states,undefined,item.id);
        }
      });
      await check('metadataDoesNotReadValues',async()=>{
        await load({id:'privacy',html:'<label><input id="target" type="checkbox" value="SYNTHETIC_SECRET_CHECKBOX">Include archived</label><label>Text<input id="text" value="SYNTHETIC_SECRET_TEXT"></label><label>Password<input type="password" value="SYNTHETIC_SECRET_PASSWORD"></label><label>Format<select id="select"><option>SYNTHETIC_SECRET_OPTION</option></select></label><div contenteditable="true" aria-label="Draft">SYNTHETIC_SECRET_EDITOR</div><button id="button" aria-pressed="SYNTHETIC_SECRET_ARIA">Action</button>'});
        await evaluate('for(const id of ["target","text","select"]){const e=document.getElementById(id);Object.defineProperty(e,"value",{get(){throw Error("value getter must not be read")}})}');
        const snap=await snapshot();assert.equal(snap.pageRead.available,true);
        assert.equal(JSON.stringify(snap.elements).includes('SYNTHETIC_SECRET_'),false);
        assert.equal(snap.elements.filter(e=>e.states).length,1);
        await evaluate('Object.defineProperty(target,"checked",{get(){return "SYNTHETIC_SECRET_COERCION"}});Object.defineProperty(target,"indeterminate",{get(){return "SYNTHETIC_SECRET_COERCION"}})');
        const coerced=await targetEntry(await snapshot());
        assert.equal(typeof coerced.states.checked.value,'boolean');assert.equal(typeof coerced.states.indeterminate.value,'boolean');
        assert.equal(JSON.stringify(coerced.states).includes('SYNTHETIC_SECRET_'),false);
      });
      await check('boundedNativeStates',async()=>{
        await load({id:'bounds',html:'<input type="checkbox" hidden>'.repeat(3000)+'<input type="checkbox" id="target">'});
        let snap=await snapshot();assert.equal(snap.elements.length,0);assert.equal(snap.elementsTruncated,true);
        await load({id:'visible-bounds',html:Array.from({length:151},(_,i)=>'<label><input id="n'+i+'" type="checkbox">Setting '+i+'</label>').join('')});
        snap=await snapshot();assert.equal(snap.elements.length,150);assert.equal(snap.elementsTruncated,true);
        assert.equal(snap.elements.filter(e=>e.states).length,150);
        const withStates=Buffer.byteLength(JSON.stringify(snap));
        const withoutStates=Buffer.byteLength(JSON.stringify({...snap,elements:snap.elements.map(({states,...entry})=>entry)}));
        report.measurements.max150StateBytes=withStates-withoutStates;
        const timings=[];
        for(let i=0;i<25;i++){const start=performance.now();await evaluate('JSON.stringify('+snapshotSource('bounded-state')+')');timings.push(performance.now()-start)}
        timings.sort((a,b)=>a-b);
        report.measurements.extraction150={runs:timings.length,p50Ms:timings[Math.floor(timings.length*.5)],p95Ms:timings[Math.floor(timings.length*.95)]};
      });
      await check('paginationAndFreshSelectors',async()=>{
        const original='Report preferences 🧭\n'.repeat(1800);
        await load({id:'pagination',html:'<div style="white-space:pre-wrap">'+original+'</div><label><input id="target" type="checkbox">Include archived</label>',setup:'target.checked=true'});
        const first=await snapshot(),old=(await targetEntry(first)).selector;
        let offset=0,parts=[];
        do{const snap=decode(await call('browser_snapshot',{offset,limit:7000,include_screenshot:false}));parts.push(snap.text);offset=snap.nextOffset;assert.equal((await targetEntry(snap)).states.checked.value,true)}while(offset!==null);
        assert.equal(parts.join(''),first.text+(await evaluate('document.querySelector("main").innerText')).slice(first.text.length));
        await assert.rejects(call('browser_click',{selector:old}),/missing or ambiguous/);
        assert.equal(await evaluate('target.checked'),true);
        report.measurements.textPages=parts.length;
      });
      await check('approvalAndDisabledGuards',async()=>{
        await load(browserStateCases[0]);let entry=await targetEntry(await snapshot());
        approved=false;await assert.rejects(call('browser_click',{selector:entry.selector}),/declined/);approved=true;
        assert.equal(await evaluate('target.checked'),false);
        enabled=false;await assert.rejects(snapshot(),/off/);enabled=true;
        active=false;await assert.rejects(snapshot(),/stopped/);active=true;
        await evaluate('target.disabled=true');
        entry=await targetEntry(await snapshot());assert.equal(entry.disabled,true);assert.equal(entry.states.checked.value,false);
        await assert.rejects(call('browser_click',{selector:entry.selector}),/disabled/);
        assert.equal(await evaluate('target.checked'),false);
      });
      await check('nativePresentationInspected',async()=>{
        await load({id:'mixed-presentation',html:'<p>Two mixed checkboxes can have different underlying checkedness.</p><label><input id="target" type="checkbox">Include archived A</label><br><label><input id="second" type="checkbox">Include archived B</label><details open><summary id="open-details">Report options</summary><p>Disclosure is open.</p></details>',setup:'target.checked=false;target.indeterminate=true;const second=document.getElementById("second");second.checked=true;second.indeterminate=true'});
        const found=await find(await snapshot());
        assert.equal(found.target.states.checked.value,false);assert.equal(found.second.states.checked.value,true);
        assert.equal(found.target.states.indeterminate.value,true);assert.equal(found.second.states.indeterminate.value,true);
        assert.equal(found['open-details'].states.expanded.value,true);
        report.mixedPresentation={first:found.target.states,second:found.second.states,disclosure:found['open-details'].states};
        const image=await page.wc.capturePage(undefined,{stayHidden:true,stayAwake:true});
        assert.equal(image.isEmpty(),false);
        report.capturePath=path.join(output,'native-state.png');
        await writeFile(report.capturePath,image.toPNG());
      });
    }
    await check('sameSharedSourceThroughCdp',async()=>{
      const item=browserStateCases[1];await load(item);
      const source=snapshotSource('cdp-state',{include_screenshot:false});
      const direct=await evaluate('JSON.stringify('+source+')');
      const cdp=await page.withDebugger(async send=>{const result=await send('Runtime.evaluate',{expression:'JSON.stringify('+source+')',returnByValue:true});if(result.exceptionDetails)throw Error('CDP fixture read failed');return result.result.value});
      assert.deepEqual(JSON.parse(direct),JSON.parse(cdp));
    });
    await check('hiddenSyntheticSession',async()=>{assert.equal(win.isVisible(),false);assert.equal(page.backgroundWindow.isVisible(),false);assert.equal(BrowserWindow.getFocusedWindow(),focus)});
    report.passed=true;
  }catch(error){report.passed=false;report.failure=error.stack}
  finally{page?.close();win?.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');app.exit(report.passed?0:1)}
}
