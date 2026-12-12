import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {cancelChat} from '../desktop/chat-cancellation.mjs';
import {StdioMcpClient,ExternalMcpTools,toolAlias} from '../desktop/external-mcp.mjs';
import {temporaryDirectory} from './support/temporary-directory.mjs';
const server=fileURLToPath(new URL('./support/mcp-response-server.mjs',import.meta.url));
const config=(scenario,log)=>({id:scenario,name:'Synthetic '+scenario,command:process.execPath,args:[server,scenario,...(log?[log]:[])],enabled:true});

for(const scenario of ['healthy','decoder','large'])test('finite real stdio preserves '+scenario+' responses',{timeout:8000},async()=>{
 const client=new StdioMcpClient(config(scenario));
 try{
  await client.connect();assert.equal((await client.listTools())[0].name,'echo');
  const result=await client.request('tools/call',{name:'echo',arguments:{}},{timeout:5000});
  if(scenario==='large'){assert.equal(result.content[0].text,'x'.repeat(8*1024*1024));assert.equal(result.structuredContent.size,8*1024*1024);}
  else if(scenario==='decoder')assert.equal(result.content[0].text,'ä 中文 🧭 �(�');
  else{assert.equal(result.content[0].text,'synthetic ä 中文 🧭');assert.equal(result.content[1].data,'c3ludGhldGlj');assert.deepEqual(result.structuredContent,{synthetic:true});}
  assert.equal(client.framer.bufferedUnits,0);assert.equal(client.pending.size,0);assert.equal(client.dead,false);
 }finally{await client.close();}
 assert.equal(client.dead,true);assert.equal(client.framer.bufferedUnits,0);
});

test('real null reply fails its pending call without throwing from the pipe or delivering the later result',{timeout:5000},async()=>{
 const client=new StdioMcpClient(config('null-response'));
 try{await client.connect();await assert.rejects(client.request('tools/call',{name:'echo',arguments:{}},{timeout:1500}),/invalid JSON-RPC/);assert.equal(client.dead,true);assert.equal(client.pending.size,0);assert.equal(client.framer.bufferedUnits,0);}finally{await client.close();}
});

test('unterminated output at EOF remains a failed call, never an implicitly completed frame',{timeout:5000},async()=>{
 const client=new StdioMcpClient(config('eof'));
 try{await client.connect();await assert.rejects(client.request('tools/call',{name:'echo',arguments:{}},{timeout:1500}),/MCP server stopped/);assert.equal(client.dead,true);assert.equal(client.pending.size,0);assert.equal(client.framer.bufferedUnits,0);}finally{await client.close();}
});

test('manager contains malformed initialization, reaches a healthy server and preserves separate approvals without replay',{timeout:8000},async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-stdio-response-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const log=path.join(dir,'wire.jsonl'),servers=[config('null-initialize',log),config('healthy',log)],approvals=[];let accept=true;
 const external=new ExternalMcpTools({getSettings:()=>({externalMcpServers:servers}),approve:async r=>{approvals.push(r.title);return accept;}});
 try{
  const result=await external.refresh('synthetic-chat');
  assert.equal(result.status.find(s=>s.id==='null-initialize').connected,false);assert.match(result.status.find(s=>s.id==='null-initialize').error,/invalid JSON-RPC/);
  assert.equal(result.status.find(s=>s.id==='healthy').connected,true);assert.equal(external.clients.has('null-initialize'),false);
  assert.deepEqual(external.definitions.map(d=>d.name),[toolAlias('healthy','echo')]);
  accept=false;assert.equal((await external.call(toolAlias('healthy','echo'),{},'synthetic-chat')).isError,true);
  let wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(wire.filter(m=>m.method==='tools/call').length,0);
  accept=true;assert.equal((await external.call(toolAlias('healthy','echo'),{},'synthetic-chat')).content[0].text,'synthetic ä 中文 🧭');
  wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(wire.filter(m=>m.method==='initialize').length,2);assert.equal(wire.filter(m=>m.method==='tools/call').length,1);
  assert.deepEqual(approvals,['Start Synthetic null-initialize','Start Synthetic healthy','Synthetic healthy: echo','Synthetic healthy: echo']);
 }finally{await external.close();}
});


