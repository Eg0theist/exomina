import {app,BrowserWindow,session} from 'electron';
import {createServer} from 'node:http';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {BrowserPage} from '../desktop/browser.mjs';
import {snapshotSource} from '../desktop/browser-extension/page-source.js';

const roles='button checkbox combobox link listbox menuitem menuitemcheckbox menuitemradio option radio scrollbar searchbox slider spinbutton switch tab textbox treeitem'.split(' ');
const fixture=`<!doctype html><meta charset="utf-8"><title>Browser controls fixture</title>
<style>body{font:16px sans-serif;margin:20px;background:#f7f5ef;color:#172a32}button,input,textarea,select,summary,[role],[contenteditable]{padding:6px;margin:5px;min-width:24px;min-height:16px}svg{vertical-align:middle}.invisible{visibility:hidden}#overlay{display:none;position:fixed;inset:0;z-index:100;background:#ffe9dd}</style>
<main><h1>Browser controls</h1><output id="result">Waiting</output>
<details id="disclosure"><summary id="menu"><svg aria-label="Show options" width="20" height="20"><circle cx="10" cy="10" r="4"/></svg></summary><button id="item">Review result</button><summary id="second-summary">Secondary summary</summary></details>
<summary id="standalone-summary">Standalone summary</summary>
<label for="field"> Search   reports </label><input id="field" value="SECRET_INPUT">
<label for="field">by title</label>
<span id="tabname" hidden>Recent reports<span hidden>SECRET_HIDDEN_DESCENDANT</span></span><div id="tab" role="tab" aria-labelledby="tabname" tabindex="0"></div>
<div id="check" role="checkbox" aria-label="Include completed" tabindex="0">□</div>
<div id="editor" contenteditable="true" aria-label="Draft response">SECRET_EDITOR<span contenteditable="true" id="inherited-editor">SECRET_INHERITED</span><div contenteditable="false"><div contenteditable="true" aria-label="Separate draft" id="separate-editor">SECRET_SEPARATE</div></div></div>
<div id="typing-editor" contenteditable="true" aria-label="Reply editor">Synthetic previous draft</div>
<button id="icon"><svg aria-label="Download report" width="20" height="20"><circle cx="10" cy="10" r="4"/></svg></button>
<button id="svg-title"><svg width="20" height="20"><title>Export report</title><circle cx="10" cy="10" r="4"/></svg></button>
<button id="image"><img alt="Open image" width="20" height="20"></button>
<button id="titled" title="Close preview"> </button><button id="explicit" aria-label="Close dialog">X</button>
<label>Wrapping label<input id="wrapped" value="SECRET_WRAPPED"><textarea>SECRET_NESTED_TEXTAREA</textarea><span contenteditable="true">SECRET_NESTED_EDITOR</span><select><option>SECRET_NESTED_SELECT</option></select></label>
<label for="password">Account password</label><input id="password" type="password" value="SECRET_PASSWORD">
<label for="textarea">Long response</label><textarea id="textarea">SECRET_TEXTAREA</textarea>
<label for="select">Report format</label><select id="select"><option>SECRET_SELECT</option></select>
<button id="ancestor-name">Parent <span contenteditable="true">SECRET_PARENT_EDITOR</span><input value="SECRET_PARENT_INPUT"><textarea>SECRET_PARENT_TEXTAREA</textarea><select><option>SECRET_PARENT_SELECT</option></select></button>
<input id="unlabeled" value="SECRET_UNLABELED"><textarea id="unlabeled-area">SECRET_UNLABELED_AREA</textarea><div contenteditable="true" id="unlabeled-editor">SECRET_UNLABELED_EDITOR</div>
<button id="placeholder" title=" "><span aria-hidden="true">SECRET_DECORATION</span><span style="display:none">SECRET_HIDDEN</span><img alt=" " aria-hidden="true"></button><input id="placeholder-field" placeholder="Find report">
<span id="ref-a" hidden>First</span><span id="ref-b">Second</span><button id="refs" aria-labelledby="ref-b missing ref-a ref-b" aria-label="Wrong priority">Wrong content</button>
<button id="self" aria-labelledby="self ref-a">Self</button><span id="cycle-a" aria-labelledby="cycle-b">Cycle A</span><span id="cycle-b" aria-labelledby="cycle-a">Cycle B</span><button id="cycle" aria-labelledby="cycle-a">Cycle fallback</button>
<button id="empty-ref" aria-labelledby="missing" aria-label="Fallback label">Fallback content</button><span id="value-ref" contenteditable="true">SECRET_REFERENCED_EDITOR</span><button id="skip-value-ref" aria-labelledby="field value-ref" title="Safe title"></button>
<div id="readonly-textbox" role="textbox" aria-readonly="true">SECRET_ARIA_TEXTBOX</div><div id="readonly-searchbox" role="searchbox" aria-readonly="true">SECRET_ARIA_SEARCHBOX</div><div id="readonly-combobox" role="combobox" aria-readonly="true">SECRET_ARIA_COMBOBOX</div><div id="named-readonly" role="textbox" aria-readonly="true" aria-label="Readonly report">SECRET_NAMED_READONLY</div><button id="aria-value-ref" aria-labelledby="readonly-textbox readonly-searchbox readonly-combobox" title="External reference fallback"></button>
<div id="role-fallback" role="unknown CHECKBOX" aria-label="Fallback checkbox" tabindex="0"></div><div id="role-stop" role="region button" aria-label="Region only" tabindex="0"></div><div id="role-present" role="presentation button">Presentation only</div>
<div role="button" id="outer-role">Outer <span role="button" id="inner-role" tabindex="0">Inner</span></div>
${roles.map(role=>`<div id="role-${role}" role="${role}" tabindex="0" aria-label="Role ${role}"></div>`).join('')}
<button id="hidden" class="invisible">Hidden control</button><div style="display:none"><button id="display-hidden">Display hidden</button></div><div inert><button id="inert">Inert control</button></div><div style="content-visibility:hidden"><button id="cv-hidden">Content hidden</button></div>
<div style="visibility:hidden"><button id="visibility-override" style="visibility:visible">Visible override</button></div><button id="aria-hidden" aria-hidden="true">Visual action</button>
<button id="disabled" disabled>Disabled control</button><div role="button" id="aria-disabled" aria-disabled="true">ARIA disabled</div><fieldset disabled><legend><button id="legend-enabled">Legend action</button></legend><button id="fieldset-disabled">Fieldset disabled</button></fieldset>
<label for="closed-label">Visible label<details><summary>Details</summary>SECRET_CLOSED_LABEL</details><span style="content-visibility:hidden">SECRET_CV_LABEL</span></label><input id="closed-label">
<button id="ordinary">Ordinary action</button><a id="link" href="#local">Local link</a><div id="overlay"></div>
</main><script>window.receipts=[];for(const id of ['menu','item','check','tab','field','typing-editor','ordinary']){const e=document.getElementById(id);e.addEventListener(id==='field'||id==='typing-editor'?'input':'click',event=>{window.receipts.push({id,trusted:event.isTrusted,type:event.type});if(id==='item'&&event.isTrusted)document.getElementById('result').textContent='Reviewed';if(id==='check'&&event.isTrusted)e.setAttribute('aria-checked',e.getAttribute('aria-checked')==='true'?'false':'true');});}</script>`;

