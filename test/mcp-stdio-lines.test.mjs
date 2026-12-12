import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {PassThrough} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';
import {StdioMcpClient} from '../desktop/external-mcp.mjs';
import {McpStdioLines,McpStdioLimitError,MCP_STDIO_MAX_UNITS,MCP_STDIO_BLOCK_UNITS} from '../desktop/mcp-stdio-lines.mjs';
import {STDIO_CASES,partition,probeClient} from './support/mcp-stdio-cases.mjs';

for(const c of STDIO_CASES)test('frozen stdio routing and 256 chunkings: '+c.name,()=>{
 for(let seed=1;seed<=256;seed++){
  const p=probeClient(StdioMcpClient,c.ids);
  for(const chunk of partition(c.wire,seed))p.client.consume(chunk);
  assert.deepEqual(p.events,c.events,`seed ${seed}`);assert.deepEqual([...p.client.pending.keys()],c.pending);
  assert.equal(p.client.dead,false);assert.equal(p.kills,0);assert.equal(p.client.framer.bufferedUnits,c.remainder?.length??0);
  if(c.completion){p.client.consume(c.completion);assert.deepEqual(p.events,c.completedEvents);assert.equal(p.client.framer.bufferedUnits,0);}
  p.client.fail(Error('fixture disposal'));
 }
});

for(const length of [16383,16384,16385,32767,32768,32769])test('block and LF boundaries at '+length,()=>{
 const text=('a🧭\r').repeat(Math.ceil(length/4)).slice(0,length),wire=text+'\nsecond\r\nlast';
 for(let seed=1;seed<=8;seed++){
  const framer=new McpStdioLines(),lines=[];
  for(const chunk of partition(wire,seed))framer.push(chunk,line=>{lines.push(line);});
  assert.deepEqual(lines,[text,'second\r']);assert.equal(framer.bufferedUnits,4);
  framer.push('\n',line=>{lines.push(line);});assert.deepEqual(lines,[text,'second\r','last']);assert.equal(framer.bufferedUnits,0);
 }
});

test('one-character and empty chunks retain bounded fragment metadata and release completed state',()=>{
 const framer=new McpStdioLines(),count=100000;
 for(let i=0;i<count;i++)framer.push('x',()=>assert.fail('no LF yet'));
 assert.equal(framer.bufferedUnits,count);assert(framer.fragments.length<MCP_STDIO_BLOCK_UNITS);assert(framer.blocks.length<=Math.floor(count/MCP_STDIO_BLOCK_UNITS));
 const refs=framer.fragments.length;
 for(let i=0;i<10000;i++)framer.push('',()=>assert.fail('empty chunk'));
 assert.equal(framer.fragments.length,refs);
 framer.push('\n',line=>{assert.equal(line,'x'.repeat(count));assert.equal(framer.bufferedUnits,0);assert.equal(framer.blocks.length,0);assert.equal(framer.fragments.length,0);});
 assert.equal(framer.bufferedUnits,0);assert.equal(framer.blocks.length,0);assert.equal(framer.fragments.length,0);
});

test('the original 40,000,000 UTF-16-unit whole-delivery boundary is exact',()=>{
 const framer=new McpStdioLines();let delivered=0;
 framer.push('x'.repeat(MCP_STDIO_MAX_UNITS-1)+'\n',line=>{assert.equal(line.length,MCP_STDIO_MAX_UNITS-1);delivered++;});
 assert.equal(delivered,1);assert.equal(framer.bufferedUnits,0);
 // Equality without LF is accepted; the following LF would exceed the budget.
 framer.push('🧭',()=>assert.fail('not complete'));
 framer.push('x'.repeat(MCP_STDIO_MAX_UNITS-2),()=>assert.fail('not complete'));
 assert.equal(framer.bufferedUnits,MCP_STDIO_MAX_UNITS);
 assert.throws(()=>framer.push('\n',()=>assert.fail('oversized delivery')),McpStdioLimitError);
 framer.clear();assert.equal(framer.bufferedUnits,0);
 assert.throws(()=>framer.push('\n'+'x'.repeat(MCP_STDIO_MAX_UNITS),()=>assert.fail('must refuse before early LF')),McpStdioLimitError);
 assert.equal(framer.bufferedUnits,0);
 framer.push('x',()=>assert.fail('not complete'));
 assert.throws(()=>framer.push('\n'+'x'.repeat(MCP_STDIO_MAX_UNITS-1),()=>assert.fail('must account for prior partial')),McpStdioLimitError);
 framer.clear();
});

