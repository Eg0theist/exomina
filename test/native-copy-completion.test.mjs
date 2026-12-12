import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatFileAction } from '../desktop/chat-link-open.mjs';
import { showChatFileMenu } from '../desktop/chat-file-menu.mjs';
import { copyBrowserConnectionCode } from '../desktop/browser-pair-copy.mjs';
import { attachContextMenu } from '../desktop/spellcheck.mjs';
import { copyCards } from './support/native-copy-cases.mjs';

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){const deadline=Date.now()+5000;while(Date.now()<deadline){if(check())return;await new Promise(r=>setTimeout(r,1));}throw Error('Synthetic menu not ready');}
async function child(script,args=[]){
 return new Promise((resolve,reject)=>{
  const proc=spawn(process.execPath,[fileURLToPath(new URL(script,import.meta.url)),...args],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';const timer=setTimeout(()=>{proc.kill();reject(Error('Finite synthetic clipboard child exceeded15s'));},15000);
  proc.stdout.setEncoding('utf8');proc.stderr.setEncoding('utf8');proc.stdout.on('data',part=>stdout+=part);proc.stderr.on('data',part=>stderr+=part);
  proc.once('error',error=>{clearTimeout(timer);reject(error);});proc.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout,stderr});});
 });
}
function menuFixture(clipboard,onError){
 const wc=new EventEmitter();let destroyed=false,template,popups=0;
 Object.assign(wc,{isDestroyed:()=>destroyed,replaceMisspelling(){},session:{addWordToSpellCheckerDictionary(){}}});
 const options={clipboard,getSpellcheck:()=>({enabled:true}),setSpellcheckEnabled(){},Menu:{buildFromTemplate(items){template=items;return {popup(){popups++;}};}}};
 if(onError!==undefined)options.onError=onError;
 return {wc,options,open(params){wc.emit('context-menu',{},params);return template;},destroy(){destroyed=true;},get popups(){return popups;}};
}

test('24 independent native copy cards preserve exact completion, payloads, error ownership and inputs',async()=>{
 const result=await child('./support/native-copy-matrix.mjs');
 assert.equal(result.code,0,result.stderr);assert.equal(result.signal,null);assert.equal(result.stderr,'');
 const report=JSON.parse(result.stdout);
 assert.deepEqual(report.reports.map(item=>item.id),copyCards.map(item=>item.id));
 assert.equal(report.total,24);assert.equal(report.passed,24,JSON.stringify(report.reports.filter(item=>!item.pass)));assert.equal(report.originalsUnchanged,true);
 for(const row of report.reports){assert.deepEqual(row.unhandled,[]);assert.deepEqual(row.escaped,[]);assert.deepEqual(row.early,[]);}
});
for(const route of ['file-action','file-menu','app-menu','pair-code'])test(`${route}: rejection finishes in a finite process with no global suppression`,async()=>{
 const result=await child('./support/native-copy-rejection-child.mjs',[route]);
 assert.equal(result.code,0,result.stderr);assert.equal(result.signal,null);assert.equal(result.stderr,'');
 assert.deepEqual(JSON.parse(result.stdout),{route,handled:true,calls:1,globalUnhandledHandlers:0});
});

test('pair code requires an existing code and makes no clipboard call for missing codes',async()=>{
 let calls=0;const clipboard={writeText(){calls++;}};
 for(const code of [undefined,null,'',false,0])await assert.rejects(copyBrowserConnectionCode(code,{clipboard}),/Create a browser connection code first\./);
 assert.equal(calls,0);
});
test('pair code success waits for the exact write and preserves the empty response contract',async()=>{
 const job=deferred(),values=[];let settled=false;
 const result=copyBrowserConnectionCode('17493:synthetic-code-雪',{clipboard:{writeText(text){values.push(text);return job.promise;}}});
 result.then(()=>settled=true);await tick();assert.equal(settled,false);assert.deepEqual(values,['17493:synthetic-code-雪']);
 job.resolve();assert.deepEqual(await result,{});assert.equal(settled,true);
});
test('pair code propagates the original synchronous and asynchronous errors',async()=>{
 const error=Error('Synthetic pairing failure');
 for(const writeText of [()=>{throw error;},()=>Promise.reject(error)])await assert.rejects(copyBrowserConnectionCode('synthetic',{clipboard:{writeText}}),actual=>actual===error);
});
test('overlapping pair copies retain their own out-of-order completion and exact values',async()=>{
 const first=deferred(),second=deferred(),values=[];
 const clipboard={writeText(value){values.push(value);return values.length===1?first.promise:second.promise;}};
 const a=copyBrowserConnectionCode('first',{clipboard}),b=copyBrowserConnectionCode('second',{clipboard});
 const error=Error('First failed');const rejected=assert.rejects(a,actual=>actual===error);
 second.resolve();assert.deepEqual(await b,{});first.reject(error);await rejected;assert.deepEqual(values,['first','second']);
});
test('synchronous void clipboard adapters remain compatible',async()=>{
 const values=[];assert.deepEqual(await copyBrowserConnectionCode('synthetic',{clipboard:{writeText:value=>{values.push(value);}}}),{});assert.deepEqual(values,['synthetic']);
});

