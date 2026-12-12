import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {StdioMcpClient,ExternalMcpTools,toolAlias} from '../desktop/external-mcp.mjs';
import {collectMcpToolCatalog} from '../desktop/mcp-tool-catalog.mjs';

const server=fileURLToPath(new URL('./support/mcp-catalog-server.mjs',import.meta.url));
const config=(id,scenario,log)=>({id,name:'Synthetic '+id,command:process.execPath,args:[server,scenario,log],enabled:true});
async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-catalog-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return {log:path.join(dir,'wire.jsonl'),read:async()=> {
    try{return (await fs.readFile(path.join(dir,'wire.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  }};
}
async function until(check) {
  const end=performance.now()+3000;
  do {if(await check())return;await delay(10);}while(performance.now()<end);
  throw Error('Synthetic pending-page checkpoint was not reached.');
}

test('real stdio preserves empty and multilingual opaque cursors and exact later-page names',{timeout:5000},async t=>{
  const f=await fixture(t),client=new StdioMcpClient(config('only','opaque-empty',f.log));
  try {
    await client.connect();
    const tools=await client.listTools();
    assert.deepEqual(tools.map(t=>t.name),['alpha','后页','omega']);
    const calls=await f.read();
    assert.deepEqual(calls.filter(c=>c.method==='tools/list').map(c=>c.params),[{},{cursor:''},{cursor:' 页 / opaque == '}]);
    assert.equal(calls.filter(c=>c.method==='tools/call').length,0);
  } finally {await client.close();}
});

for(const [scenario,error,calls] of [
  ['too-many-pages',/20 pages/,20],
  ['too-many-bytes',/2,000,000/,2],
  ['too-many-tools',/500 tools/,2],
  ['malformed',/invalid cursor/,1],
  ['repeat',/repeated a cursor/,2],
  ['request-error',/synthetic request failed/,2],
]) test('real stdio explicitly fails '+scenario,{timeout:5000},async t=>{
  const f=await fixture(t),client=new StdioMcpClient(config('only',scenario,f.log));
  try {
    await client.connect();
    await assert.rejects(client.listTools(),error);
    const wire=await f.read();
    assert.equal(wire.filter(c=>c.method==='tools/list').length,calls);
    assert.equal(wire.filter(c=>c.method==='tools/call').length,0);
  } finally {await client.close();}
});

test('manager publishes the complete supported catalog and preserves separate invocation approval',{timeout:5000},async t=>{
  const f=await fixture(t),cfg=config('complete','opaque-empty',f.log),approvals=[];
  let accept=true;
  const external=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[cfg]}),approve:async r=>{approvals.push(r.title);return accept;}});
  try {
    const result=await external.refresh('synthetic-chat');
    assert.deepEqual(result.status.map(s=>({id:s.id,connected:s.connected,toolCount:s.toolCount})),[{id:'complete',connected:true,toolCount:3}]);
    assert.deepEqual(external.definitions.map(d=>d.name),['alpha','后页','omega'].map(n=>toolAlias('complete',n)));
    assert.equal((await f.read()).filter(c=>c.method==='tools/call').length,0);
    accept=false;
    assert.equal((await external.call(toolAlias('complete','omega'),{},'synthetic-chat')).isError,true);
    assert.equal((await f.read()).filter(c=>c.method==='tools/call').length,0);
    accept=true;
    assert.equal((await external.call(toolAlias('complete','omega'),{},'synthetic-chat')).content[0].text,'synthetic:omega');
    assert.equal(approvals.length,3);
    assert.equal((await f.read()).filter(c=>c.method==='tools/call').length,1);
  } finally {await external.close();}
});

for(const scenario of ['too-many-pages','too-many-bytes','malformed','invalid-definition'])test('manager withholds all '+scenario+' tools and continues to the healthy next server',{timeout:5000},async t=>{
  const f=await fixture(t),bad=config('bad',scenario,f.log),good=config('good','single',f.log),approved=[];
  const external=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[bad,good]}),approve:async r=>{approved.push(r.title);return true;}});
  try {
    const result=await external.refresh('synthetic-chat');
    assert.equal(result.status.find(s=>s.id==='bad').connected,false);
    assert(result.status.find(s=>s.id==='bad').error);
    assert.equal(result.status.find(s=>s.id==='good').connected,true);
    assert.deepEqual(external.definitions.map(d=>d.name),['alpha','beta'].map(n=>toolAlias('good',n)));
    assert.equal(external.clients.has('bad'),false);
    const before=await f.read();
    assert.equal(before.filter(c=>c.method==='tools/call').length,0);
    assert.equal(before.filter(c=>c.method==='initialize').length,2);
    assert.deepEqual(approved,['Start Synthetic bad','Start Synthetic good']);
    assert.equal((await external.call(toolAlias('good','beta'),{},'synthetic-chat')).content[0].text,'synthetic:beta');
  } finally {await external.close();}
});

test('disconnect during a pending discovery page releases the queue and exposes no prefix',{timeout:6000},async t=>{
  const f=await fixture(t),bad=config('bad','pending-second',f.log),good=config('good','single',f.log);
  const external=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[bad,good]}),approve:async()=>true});
  try {
    const refresh=external.refresh('synthetic-chat');
    await until(async()=>(await f.read()).filter(c=>c.method==='tools/list').length===2);
    await external.disconnect('bad');
    const result=await refresh;
    assert.equal(result.status.find(s=>s.id==='bad').connected,false);
    assert.equal(result.status.find(s=>s.id==='good').connected,true);
    assert.deepEqual(external.definitions.map(d=>d.name),['alpha','beta'].map(n=>toolAlias('good',n)));
    assert.equal((await f.read()).filter(c=>c.method==='tools/call').length,0);
  } finally {await external.close();}
});

test('the remaining discovery deadline reaches real stdio timeout and cancellation',{timeout:5000},async t=>{
  const f=await fixture(t),client=new StdioMcpClient(config('only','pending-second',f.log));
  let offset=0,lastTimeout;
  try {
    await client.connect();
    const now=()=>performance.now()+offset;
    const request = async (method, params, timeout) => {
      lastTimeout = timeout;
      const result = await client.request(method, params, {timeout});
      offset=29750; // Consume most of the one overall budget without a 30-second test.
      return result;
    };
    await assert.rejects(collectMcpToolCatalog(request,{now}),/MCP tools\/list timed out/);
    assert(lastTimeout>0&&lastTimeout<=250);
    assert.equal(client.pending.size,0);
    await until(async()=>(await f.read()).some(c=>c.method==='notifications/cancelled'));
    const wire=await f.read();
    assert.equal(wire.filter(c=>c.method==='tools/list').length,2);
    assert.equal(wire.filter(c=>c.method==='notifications/cancelled').length,1);
    assert.equal(wire.filter(c=>c.method==='tools/call').length,0);
  } finally {await client.close();}
});