test('oversized production delivery rejects every pending request before even a valid prefix dispatches',()=>{
 const p=probeClient(StdioMcpClient,[1,2]),prefix=JSON.stringify({jsonrpc:'2.0',id:1,result:{wouldResolve:true}})+'\n';
 p.client.consume(prefix+'x'.repeat(MCP_STDIO_MAX_UNITS+1-prefix.length));
 assert.equal(p.kills,1);assert.equal(p.client.dead,true);assert.equal(p.client.pending.size,0);assert.equal(p.client.framer.bufferedUnits,0);
 assert.deepEqual(p.events.map(e=>[e.kind,e.id]),[['reject',1],['reject',2]]);assert(p.events.every(e=>/40 MB safety limit/.test(e.message)));
});

for(const value of ['null','false','42','"synthetic"','[]','[{}]','{}','{"jsonrpc":"1.0"}','{invalid'])test('terminal invalid output contains '+value,()=>{
 const p=probeClient(StdioMcpClient,[1,2,3]),first=JSON.stringify({jsonrpc:'2.0',id:1,result:{first:true}})+'\n',later=JSON.stringify({jsonrpc:'2.0',id:2,result:{late:true}})+'\n';
 assert.doesNotThrow(()=>p.client.consume(first+value+'\n'+later));
 assert.equal(p.client.dead,true);assert.equal(p.client.pending.size,0);assert.equal(p.client.framer.bufferedUnits,0);assert.equal(p.kills,1);
 assert.deepEqual(p.events.map(e=>[e.kind,e.id]),[['resolve',1],['reject',2],['reject',3]]);
 const events=structuredClone(p.events);p.client.consume(later);p.client.fail(Error('late pipe error'));p.client.fail(Error('late close'));
 assert.deepEqual(p.events,events);assert.equal(p.kills,1);assert.equal(p.client.framer.blocks.length,0);assert.equal(p.client.framer.fragments.length,0);
});

test('uncoercible server error text remains pending until contained failure rejects it',()=>{
 const p=probeClient(StdioMcpClient);
 assert.doesNotThrow(()=>p.client.consume('{"jsonrpc":"2.0","id":1,"error":{"message":{"toString":null}}}\n'));
 assert.equal(p.events.length,1);assert.equal(p.events[0].kind,'reject');assert.match(p.events[0].message,/invalid JSON-RPC/);assert.equal(p.client.pending.size,0);assert.equal(p.client.dead,true);
});

test('terminal failure clears request timers rather than sending later cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const p=probeClient(StdioMcpClient,[]);
 const pending=p.client.request('synthetic/pending',{},{timeout:100});
 const rejected=assert.rejects(pending,/invalid JSON-RPC/);
 p.client.consume('null\n');await rejected;
 t.mock.timers.tick(1000);
 assert.equal(p.events.filter(e=>e.kind==='write'&&e.value.method==='notifications/cancelled').length,0);assert.equal(p.client.pending.size,0);
});

test('a pre-aborted stdio request creates no pending work or wire traffic', async () => {
  const {client, events} = probeClient(StdioMcpClient, []);
  const signal = AbortSignal.abort();
  await assert.rejects(client.request('tools/call', {}, {signal}), /before dispatch/);
  assert.deepEqual(events, []);
  assert.equal(client.pending.size, 0);
  assert.deepEqual(getEventListeners(signal, 'abort'), []);
});

test('a completed stdio request detaches its abort listener before the next request', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {client, events} = probeClient(StdioMcpClient, []);
  const controller = new AbortController();
  const result = client.request('tools/call', {}, {signal: controller.signal, timeout: 100});
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  client.consume('{"jsonrpc":"2.0","id":1,"result":"exact reply"}\n');
  assert.equal(await result, 'exact reply');
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  assert.equal(client.pending.size, 0);
  controller.abort();
  t.mock.timers.tick(1000);
  assert.deepEqual(events.map(event => event.value.method), ['tools/call']);
});

