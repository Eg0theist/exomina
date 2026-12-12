// A finite real-import rejection check with no unhandledRejection listener.
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chatFileAction } from '../../desktop/chat-link-open.mjs';
import { showChatFileMenu } from '../../desktop/chat-file-menu.mjs';
import { attachContextMenu } from '../../desktop/spellcheck.mjs';
import { copyBrowserConnectionCode } from '../../desktop/browser-pair-copy.mjs';
const route=process.argv[2];
assert.equal(process.listenerCount('unhandledRejection'),0);
const workspace=await mkdtemp(path.join(os.tmpdir(),'exomina-copy-rejection-'));
try{
 const error=Error('Synthetic clipboard rejection');
 let calls=0;
 const clipboard={writeText(){calls++;return new Promise((_,reject)=>setImmediate(()=>reject(error)));}};
 const options={workspace,excludePrivate:async()=>{},clipboard};
 if(route==='file-action')await assert.rejects(chatFileAction('./missing.txt',options,'copy'),actual=>actual===error);
 else if(route==='pair-code')await assert.rejects(copyBrowserConnectionCode('synthetic-pairing-value',{clipboard}),actual=>actual===error);
 else if(route==='file-menu'){
  const window=new EventEmitter();window.isDestroyed=()=>false;window.getContentBounds=()=>({width:900,height:700});
  let items,popup;
  const result=showChatFileMenu('./missing.txt',{...options,window,Menu:{buildFromTemplate(value){items=value;return {popup(value){popup=value;},closePopup(){}};}}});
  const rejected=assert.rejects(result,actual=>actual===error);
  const deadline=Date.now()+5000;while(!popup&&Date.now()<deadline)await new Promise(r=>setTimeout(r,1));
  assert.ok(popup);items.find(item=>item.label==='Copy path').click();popup.callback();await rejected;
  assert.equal(window.listenerCount('closed'),0);
 }else if(route==='app-menu'){
  const wc=new EventEmitter();wc.isDestroyed=()=>false;let items;const errors=[];
  attachContextMenu(wc,{clipboard,getSpellcheck:()=>({enabled:true}),setSpellcheckEnabled:async()=>{},onError:error=>errors.push(error),Menu:{buildFromTemplate(value){items=value;return {popup(){}};}}});
  wc.emit('context-menu',{}, {linkURL:'https://example.test/synthetic'});
  items.find(item=>item.label==='Copy link address').click();
  const deadline=Date.now()+5000;while(!errors.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,1));
  assert.deepEqual(errors,[error]);wc.removeAllListeners();
 }else throw Error('Unknown synthetic route');
 await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
 assert.equal(calls,1);assert.equal(process.listenerCount('unhandledRejection'),0);
 console.log(JSON.stringify({route,handled:true,calls,globalUnhandledHandlers:0}));
}finally{
 assert.equal(path.dirname(workspace),os.tmpdir());assert.match(path.basename(workspace),/^exomina-copy-rejection-/);
 await rm(workspace,{recursive:true,force:true});
}
