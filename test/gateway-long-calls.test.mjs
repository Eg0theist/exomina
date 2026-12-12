import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createGateway} from '../desktop/gateway.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Sends one tool call and records when the response headers arrived and every body chunk.
function call(gateway,{stream=true}={}){
 return new Promise((resolve,reject)=>{
  const started=Date.now(),request=http.request(gateway.url,{method:'POST',headers:{Authorization:'Bearer '+gateway.token,...(stream?{'X-Exomina-Stream':'1'}:{})}},response=>{
   const headersAfter=Date.now()-started,chunks=[];response.on('data',chunk=>chunks.push(chunk.toString('utf8')));
   response.on('end',()=>resolve({status:response.statusCode,streamed:response.headers['x-exomina-stream']==='1',headersAfter,chunks,body:JSON.parse(chunks.join(''))}));
  });
  request.on('error',reject);request.end(JSON.stringify({method:'tools/call',conversationId:'test',params:{name:'slow',arguments:{}}}));
 });
}

test('streamed and plain errors do not serialize thrown objects or stack details',async()=>{
 for(const failure of [{stack:'private',toString:()=> 'private'}, Error('Failure\n    at private')]){
  const gateway=await createGateway({isActive:()=>true,definitions:()=>[],callTool:async()=>{throw failure;}});
  try{
   for(const stream of [true,false]){
    const reply=await call(gateway,{stream});
    assert.equal(reply.status,stream?200:400);
    assert.equal(reply.body.error,'The tool call failed.');
   }
  }finally{await gateway.close();}
 }
});

test('a long tool call is answered at once and kept alive until the tool finishes',async()=>{
 const gateway=await createGateway({keepAliveMs:40,isActive:()=>true,definitions:()=>[],callTool:async()=>{await wait(400);return {content:[{type:'text',text:'done'}]};}});
 try{
  const reply=await call(gateway);
  assert.equal(reply.status,200);assert.equal(reply.streamed,true);
  assert.ok(reply.headersAfter<250,`headers took ${reply.headersAfter}ms although the tool needs 400ms`);
  assert.ok(reply.chunks.filter(chunk=>chunk.trim()==='').length>=3,'keep-alive whitespace arrives while the tool runs');
  assert.deepEqual(reply.body,{ok:true,result:{content:[{type:'text',text:'done'}]}});
 }finally{gateway.close();}
});

test('a failing long call reports its error in the answer, and nothing is written after the client leaves',async()=>{
 const gateway=await createGateway({keepAliveMs:20,isActive:()=>true,definitions:()=>[],callTool:async()=>{await wait(60);throw Error('The worker stopped.');}});
 try{
  const reply=await call(gateway);
  assert.equal(reply.status,200);assert.deepEqual(reply.body,{ok:false,error:'The worker stopped.'});
  // A client that hangs up mid-call must not crash the server or leave a timer writing to a closed socket.
  await new Promise(resolve=>{const request=http.request(gateway.url,{method:'POST',headers:{Authorization:'Bearer '+gateway.token,'X-Exomina-Stream':'1'}},response=>{response.once('data',()=>{request.destroy();resolve();});});request.on('error',()=>{});request.end(JSON.stringify({method:'tools/call',conversationId:'test',params:{name:'slow',arguments:{}}}));});
  await wait(150);assert.equal((await call(gateway)).status,200);
 }finally{gateway.close();}
});

test('a caller that does not ask for the kept-alive answer gets the earlier plain reply',async()=>{
 const gateway=await createGateway({keepAliveMs:20,isActive:()=>true,definitions:()=>[],callTool:async()=>{await wait(200);return {content:[]};}});
 try{
  const reply=await call(gateway,{stream:false});
  assert.equal(reply.streamed,false);assert.ok(reply.headersAfter>=180);assert.deepEqual(reply.body,{content:[]});
 }finally{gateway.close();}
});