test('app menu preserves checkbox arguments, native roles and spelling choices',async()=>{
 const f=menuFixture({writeText(){}},()=>assert.fail('No error expected'));
 const actions=[];f.options.setSpellcheckEnabled=function(value){actions.push(['setting',value,this]);};
 f.wc.replaceMisspelling=value=>actions.push(['spelling',value]);f.wc.session.addWordToSpellCheckerDictionary=value=>actions.push(['dictionary',value]);
 attachContextMenu(f.wc,f.options);
 const items=f.open({isEditable:true,misspelledWord:'synth',dictionarySuggestions:['synthetic'],editFlags:{canUndo:true,canRedo:false,canCut:false,canCopy:true,canPaste:true}});
 assert.deepEqual(items.filter(item=>item.role).map(item=>item.role),['undo','redo','cut','copy','paste','selectAll']);
 assert.equal(items.find(item=>item.role==='redo').enabled,false);assert.ok(items.filter(item=>item.role).every(item=>item.click===undefined));
 const receiver={nativeMenu:true};const setting=items.find(item=>item.label==='Check spelling');await setting.click.call(receiver,{checked:false},{},{control:true});
 // The original lexical adapter calls the supplied setting function as a plain function.
 assert.deepEqual(actions.shift(),['setting',false,undefined]);
 await items.find(item=>item.label==='synthetic').click();await items.find(item=>item.label==='Add to dictionary').click();assert.deepEqual(actions,[['spelling','synthetic'],['dictionary','synth']]);
});
test('app menu handles settings and spelling callback failures once without copied values',async()=>{
 const errors=[],error=Error('Synthetic failure'),f=menuFixture({writeText(){}},value=>errors.push(value));
 f.options.setSpellcheckEnabled=async()=>{throw error;};f.wc.replaceMisspelling=()=>{throw error;};
 attachContextMenu(f.wc,f.options);
 const items=f.open({isEditable:true,misspelledWord:'synth',dictionarySuggestions:['synthetic'],editFlags:{}});
 await items.find(item=>item.label==='Check spelling').click({checked:false});await items.find(item=>item.label==='synthetic').click();assert.deepEqual(errors,[error,error]);
});
test('app menu error hook is terminal even when the hook throws or rejects',async()=>{
 for(const onError of [()=>{throw Error('Reporter failed');},()=>Promise.reject(Error('Reporter failed'))]){
  const f=menuFixture({writeText:()=>Promise.reject(Error('Copy failed'))},onError);attachContextMenu(f.wc,f.options);
  const items=f.open({linkURL:'https://example.test/value'});await assert.doesNotReject(items[0].click());await tick();
 }
});
test('default warning contains no copied value or error message',async t=>{
 const warnings=[];t.mock.method(console,'warn',(...args)=>warnings.push(args));
 const value='https://example.test/not-for-logs';const f=menuFixture({writeText:()=>Promise.reject(Error(value))});attachContextMenu(f.wc,f.options);
 await f.open({linkURL:value})[0].click();assert.deepEqual(warnings,[['A native context-menu action could not finish.']]);
});
test('closed app contents cannot open or dispatch a menu, including queued callbacks',async()=>{
 let calls=0;const f=menuFixture({writeText(){calls++;}},()=>assert.fail('No error'));attachContextMenu(f.wc,f.options);
 const items=f.open({linkURL:'https://example.test/value'});const pending=items[0].click();f.destroy();await pending;items[0].click();f.open({linkURL:'https://example.test/other'});await tick();assert.equal(calls,0);assert.equal(f.popups,1);
});

test('file guards and menu cancellation do not write; selected pending failure survives owner close',async t=>{
 const workspace=await mkdtemp(path.join(os.tmpdir(),'exomina-copy-guards-'));
 t.after(async()=>{assert.equal(path.dirname(workspace),os.tmpdir());assert.match(path.basename(workspace),/^exomina-copy-guards-/);await rm(workspace,{recursive:true,force:true});});
 const file=path.join(workspace,'Synthetic report.txt');await writeFile(file,'Unchanged synthetic source');
 const job=deferred();let calls=0;
 const base={workspace,clipboard:{writeText(){calls++;return job.promise;}},excludePrivate:async()=>{}};
 await assert.rejects(chatFileAction(file,{...base,excludePrivate:async()=>{throw Error('Private path');}},'copy'),/Private path/);assert.equal(calls,0);
 const make=()=>{const window=new EventEmitter();window.isDestroyed=()=>false;window.getContentBounds=()=>({width:900,height:700});let items,popup;return {window,get items(){return items;},get popup(){return popup;},Menu:{buildFromTemplate(value){items=value;return {popup(value){popup=value;},closePopup(){}};}}};};
 const cancelled=make();const empty=showChatFileMenu(file,{...base,...cancelled});await until(()=>cancelled.popup);cancelled.popup.callback();assert.deepEqual(await empty,{cancelled:true});await cancelled.items[2].click();assert.equal(calls,0);
 const closed=make();const result=showChatFileMenu(file,{...base,...closed});await until(()=>closed.popup);closed.items[2].click();await until(()=>calls===1);closed.window.emit('closed');assert.deepEqual(await result,{cancelled:true});job.reject(Error('Late copy failed'));await tick();await tick();assert.equal(calls,1);assert.equal(closed.window.listenerCount('closed'),0);assert.equal(await readFile(file,'utf8'),'Unchanged synthetic source');
});