export async function runBrowserControlsHost({output,reportPath}){
  const report={scope:'Production shared snapshotSource via Electron BrowserPage and CDP Runtime.evaluate in a fresh hidden synthetic session. No owner profile, external service, provider or model requests.',checks:{},measurements:{}};
  let html=fixture,page,win,enabled=true,approved=true,active=true;
  const server=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);});
  const check=async(name,fn)=>{await fn();report.checks[name]=true;};
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    const focus=BrowserWindow.getFocusedWindow();win=new BrowserWindow({show:false,width:800,height:700,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
    page=new BrowserPage({window:win,browserSession:session.fromPartition('qa-controls-'+process.pid),emit:()=>{},approve:async()=>approved,isActive:()=>active,getSettings:()=>({browserEnabled:enabled}),timeouts:{capture:2000}});
    const call=(name,input={})=>page.call(name,input,'synthetic');
    const read=source=>page.runtime.execute(source);
    const decode=result=>JSON.parse(result.content.find(item=>item.type==='text').text);
    const snapshot=async()=>decode(await call('browser_snapshot',{include_screenshot:false}));
    const load=async(markup)=>{html=markup;await call('browser_open',{url:origin+'/'+Math.random().toString(36).slice(2)});};
    const ids=async data=>read('('+function(elements){return Object.fromEntries(elements.map(e=>[document.querySelector(e.selector)?.id||e.selector,e]));}.toString()+')('+JSON.stringify(data.elements)+')');
    await load(fixture);let data=await snapshot(),found=await ids(data);
    const assertCore=found=>{
      for(const [id,name] of Object.entries({menu:'Show options',field:'Search reports by title',tab:'Recent reports',check:'Include completed',editor:'Draft response',icon:'Download report','svg-title':'Export report',image:'Open image',titled:'Close preview','closed-label':'Visible label',explicit:'Close dialog',wrapped:'Wrapping label',password:'Account password',textarea:'Long response',select:'Report format','ancestor-name':'Parent','named-readonly':'Readonly report','aria-value-ref':'External reference fallback','placeholder-field':'Find report',refs:'Second First',self:'Self First',cycle:'Cycle A','empty-ref':'Fallback label','skip-value-ref':'Safe title','outer-role':'Outer','inner-role':'Inner'}))assert.equal(found[id]?.text,name,id);
      for(const id of ['item','second-summary','standalone-summary','inherited-editor','role-stop','role-present','hidden','display-hidden','inert','cv-hidden'])assert.equal(found[id],undefined,id);
      for(const id of ['unlabeled','unlabeled-area','unlabeled-editor','placeholder','readonly-textbox','readonly-searchbox','readonly-combobox'])assert.equal(found[id]?.text,'',id);
      assert.equal(found['separate-editor']?.text,'Separate draft');
      assert.equal(found['role-fallback']?.role,'checkbox');
      for(const role of roles){assert.equal(found['role-'+role]?.role,role);assert.equal(found['role-'+role]?.text,'Role '+role);}
      assert.equal(found.disabled.disabled,true);assert.equal(found['aria-disabled'].disabled,true);assert.equal(found['fieldset-disabled'].disabled,true);assert.equal(found['legend-enabled'].disabled,undefined);
      assert.equal(found['aria-hidden']?.text,'Visual action');assert.ok(found['visibility-override']);
      assert.equal(JSON.stringify(Object.values(found).map(e=>e.text)).includes('SECRET_'),false);
    };
    await check('semanticControlsNamesPrivacyAndVisibility',async()=>{assertCore(found);assert.equal(data.elementsTruncated,false);assert.equal(data.namesTruncated,false);});
    await check('sharedSourceThroughCdp',async()=>{
      const result=await page.withDebugger(send=>send('Runtime.evaluate',{expression:snapshotSource('cdp-controls',{include_screenshot:false}),returnByValue:true}));
      assert.equal(result.exceptionDetails,undefined);const fromCdp=result.result.value;assertCore(await ids(fromCdp));assert.deepEqual(fromCdp.elements.map(({selector,...e})=>e),data.elements.map(({selector,...e})=>e));
    });
    await check('freshSelectorsRetirePreviousRead',async()=>{
      await assert.rejects(call('browser_click',{selector:found.ordinary.selector}),/missing or ambiguous/);
      data=await snapshot();found=await ids(data);const old=found.ordinary.selector;await snapshot();assert.equal(await read('document.querySelector('+JSON.stringify(old)+')'),null);
      assert.equal(await read('document.querySelectorAll("[data-exomina-node]").length'),data.elements.length);
    });
    await check('trustedDisclosureOpenItemAndClose',async()=>{
      found=await ids(await snapshot());await call('browser_click',{selector:found.menu.selector});assert.equal(await read('document.getElementById("disclosure").open'),true);
      found=await ids(await snapshot());assert.equal(found.item.text,'Review result');assert.equal(found['second-summary'],undefined);
      await call('browser_click',{selector:found.item.selector});assert.equal(await read('document.getElementById("result").textContent'),'Reviewed');
      found=await ids(await snapshot());await call('browser_click',{selector:found.menu.selector});assert.equal(await read('document.getElementById("disclosure").open'),false);
      found=await ids(await snapshot());assert.equal(found.item,undefined);
    });
    await check('trustedNamedFieldEditorCheckboxAndTab',async()=>{
      found=await ids(await snapshot());await call('browser_type',{selector:found.field.selector,text:'Report ü 🧭'});assert.equal(await read('document.getElementById("field").value'),'Report ü 🧭');
      await call('browser_type',{selector:found['typing-editor'].selector,text:'Draft ü 🧭'});assert.equal(await read('document.getElementById("typing-editor").innerText'),'Draft ü 🧭');
      await call('browser_click',{selector:found.check.selector});assert.equal(await read('document.getElementById("check").getAttribute("aria-checked")'),'true');
      await call('browser_click',{selector:found.tab.selector});
      const receipts=await read('window.receipts');for(const id of ['menu','item','field','typing-editor','check','tab'])assert.ok(receipts.some(e=>e.id===id&&e.trusted),id);assert.equal(receipts.every(e=>e.trusted),true);report.trustedReceipts=receipts;
      await read('window.scrollTo(0,0)');const captured=await call('browser_snapshot',{include_screenshot:true});const capture=captured.content.find(e=>e.type==='image');
      assert.ok(capture,JSON.stringify(decode(captured).screenshot));report.capture=path.join(output,'fixture.png');await writeFile(report.capture,Buffer.from(capture.data,'base64'));
      report.captureScope='Original fixture after trusted actions and exact readbacks; result and values were not reseeded for capture.';
      report.captureReadback=await read('({result:document.getElementById("result").textContent,field:document.getElementById("field").value,editor:document.getElementById("typing-editor").innerText})');
    });
    await check('complexEditorFailsVerification',async()=>{
      found=await ids(await snapshot());await assert.rejects(call('browser_type',{selector:found.editor.selector,text:'Replace complex region'}),/not retain/);
      const actual=await read('document.getElementById("editor").innerText');assert.notEqual(actual,'Replace complex region');assert.ok(actual.includes('SECRET_SEPARATE'));
      report.complexEditorLimitation='Native replacement across a nested noneditable region remains unsupported and fails existing value verification.';
    });
    await check('domOnlyClickIsNegativeControl',async()=>{await read('document.getElementById("result").textContent="Waiting";document.getElementById("item").click()');assert.equal(await read('document.getElementById("result").textContent'),'Waiting');assert.equal((await read('window.receipts')).at(-1).trusted,false);});
    await check('trustedInputAndApprovalGuardsPreserved',async()=>{
      found=await ids(await snapshot());await assert.rejects(call('browser_click',{selector:found.disabled.selector}),/disabled/);await assert.rejects(call('browser_click',{selector:found['aria-disabled'].selector}),/disabled/);
      await read('document.getElementById("overlay").style.display="block"');await assert.rejects(call('browser_click',{selector:found.ordinary.selector}),/covered/);await read('document.getElementById("overlay").style.display="none"');
      approved=false;await assert.rejects(call('browser_click',{selector:found.ordinary.selector}),/declined/);approved=true;
      enabled=false;await assert.rejects(call('browser_snapshot'),/off/);enabled=true;active=false;await assert.rejects(call('browser_snapshot'),/stopped/);active=true;
      await read('document.getElementById("ordinary").replaceWith(document.createElement("button"))');await assert.rejects(call('browser_click',{selector:found.ordinary.selector}),/missing or ambiguous/);
    });
    await check('boundedControlListsAndCandidateScan',async()=>{
      await load('<main>'+Array.from({length:170},(_,i)=>'<button id="b'+i+'">Action '+i+'</button>').join('')+'</main>');
      const result=await snapshot();assert.equal(result.elements.length,150);assert.equal(result.elementsTruncated,true);assert.equal(result.elements[149].text,'Action 149');
      await load('<main>'+('<button hidden>Hidden</button>'.repeat(3000))+'<button id="late">Late action</button></main>');
      const start=performance.now(),limited=await snapshot();report.measurements.hidden3001Ms=performance.now()-start;assert.equal(limited.elements.length,0);assert.equal(limited.elementsTruncated,true);
    });
    await check('boundedNamesReferencesDepthAndSharedBudget',async()=>{
      const references=Array.from({length:20},(_,i)=>'<span id="r'+i+'">R'+i+'</span>').join('');
      await load('<main><button aria-label="'+('n'.repeat(5000))+'"></button><button aria-labelledby="'+Array.from({length:20},(_,i)=>'r'+i).join(' ')+'"></button>'+references+'<button>'+('<span>'.repeat(40))+'Deep'+('</span>'.repeat(40))+'</button></main>');
      const limited=await snapshot();assert.equal(limited.namesTruncated,true);assert.equal(limited.elements[0].text.length,120);assert.equal(limited.elements[1].text.includes('R16'),false);assert.equal(limited.elements[2].text,'');
      await load('<main>'+Array.from({length:150},()=>'<button>'+('<span> </span>'.repeat(160))+'</button>').join('')+'</main>');
      const start=performance.now(),budgeted=await snapshot();report.measurements.sharedNameBudgetMs=performance.now()-start;assert.equal(budgeted.elements.length,150);assert.equal(budgeted.namesTruncated,true);
    });
    await check('textPaginationStillReassembles', async () => {
      const original = 'Synthetic text 🧭\n'.repeat(3000);
      await load('<main style="white-space:pre-wrap">' + original + '</main>');
      const readText = async (offset, limit) => decode(await call('browser_snapshot', {
        offset, limit, include_screenshot: false,
      }));
      const chunks = [];
      let offset = 0;
      do {
        const result = await readText(offset, 7000);
        assert.equal(result.textOffset, offset);
        assert.ok(result.text.length > 0 && result.text.length <= 7000);
        assert.ok(result.text.isWellFormed());
        chunks.push(Buffer.from(result.text, 'utf8'));
        offset = result.nextOffset;
      } while (offset !== null);
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(original, 'utf8'));
      report.measurements.textPages = chunks.length;

      const label = 'n'.repeat(119) + '🧭';
      await load('<main>🧭X</main><button aria-label="' + label + '"></button>');
      const leading = await readText(0, 1);
      assert.equal(leading.textOffset, 0);
      assert.equal(leading.text, '🧭');
      assert.equal(leading.nextOffset, 2);
      const trailing = await readText(leading.nextOffset, 1);
      assert.equal(trailing.textOffset, 2);
      assert.equal(trailing.text, 'X');
      assert.equal(trailing.nextOffset, null);
      for (const result of [leading, trailing]) {
        assert.equal(result.elements[0].text, label.slice(0, 120));
      }
      report.measurements.singleUnitRequestPages = 2;

      const dense = ('\u754c\u8a9e\u5b57'.repeat(10) + '\u{1f680}').repeat(1120);
      await load('<main>' + dense + '</main>');
      const textOnly = [], sizes = [];
      offset = 0;
      do {
        const response = await call('browser_snapshot', {
          offset, include_screenshot: false, include_elements: false,
        });
        const bytes = Buffer.byteLength(JSON.stringify(response));
        const page = decode(response);
        assert.equal(response.isError, undefined);
        assert.equal(page.textOffset, offset);
        assert.ok(page.text.length > 0 && page.text.isWellFormed());
        assert.ok(bytes <= 64 * 1024, 'Serialized text-only snapshot bytes: ' + bytes);
        textOnly.push(page.text);
        sizes.push(bytes);
        offset = page.nextOffset;
      } while (offset !== null);
      assert.equal(textOnly.join(''), dense);
      assert.equal(textOnly.length, 2);
      report.measurements.textOnlyPageBytes = sizes;
    });
    await check('hiddenSurfaceAndInspectedFixtureReady',async()=>{
      assert.equal(win.isVisible(),false);assert.equal(page.backgroundWindow.isVisible(),false);assert.equal(BrowserWindow.getFocusedWindow(),focus);assert.equal(page.wc.getBackgroundThrottling(),true);
    });
    report.passed=true;
  }catch(error){report.failure=error.stack;report.passed=false;}
  finally{page?.close();win?.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');app.exit(report.passed?0:1);}
}
