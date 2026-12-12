import test from 'node:test';
import assert from 'node:assert/strict';
import {collectMcpToolCatalog,MCP_CATALOG_LIMITS} from '../desktop/mcp-tool-catalog.mjs';
import {MCP_CATALOG_CASES,catalogTool} from './support/mcp-catalog-cases.mjs';

function supplied(pages,{elapsed=[],rejectAt}={}) {
  let time=0;
  const calls=[];
  const request=async(method,params,timeout)=>{
    const at=calls.length;
    calls.push({method,params,timeout});
    time+=elapsed[at]||0;
    if(calls.length===rejectAt)throw Error('synthetic request failed');
    assert(at<pages.length,'The collector requested a nonexistent synthetic page.');
    return structuredClone(pages[at]);
  };
  return {calls,request,now:()=>time};
}

for(const c of MCP_CATALOG_CASES) {
  if(c.id==='malformed') {
    for(const cursor of c.variants)test('catalog rejects nonstring cursor '+JSON.stringify(cursor),async()=>{
      const fixture=supplied([{tools:[catalogTool('first')],nextCursor:cursor}]);
      await assert.rejects(collectMcpToolCatalog(fixture.request,{now:fixture.now}),/invalid cursor/);
      assert.equal(fixture.calls.length,1);
    });
    continue;
  }
  test('catalog frozen contract: '+c.id,async()=>{
    const fixture=supplied(c.pages,c);
    if(c.error) {
      await assert.rejects(collectMcpToolCatalog(fixture.request,{now:fixture.now}),new RegExp(c.error));
      assert.equal(fixture.calls.length,c.calls);
    } else {
      assert.deepEqual((await collectMcpToolCatalog(fixture.request,{now:fixture.now})).map(t=>t.name),c.names);
      assert.equal(fixture.calls.length,c.pages.length);
      assert.deepEqual(fixture.calls.map(c=>c.params),[{},...c.pages.slice(0,-1).map(p=>({cursor:p.nextCursor}))]);
    }
    assert(fixture.calls.every(call=>call.method==='tools/list'));
    if(c.id==='deadline')assert.deepEqual(fixture.calls.map(c=>c.timeout),[30000,18000,6000]);
  });
}

test('catalog uses a single shrinking deadline even when all pages fit the time bound',async()=>{
  const f=supplied([{tools:[],nextCursor:'two'},{tools:[catalogTool('last')]}],{elapsed:[19000,10999]});
  assert.deepEqual((await collectMcpToolCatalog(f.request,{now:f.now})).map(t=>t.name),['last']);
  assert.deepEqual(f.calls.map(c=>c.timeout),[30000,11000]);
});

test('catalog refuses a final response arriving exactly at its deadline',async()=>{
  const f=supplied([{tools:[catalogTool('late')]}],{elapsed:[30000]});
  await assert.rejects(collectMcpToolCatalog(f.request,{now:f.now}),/timed out/);
  assert.equal(f.calls.length,1);
});

test('catalog never dispatches a request when its initial deadline already expired',async()=>{
  let time=0,calls=0;
  await assert.rejects(collectMcpToolCatalog(async()=>{calls++;return {tools:[]};},{now:()=>time++?30000:0}),/timed out/);
  assert.equal(calls,0);
});

test('a positive fractional remaining deadline never becomes a zero/infinite request timeout',async()=>{
  let calls=0,seen,first=true;
  const result=await collectMcpToolCatalog(async(_m,_p,ms)=>{calls++;seen=ms;return {tools:[]};},{now:()=>first?(first=false,0):29999.75});
  assert.deepEqual(result,[]);assert.equal(calls,1);assert.equal(seen,1);
});

test('byte limit measures UTF-8 of all result metadata and accepts the exact boundary',async()=>{
  const base={tools:[catalogTool('boundary')],metadata:''};
  const pad=MCP_CATALOG_LIMITS.bytes-Buffer.byteLength(JSON.stringify(base));
  const exact={...base,metadata:'x'.repeat(pad-3)+'中'};
  assert.equal(Buffer.byteLength(JSON.stringify(exact)),2000000);
  assert.deepEqual((await collectMcpToolCatalog(async()=>exact)).map(t=>t.name),['boundary']);
  const over={...exact,metadata:exact.metadata+'x'};
  await assert.rejects(collectMcpToolCatalog(async()=>over),/2,000,000/);
});

test('500 tools and 4096-unit opaque cursors are accepted without truncation',async()=>{
  const cursor='界'.repeat(4096);
  const pages=[{tools:Array.from({length:200},(_,i)=>catalogTool('first'+i)),nextCursor:cursor},{tools:Array.from({length:300},(_,i)=>catalogTool('last'+i))}];
  const f=supplied(pages);
  const result=await collectMcpToolCatalog(f.request,{now:f.now});
  assert.equal(result.length,500);assert.equal(result[0].name,'first0');assert.equal(result.at(-1).name,'last299');
  assert.equal(f.calls[1].params.cursor,cursor);
});

test('empty-string cursor participates in cycle detection',async()=>{
  const f=supplied([{tools:[],nextCursor:''},{tools:[],nextCursor:''}]);
  await assert.rejects(collectMcpToolCatalog(f.request,{now:f.now}),/repeated a cursor/);
  assert.equal(f.calls.length,2);
});

test('invalid response shapes never return a successful empty catalog',async()=>{
  for(const response of [null,[],{}, {tools:{}},{tools:null},{tools:'not-an-array'}])
    await assert.rejects(collectMcpToolCatalog(async()=>response),/invalid tool list/);
});

test('different supported partitions preserve every tool and source order',async()=>{
  const expected=Array.from({length:137},(_,i)=>catalogTool('tool_'+i));
  for(const size of [7,11,19,37,113,137]) {
    const groups=[];
    for(let i=0;i<expected.length;i+=size)groups.push(expected.slice(i,i+size));
    const pages=groups.map((tools,i)=>({tools,...(i<groups.length-1?{nextCursor:'opaque-'+i}:{})}));
    const f=supplied(pages);
    assert.deepEqual(await collectMcpToolCatalog(f.request,{now:f.now}),expected);
  }
});
