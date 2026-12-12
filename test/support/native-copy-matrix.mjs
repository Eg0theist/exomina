// Finite synthetic production-import probe. Never touches the OS clipboard.
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { chatFileAction } from '../../desktop/chat-link-open.mjs';
import { showChatFileMenu } from '../../desktop/chat-file-menu.mjs';
import { attachContextMenu } from '../../desktop/spellcheck.mjs';
import { attachBrowserContextMenu } from '../../desktop/browser-context-menu.mjs';
import { copyCards, copyPayloads } from './native-copy-cases.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function until(check){const deadline=Date.now()+5000;while(Date.now()<deadline){if(check())return;await new Promise(r=>setTimeout(r,1));}throw Error('Synthetic probe readiness failed');}

export async function runCopyMatrix(){
 const workspace=await mkdtemp(path.join(os.tmpdir(),'exomina-copy-completion-'));
 const inputs=[path.join(workspace,'雪 report (1).txt'),path.join(workspace,'β report (2).txt')];
 await Promise.all(inputs.map((file,i)=>writeFile(file,`Synthetic immutable input ${i}\n`)));
 const before=await Promise.all(inputs.map(async file=>hash(await readFile(file))));
 const reports=[];let activeUnhandled;
 const onUnhandled=reason=>activeUnhandled?.push(String(reason?.message||reason));
 // Only this isolated evidence process observes baseline escapes. Product code has no global handler.
 process.on('unhandledRejection',onUnhandled);
 try{
  for(const card of copyCards){
   const start=performance.now(),unhandled=[],errors=[],escaped=[],calls=[],outcomes=[],early=[];
   activeUnhandled=unhandled;
   const pending=[],popups=[],templates=[];let destroyed=false;
   const clipboard={writeText(text){
    const index=calls.length;calls.push(text);
    if(card.family==='synchronous-throw')throw Error(`Synthetic copy failure ${index}`);
    if(card.family==='immediate-rejection')return Promise.reject(Error(`Synthetic copy failure ${index}`));
    if(card.family==='synchronous-success')return undefined;
    const job=deferred();pending.push(job);return job.promise;
   }};
   const Menu={buildFromTemplate(items){templates.push(items);return {popup(options={}){popups.push(options);},closePopup(){}};}};
   const window=new EventEmitter();window.isDestroyed=()=>destroyed;window.getContentBounds=()=>({width:900,height:700});
   const wc=new EventEmitter();Object.assign(wc,{isDestroyed:()=>destroyed,getURL:()=>copyPayloads[0],isLoading:()=>false,
    navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},session:{},focus(){}});
   const options={clipboard,Menu,window,workspace,excludePrivate:async()=>{},shell:{},getSpellcheck:()=>({enabled:true}),setSpellcheckEnabled:async()=>{},onError:error=>errors.push(String(error?.message||error))};
   let detach;
   if(card.route==='app-menu')attachContextMenu(wc,options);
   if(card.route==='browser-menu')detach=attachBrowserContextMenu(wc,options);
   async function invoke(index){
    const payload=card.route==='file-action'||card.route==='file-menu'?inputs[index]:copyPayloads[index];
    if(card.route==='file-action'||card.route==='file-menu'){
     const result=card.route==='file-action'?chatFileAction(payload,options,'copy'):showChatFileMenu(payload,options);
     result.then(value=>outcomes.push({index,kind:'success',value}),error=>outcomes.push({index,kind:'error',message:error.message}));
     if(card.route==='file-menu'){
      const offset=templates.length;await until(()=>templates.length>offset);
      templates.at(-1).find(item=>item.label==='Copy path').click();popups.at(-1).callback();
     }
    }else{
     wc.emit('context-menu',{}, {linkURL:payload});
     const click=templates.at(-1).find(item=>item.label==='Copy link address').click;
     try{click();}catch(error){escaped.push(String(error.message||error));}
    }
    await until(()=>calls.length>index);await tick();await tick();
   }
   await invoke(0);
   if(pending.length){early.push(...outcomes);}
   if(card.family==='overlap'){
    await invoke(1);early.push(...outcomes);
    pending[1].resolve();await tick();await tick();
    pending[0].reject(Error('Synthetic copy failure 0'));
   }else if(card.family==='delayed-success')pending[0].resolve();
   else if(card.family==='delayed-rejection')pending[0].reject(Error('Synthetic copy failure 0'));
   await tick();await tick();
   const count=card.family==='overlap'?2:1;
   const expectedPayloads=(card.route==='file-action'||card.route==='file-menu'?inputs:copyPayloads).slice(0,count);
   const requestRoute=card.route==='file-action'||card.route==='file-menu';
   let resultCorrect;
   if(requestRoute){
    const expected=card.family==='overlap'?[{index:0,kind:'error',message:'Synthetic copy failure 0'},{index:1,kind:'success',value:{path:inputs[1],action:'copied-path'}}]
     :/rejection|throw/.test(card.family)?[{index:0,kind:'error',message:'Synthetic copy failure 0'}]
     :[{index:0,kind:'success',value:{path:inputs[0],action:'copied-path'}}];
    resultCorrect=JSON.stringify(outcomes.toSorted((a,b)=>a.index-b.index))===JSON.stringify(expected)&&early.length===0&&errors.length===0;
   }else{
    const expectedErrors=/rejection|throw|overlap/.test(card.family)?['Synthetic copy failure 0']:[];
    resultCorrect=JSON.stringify(errors)===JSON.stringify(expectedErrors)&&outcomes.length===0;
   }
   const payloadCorrect=JSON.stringify(calls)===JSON.stringify(expectedPayloads);
   const pass=payloadCorrect&&resultCorrect&&unhandled.length===0&&escaped.length===0;
   reports.push({...card,pass,payloadCorrect,resultCorrect,calls:count,early,outcomes,errors,unhandled,escaped,elapsedMs:performance.now()-start});
   detach?.();wc.removeAllListeners();window.removeAllListeners();activeUnhandled=null;
  }
  const after=await Promise.all(inputs.map(async file=>hash(await readFile(file))));
  return {at:new Date().toISOString(),scope:'24 synthetic real-module entries; injected clipboard, no OS clipboard or installed-main claim',reports,passed:reports.filter(r=>r.pass).length,total:reports.length,originalsUnchanged:JSON.stringify(before)===JSON.stringify(after)};
 }finally{
  process.removeListener('unhandledRejection',onUnhandled);
  if(path.dirname(workspace)!==os.tmpdir()||!path.basename(workspace).startsWith('exomina-copy-completion-'))throw Error('Invalid synthetic cleanup path');
  await rm(workspace,{recursive:true,force:true});
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const result=await runCopyMatrix();console.log(JSON.stringify(result));
}