test('manager never replays a failed approved call and can still call another healthy server',{timeout:8000},async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'exomina-stdio-call-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const log=path.join(dir,'wire.jsonl'),servers=[config('null-response',log),config('healthy',log)],approvals=[];
 const external=new ExternalMcpTools({getSettings:()=>({externalMcpServers:servers}),approve:async r=>{approvals.push(r.title);return true;}});
 try{
  await external.refresh('synthetic-chat');
  const bad=toolAlias('null-response','echo'),good=toolAlias('healthy','echo');
  const failed=await external.call(bad,{},'synthetic-chat');assert.equal(failed.isError,true);assert.match(failed.content[0].text,/invalid JSON-RPC/);
  assert.equal(external.clients.get('null-response').client.pending.size,0);assert.equal(external.clients.get('null-response').client.framer.bufferedUnits,0);
  const second=await external.call(bad,{},'synthetic-chat');assert.equal(second.isError,true);assert.match(second.content[0].text,/disconnected.*inspect the target/i);
  assert.equal((await external.call(good,{},'synthetic-chat')).content[0].text,'synthetic ä 中文 🧭');
  const wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(wire.filter(m=>m.method==='initialize').length,2);
  assert.equal(wire.filter(m=>m.scenario==='null-response'&&m.method==='tools/call').length,1);
  assert.equal(wire.filter(m=>m.scenario==='healthy'&&m.method==='tools/call').length,1);
  assert.deepEqual(approvals,['Start Synthetic null-response','Start Synthetic healthy','Synthetic null-response: echo','Synthetic healthy: echo']);
 }finally{await external.close();}
});

test('Stop cancels one dispatched stdio call and unblocks freshly approved calls',
 {timeout: 8000}, async t => {
  const dir = await temporaryDirectory(t, 'exomina-mcp-cancel-');
  const log = path.join(dir, 'target.jsonl');
  const configs = [config('cancellation', log), config('healthy')];
  const approvals = [];
  const external = new ExternalMcpTools({
    getSettings: () => ({externalMcpServers: configs}),
    approve: request => {
      approvals.push([request.conversationId, request.title]);
      return true;
    }
  });
  const readWire = async () => (await fs.readFile(log, 'utf8'))
    .split('\n').slice(0, -1).map(JSON.parse);
  const target = toolAlias('cancellation', 'echo');
  const sibling = toolAlias('healthy', 'echo');
  const run = {toolController: new AbortController()};
  const {signal} = run.toolController;

  try {
    assert.equal((await external.refresh('setup')).toolCount, 2);
    const client = external.clients.get('cancellation').client;
    const pending = external.call(target, {hold: true}, 'stopped-chat', {signal});
    let sent;
    const deadline = performance.now() + 3000;
    do {
      sent = (await readWire()).find(message => message.method === 'tools/call');
      if (!sent) {
        await delay(10);
      }
    } while (!sent && performance.now() < deadline);
    assert.ok(sent, 'the subprocess received the original call');

    const queued = external.call(target, {text: 'never sent'}, 'stopped-chat', {signal});
    const healthy = external.call(sibling, {}, 'other-chat');
    const next = external.call(target, {text: 'exact fresh result'}, 'other-chat');
    const start = performance.now();
    cancelChat('stopped-chat', {
      queues: {stop: async () => {}},
      active: new Map([['stopped-chat', run]]),
      updater: {merge: {}},
      approvals: new Map(),
      providers: {cancel() {}}
    });

    const results = await Promise.race([
      Promise.all([pending, queued, healthy, next]),
      delay(1000, null, {ref: false})
    ]);
    assert.ok(results, 'Stop must release the connector queue within 1 second');
    t.diagnostic('Stop to both approved results: ' + Math.round(performance.now() - start) + ' ms');
    const [cancelled, discarded, healthyResult, nextResult] = results;
    assert.equal(cancelled.isError, true);
    assert.match(cancelled.content[0].text, /cancelled.*effect is unknown/i);
    assert.equal(discarded.isError, true);
    assert.equal(healthyResult.content[0].text, 'synthetic ä 中文 🧭');
    assert.equal(nextResult.content[0].text, 'exact fresh result', 'ignore the late reply');
    assert.equal(client.pending.size, 0);
    assert.equal(client.dead, false);
    assert.equal(external.clients.get('cancellation').client, client);

    const messages = (await readWire()).filter(message =>
      ['tools/call', 'notifications/cancelled'].includes(message.method)
    );
    assert.deepEqual(messages.map(message => message.method), [
      'tools/call', 'notifications/cancelled', 'tools/call'
    ]);
    assert.equal(messages[1].params.requestId, sent.id);
    assert.equal(messages[2].params.arguments.text, 'exact fresh result');
    assert.deepEqual(approvals, [
      ['setup', 'Start Synthetic cancellation'],
      ['setup', 'Start Synthetic healthy'],
      ['stopped-chat', 'Synthetic cancellation: echo'],
      ['other-chat', 'Synthetic healthy: echo'],
      ['other-chat', 'Synthetic cancellation: echo']
    ]);
  } finally {
    await external.close();
  }
});