test('the tool bridge returns the result of a kept-alive call and the tool\'s own error message',async()=>{
 let fail=false;
 const gateway=await createGateway({keepAliveMs:30,isActive:()=>true,definitions:()=>[],callTool:async(name,args)=>{await wait(150);if(fail)throw Error('Synthetic tool refusal.');return {content:[{type:'text',text:'echo '+args.value}]};}});
 const child=spawn(process.execPath,[fileURLToPath(new URL('../desktop/mcp-stdio.mjs',import.meta.url))],{env:{...process.env,EXOMINA_TOOL_GATEWAY:gateway.url,EXOMINA_TOOL_TOKEN:gateway.token,EXOMINA_TOOL_CONVERSATION:'test'},stdio:['pipe','pipe','pipe'],windowsHide:true});
 try{
  let buffer='';const replies=[],waiting=[];
  child.stdout.on('data',chunk=>{buffer+=chunk;let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);if(!line.trim())continue;const reply=JSON.parse(line),next=waiting.shift();if(next)next(reply);else replies.push(reply);}});
  const ask=request=>new Promise(resolve=>{waiting.push(resolve);child.stdin.write(JSON.stringify(request)+'\n');});
  const good=await ask({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'echo',arguments:{value:'Grüße'}}});
  assert.deepEqual(good.result,{content:[{type:'text',text:'echo Grüße'}]});
  fail=true;
  const bad=await ask({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'echo',arguments:{value:'x'}}});
  assert.equal(bad.error.message,'Synthetic tool refusal.');
  gateway.close();await wait(50);
  const dropped=await ask({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'echo',arguments:{value:'x'}}});
  assert.match(dropped.error.message,/connection to Exomina's tool server dropped/);assert.match(dropped.error.message,/check its result before repeating/);
 }finally{child.kill();gateway.close();}
});

for (const stream of [true, false]) {
 test(`gateway shutdown disconnects a held ${stream ? 'streamed' : 'plain'} reply`, {
  timeout: 10000,
 }, async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const run = {};
  let dispatches = 0;
  let serializations = 0;
  const gateway = await createGateway({
   getRun: () => run,
   isActive: () => true,
   definitions: () => [],
   keepAliveMs: 10,
   async callTool(_name, _args, _id, scope) {
    dispatches++;
    entered.resolve(scope);
    await release.promise;
    finished.resolve();
    return {
     toJSON() {
      serializations++;
      return {content: [{type: 'text', text: 'Held result'}]};
     },
    };
   },
  });
  const abort = new AbortController();
  let deadline;
  try {
   const lease = gateway.forConversation('fixture');
   gateway.script = 'synthetic-bridge.mjs';
   assert.equal(lease.script, gateway.script);
   const response = fetch(gateway.url, {
    method: 'POST',
    headers: {
     Authorization: 'Bearer ' + lease.token,
     ...(stream ? {'X-Exomina-Stream': '1'} : {}),
    },
    body: JSON.stringify({
     method: 'tools/call',
     conversationId: 'fixture',
     params: {name: 'hold'},
    }),
    signal: abort.signal,
   });
   const outcome = response.then(reply => reply.text()).then(
    body => ({body}),
    error => ({error}),
   );
   deadline = setTimeout(() => abort.abort(), 3000);
   const scope = await Promise.race([
    entered.promise,
    outcome.then(({error}) => assert.fail(error || 'Tool never entered.')),
   ]);
   if (stream) {
    assert.equal((await response).headers.get('x-exomina-stream'), '1');
   }
   assert.equal(scope.isActive(), true);
   gateway.close();
   gateway.close();

   const {error} = await outcome;
   assert.ok(error instanceof TypeError && !abort.signal.aborted,
    'Gateway should disconnect the caller while the tool is still held.');
   assert.equal(scope.isActive(), false);
   assert.throws(() => gateway.forConversation('fixture'), /closed/);

   release.resolve();
   await finished.promise;
   await new Promise(resolve => setImmediate(resolve));
   assert.equal(dispatches, 1);
   assert.equal(serializations, 0);
  } finally {
   clearTimeout(deadline);
   abort.abort();
   release.resolve();
   gateway.close();
  }
 });
}