test('a stdio timeout detaches its abort listener and cancels exactly once', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {client, events} = probeClient(StdioMcpClient, []);
  const controller = new AbortController();
  const rejected = assert.rejects(
    client.request('tools/call', {}, {signal: controller.signal, timeout: 100}),
    /timed out/
  );
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(client.pending.size, 0);
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  controller.abort();
  assert.deepEqual(events.map(event => event.value.method), [
    'tools/call', 'notifications/cancelled'
  ]);
  assert.equal(events[1].value.params.requestId, 1);
});

test('an initialize timeout sends no cancellation notification', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {client, events} = probeClient(StdioMcpClient, []);
  const rejected = assert.rejects(client.request('initialize', {}, {timeout: 100}), /timed out/);
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(client.pending.size, 0);
  assert.deepEqual(events.map(event => event.value.method), ['initialize']);
});

test('terminal stdio failure detaches abort listeners for every pending request', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {client, events} = probeClient(StdioMcpClient, []);
  const controller = new AbortController();
  const options = {signal: controller.signal, timeout: 100};
  const failures = [0, 1].map(() =>
    assert.rejects(client.request('tools/call', {}, options), /lost synthetic pipe/)
  );
  client.fail(new Error('lost synthetic pipe'));
  await Promise.all(failures);
  assert.equal(client.pending.size, 0);
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  controller.abort();
  t.mock.timers.tick(1000);
  assert.deepEqual(events.map(event => event.value.method), ['tools/call', 'tools/call']);
});

for (const failingMethod of ['tools/call', 'notifications/cancelled']) {
  test(`stdio cleans up when writing ${failingMethod} throws`, async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const {client} = probeClient(StdioMcpClient, []);
    const controller = new AbortController();
    const writes = [];
    client.child.stdin.write = line => {
      const {method} = JSON.parse(line);
      writes.push(method);
      if (method === failingMethod) {
        throw new Error('lost synthetic input');
      }
    };
    const error = failingMethod === 'tools/call' ? /lost synthetic input/ : /effect is unknown/;
    const rejected = assert.rejects(
      client.request('tools/call', {}, {signal: controller.signal, timeout: 100}), error
    );
    controller.abort();
    await rejected;
    t.mock.timers.tick(1000);
    assert.deepEqual(writes, failingMethod === 'tools/call'
      ? ['tools/call'] : ['tools/call', 'notifications/cancelled']);
    assert.equal(client.pending.size, 0);
    assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
  });
}

test('close releases an incomplete frame even with no child process',async()=>{
 const client=new StdioMcpClient({id:'synthetic',command:process.execPath});
 client.consume('x'.repeat(50000));assert.equal(client.framer.bufferedUnits,50000);
 await client.close();assert.equal(client.dead,true);assert.equal(client.framer.bufferedUnits,0);assert.equal(client.framer.blocks.length,0);assert.equal(client.framer.fragments.length,0);
 client.consume('more');assert.equal(client.framer.bufferedUnits,0);
});

test('actual stream decoder byte partitions preserve UTF-8 and existing invalid-byte replacements',()=>{
 const prefix=Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"text":"ä 中文 🧭 '),suffix=Buffer.from('"}}\n');
 const bytes=Buffer.concat([prefix,Buffer.from([0xc3,0x28,0xf0,0x9f]),suffix]);
 const decoder=new StringDecoder('utf8'),expected=JSON.parse(decoder.write(bytes)+decoder.end()).result;
 for(let split=0;split<=bytes.length;split++){
  const p=probeClient(StdioMcpClient),stream=new PassThrough();stream.setEncoding('utf8');stream.on('data',chunk=>p.client.consume(chunk));
  stream.write(bytes.subarray(0,split));stream.end(bytes.subarray(split));
  assert.deepEqual(p.events,[{kind:'resolve',id:1,result:expected}],`byte split ${split}`);assert.equal(p.client.dead,false);assert.equal(p.client.framer.bufferedUnits,0);
 }
});
