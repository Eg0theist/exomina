import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {toolEvidenceCases,evidenceJourneys} from './support/tool-evidence-cases.mjs';
import {codexToolResult} from '../desktop/codex-tool-results.mjs';
import {toolResultHistory} from '../desktop/chat-memory-records.mjs';
import {ProviderManager} from '../desktop/providers.mjs';

async function scratch(t){const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-tool-evidence-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}

test('24 fixed results preserve evidence through real native and history routes',async t=>{
 const dir=await scratch(t),cases=toolEvidenceCases(),result=await evidenceJourneys(dir,cases);
 assert.equal(result.calls,24);assert.equal(result.failures,0);
 for(const [i,row]of result.rows.entries())await t.test(row.id+' '+row.family,()=>{
  const c=cases[i];assert.equal(row.unchanged,true);assert.equal(row.calls,1);assert.equal(row.historyExact,true);assert.equal(row.sourceId,0);assert.equal(row.eventKey,'host:one:output:part:0');assert.deepEqual(row.metadata,{tool:'observe'});
  const expected=c.result.content.map(item=>item.type==='text'?{type:'inputText',text:item.text}:item.type==='image'?{type:'inputImage',imageUrl:'data:'+item.mimeType+';base64,'+item.data}:item.type==='audio'?{type:'inputAudio',audioUrl:'data:'+item.mimeType+';base64,'+item.data}:{type:'inputText',text:JSON.stringify(item)});
  // M4 preserves the preexisting exact compact match of converted resource metadata.
  if(!c.duplicate&&c.id!=='M4')expected.push({type:'inputText',text:'MCP structured content (source data):\n'+JSON.stringify(c.result.structuredContent)});
  assert.deepEqual(row.native,{success:!c.result.isError,contentItems:expected});
  assert.equal(row.history,c.history);assert.equal(row.nativeOriginalsExact,true);assert.equal(row.markers.every(x=>x.found),true);
 });
});

test('separate fragments, embedded resources and adjacent results cannot establish a new match',()=>{
 const fragmented={content:[{type:'text',text:'{"n":'},{type:'text',text:'1}'}],structuredContent:{n:1}};
 assert.equal(codexToolResult(fragmented).contentItems.length,3);
 assert.equal(toolResultHistory(fragmented),'{"n":\n1}\n{"n":1}');
 const resource={content:[{type:'resource',resource:{uri:'synthetic://document',mimeType:'application/json',text:'{\n "n": 1\n}'}}],structuredContent:{n:1}};
 assert.equal(codexToolResult(resource).contentItems.length,2);assert.equal(toolResultHistory(resource),'[resource content omitted]\n{"n":1}');
 codexToolResult({content:[{type:'text',text:'{\n "n": 1\n}'}],structuredContent:{n:1}});
 assert.equal(codexToolResult({content:[{type:'text',text:'Independent observation'}],structuredContent:{n:1}}).contentItems.length,2);
});

test('history retains redaction, removed structured fields and final joined clipping',()=>{
 const result={content:[{type:'text',text:'Report\npassword=synthetic-secret\nObserved.'}],structuredContent:{value:3,password:'synthetic-secret',nested:{access_token:'synthetic-token'},thinking:'synthetic-hidden',blob:'synthetic-blob'}};
 const text=toolResultHistory(result);assert.equal(text.includes('synthetic-secret'),false);assert.equal(text.includes('synthetic-token'),false);assert.equal(text.includes('synthetic-hidden'),false);assert.equal(text.includes('synthetic-blob'),false);assert.match(text,/"value":3/);assert.match(text,/credential redacted/);
 // A complete standalone JSON block is the only new suppression unit.
 assert.equal(toolResultHistory({content:[{type:'text',text:'password='},{type:'text',text:'{\n "n": 1\n}'}],structuredContent:{n:1}}),'password=\n{\n "n": 1\n}');
 const large='🧭'.repeat(20000),clipped=toolResultHistory({content:[{type:'text',text:large}],structuredContent:{other:true}});
 assert.ok(clipped.length<=30000);assert.match(clipped,/tool output clipped: middle omitted/);assert.ok(!/[\uD800-\uDBFF]$/.test(clipped));assert.match(clipped,/"other":true/);
 // Sanitized values that differ from raw JSON are preserved as a second copy.
 const raw='{"password":"synthetic-secret","n":1}',redacted=toolResultHistory({content:[{type:'text',text:raw}],structuredContent:{password:'synthetic-secret',n:1}});
 assert.equal(redacted.includes('synthetic-secret'),false);assert.equal(redacted.split('\n').length,2);
});

test('original text is read once and structured serialization is not repeated',()=>{
 let reads=0,serializations=0;
 const result={content:[{type:'text',get text(){if(++reads!==1)throw Error('Text getter repeated');return '{\n "n": 1\n}';}}],structuredContent:{toJSON(){serializations++;return {n:1};}}};
 assert.equal(codexToolResult(result).contentItems.length,1);assert.equal(reads,1);assert.equal(serializations,1);
 reads=0;assert.equal(toolResultHistory({content:result.content,structuredContent:{n:1}}),'{\n "n": 1\n}');assert.equal(reads,1);
});

test('duplicate suppression preserves complete existing text limits and media outcomes',()=>{
 const cap=8*1024*1024,overhead=JSON.stringify({body:''},null,2).length,value={body:'x'.repeat(cap-overhead)},text=JSON.stringify(value,null,2);
 assert.equal(Buffer.byteLength(text),cap);const native=codexToolResult({content:[{type:'text',text}],structuredContent:value});assert.equal(native.contentItems.length,1);assert.equal(native.contentItems[0].text,text);
 assert.throws(()=>codexToolResult({content:[{type:'text',text:text+' '}],structuredContent:value}),/8 MiB text limit/);
 assert.throws(()=>codexToolResult({content:[{type:'text',text:'x'.repeat(cap)},{type:'text',text:'x'}]}),/8 MiB text limit/);
 const incomplete=codexToolResult({content:[{type:'text',text:'{\n "n": 1\n}'},{type:'video',data:'synthetic'}],structuredContent:{n:1}});
 assert.equal(incomplete.success,false);assert.match(incomplete.contentItems.at(-1).text,/effects may already be complete/);
});

test('conversion failure after dispatch is explicit and never replays the action',async t=>{
 const dir=await scratch(t);let calls=0;const manager=new ProviderManager({dataDir:dir,workspace:dir,isProviderEnabled:()=>true,codexPath:process.execPath,claudePath:process.execPath,gateway:{url:'http://127.0.0.1:1',token:'synthetic',script:path.join(dir,'unused.mjs')},callTool:async()=>{calls++;return {content:[{type:'text',text:'Action complete.'}],structuredContent:[]};},spawnImpl:()=>{throw Error('No provider launch permitted');}});manager.adapters.clear();
 t.after(()=>{manager.active.clear();manager.close();});
 manager.active.set('synthetic',{provider:'codex',conversationId:'synthetic',sessionId:'thread',turnId:'turn',codexPermissionsVerified:true,dynamicItems:true,toolDefinitions:[{name:'observe'}],reject:()=>{}});
 const response=await manager.codexRequest('item/tool/call',{threadId:'thread',turnId:'turn',tool:'observe',arguments:{}});
 assert.equal(calls,1);assert.equal(response.success,false);assert.match(response.contentItems[0].text,/effects may already be complete/);
});
