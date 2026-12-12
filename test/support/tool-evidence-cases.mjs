import path from 'node:path';
import {createHash} from 'node:crypto';
import {ProviderManager} from '../../desktop/providers.mjs';
import {ChatMemoryTree} from '../../desktop/chat-memory-tree.mjs';
import {ChatMemoryService} from '../../desktop/chat-memory-service.mjs';
import {toolResultHistory} from '../../desktop/chat-memory-records.mjs';

export const sha = text => createHash('sha256').update(text).digest('hex');
const large = id => ({source:id,body:'A'.repeat(11000)+' [MIDDLE-'+id+'] '+'B'.repeat(11000),ending:'END-'+id});
const block = text => ({type:'text',text});
function specimen(id,family,value,text,duplicate,{before=[],after=[],error=false,benefit=false}={}) {
 const content=[...before,block(text),...after];
 // Fixed oracle: preserve every source block, append the compact structured
 // copy only for a declared distinct representation. Not computed by matcher.
 const parts=content.map(item=>item.type==='text'?item.text:item.type==='resource_link'?JSON.stringify({name:item.name,uri:item.uri}):'['+item.type+' content omitted]');
 if(!duplicate)parts.push(JSON.stringify(value));
 const history=(error?'Tool error: ':'')+parts.join('\n');
 return {id,family,result:{content,structuredContent:value,...(error?{isError:true}:{})},duplicate,benefit,text,history,markers:benefit?['[MIDDLE-'+id+']','END-'+id]:[]};
}
export function toolEvidenceCases(){
 const cases=[];
 for(let i=1;i<=4;i++){const id='C'+i,value=large(id);cases.push(specimen(id,'compact',value,JSON.stringify(value),true,{benefit:true}));}
 for(let i=1;i<=4;i++){const id='F'+i,value=large(id);let text=JSON.stringify(value,null,[2,4,'\t',2][i-1]);if(i===4)text=text.replaceAll('\n','\r\n');cases.push(specimen(id,'formatted',value,text,true,{benefit:true}));}
 for(let i=1;i<=4;i++){
  const value={source:'S'+i,strings:['space tab\t CR\r LF\n','quote\" backslash\\ end','🧭 中文 é','literal \\u0061'],nested:[null,true,false,12,-3.5,{a:[]}]};
  let text=JSON.stringify(value,null,i===1?'\t':2);if(i===2)text=' \t\r\n'+text+'\r\n\t ';if(i===3)text=text.replaceAll('\n','\r\n');
  cases.push(specimen('S'+i,'strings',value,text,true));
 }
 cases.push(specimen('V1','distinct',{n:1},'{"n":1.0}',false));
 cases.push(specimen('V2','distinct',{n:0},'{"n":-0}',false));
 cases.push(specimen('V3','distinct',{a:1,b:2},'{"b":2,"a":1}',false));
 cases.push(specimen('V4','distinct',{s:'a'},'{"s":"\\u0061"}',false));
 cases.push(specimen('N1','malformed',{n:12},'{"n":1 2}',false));
 cases.push(specimen('N2','malformed',{b:true},'{"b":tru e}',false));
 cases.push(specimen('N3','malformed',{n:1},'{"n":1}\nSource note.',false));
 cases.push(specimen('N4','malformed',{n:1},'{\u00a0"n":1}',false));
 cases.push(specimen('M1','mixed',{code:'not_ready',observation:'synthetic'},'{\n  "code": "not_ready",\n  "observation": "synthetic"\n}',true,{error:true,before:[block('Inspect current state before another action.')]}));
 cases.push(specimen('M2','mixed',{observed:true},'{\n "observed": true\n}',true,{before:[{type:'image',mimeType:'image/png',data:'dGVzdA=='}],after:[{type:'audio',mimeType:'audio/wav',data:'dGVzdA=='},block('Independent note.')]}));
 cases.push(specimen('M3','mixed',{observed:true},'{\n "observed": true\n}',true,{before:[{type:'resource_link',name:'Synthetic report',uri:'synthetic://report'}],after:[block('{\n "observed": true\n}')]}));
 cases.push(specimen('M4','mixed',{type:'resource_link',name:'Synthetic report',uri:'synthetic://report'},'Independent source text.',false,{after:[{type:'resource_link',name:'Synthetic report',uri:'synthetic://report'}]}));
 return cases;
}

// Run the same native handler and host recording/tree routes used by the app.
// The caller owns a fresh synthetic temporary directory and its disposal.
export async function evidenceJourneys(directory,cases=toolEvidenceCases()){
 let current,calls=0;
 const manager=new ProviderManager({dataDir:path.join(directory,'provider'),workspace:directory,isProviderEnabled:()=>true,codexPath:process.execPath,claudePath:process.execPath,gateway:{url:'http://127.0.0.1:1',token:'synthetic',script:path.join(directory,'unused.mjs')},callTool:async()=>{calls++;return current;},spawnImpl:()=>{throw Error('This fixture must not launch a provider.');}});
 manager.adapters.clear();
 const tree=new ChatMemoryTree(path.join(directory,'memory'));
 const service=new ChatMemoryService({tree,compactor:{notify:()=>{},stats:()=>({state:'idle'}),close:async()=>{}},settings:()=>({chatMemoryEnabled:true,chatMemorySummaries:false})});
 const state={provider:'codex',conversationId:'synthetic',sessionId:'thread-tool',turnId:'turn-tool',codexPermissionsVerified:true,dynamicItems:true,toolDefinitions:[{name:'observe'}],reject:()=>{}};
 manager.active.set('synthetic',state);
 const rows=[];
 try{
  for(const c of cases){
   current=c.result;const before=JSON.stringify(current),callBefore=calls,start=performance.now();
   const native=await manager.codexRequest('item/tool/call',{threadId:'thread-tool',turnId:'turn-tool',tool:'observe',arguments:{}});
   const projected=toolResultHistory(current);
   await service.hostResult(c.id,'one','observe',projected);
   const recorded=await tree.zoom(c.id,0,1,{limit:32000});
   const nativeTexts=native.contentItems.filter(item=>item.type==='inputText').map(item=>item.text);
   const expectedTexts=current.content.filter(item=>item.type==='text').map(item=>item.text);
   rows.push({id:c.id,family:c.family,duplicate:c.duplicate,benefit:c.benefit,native,history:recorded.text,sourceId:recorded.id,eventKey:recorded.eventKey,metadata:recorded.metadata,sourceHash:sha(before),unchanged:JSON.stringify(current)===before,calls:calls-callBefore,nativeBytes:Buffer.byteLength(JSON.stringify(native)),historyBytes:Buffer.byteLength(recorded.text),historyExact:recorded.text===c.history,nativeOriginalsExact:expectedTexts.every(text=>nativeTexts.includes(text)),markers:c.markers.map(marker=>({marker,found:recorded.text.includes(marker)})),elapsedMs:performance.now()-start});
  }
  return {rows,calls,failures:service.failures};
 }finally{manager.active.clear();manager.close();await service.close();}
}
