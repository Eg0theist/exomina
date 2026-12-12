import test from 'node:test';
import assert from 'node:assert/strict';
import {FEATURE_API} from '../desktop/feature-api-declaration.mjs';
import {BOOTSTRAP_SOURCE} from '../desktop/feature-bootstrap.mjs';
import {preflightSource,createDraftRepairCounter} from '../desktop/feature-preflight.mjs';
// A deliberately narrow static extractor: fail on new object syntax rather than silently omit paths.
function entries(source){
 const parts=[];let start=0,stack=[],quote=null;
 for(let i=0;i<source.length;i++){
  const c=source[i];if(quote){if(c==='\\')i++;else if(c===quote)quote=null;continue;}
  if(c==='"'||c==="'"){quote=c;continue;}
  if('({['.includes(c))stack.push(c);
  if(')}]'.includes(c))assert.equal(stack.pop(),{')':'(',']':'[','}':'{'}[c]);
  if(c===','&&!stack.length){parts.push(source.slice(start,i));start=i+1;}
 }
 assert.equal(stack.length,0);assert.equal(quote,null);parts.push(source.slice(start));
 return parts.filter(s=>s.trim());
}
function paths(body,prefix=''){
 return entries(body).flatMap(entry=>{
  const m=entry.trim().match(/^([a-zA-Z]+)(?::([\s\S]*))?$/);assert.ok(m,'Unsupported API declaration: '+entry);
  const name=prefix+m[1],value=m[2]?.trim();
  if(value?.startsWith('Object.freeze({')){assert.ok(value.endsWith('})'));return paths(value.slice(15,-2),name+'.');}
  return [name];
 });
}
test('declaration matches every bootstrap method path in both directions',()=>{
 const start=BOOTSTRAP_SOURCE.indexOf('const api={');assert.ok(start>=0);
 const end=BOOTSTRAP_SOURCE.indexOf('\n};',start);assert.ok(end>start);
 const actual=paths(BOOTSTRAP_SOURCE.slice(start+11,end)).sort();
 assert.deepEqual(actual,Object.keys(FEATURE_API).sort());
 assert.notDeepEqual(actual,Object.keys({...FEATURE_API,missing:{}}).sort());
});
test('unknown APIs, missing permissions and exact argument count carry source locations',()=>{
 const result=preflightSource("\nexomina.noSuchAPI();\nexomina.notify('hi');\nexomina.storage.set('key');");
 assert.equal(result.ok,false);assert.deepEqual(result.diagnostics.map(d=>[d.code,d.line,d.column]),[['unknown_api',2,1],['permission',3,1],['arity',4,1]]);
});
test('literal contents and comments never become host calls',()=>{
 const source="const a='exomina.bogus()'; /* exomina.bogus() */ const r=/exomina.bogus()/; const t=\x60exomina.bogus()\x60; // exomina.bogus()\nexomina.storage.set('x',{a:[1,2]});";
 assert.deepEqual(preflightSource(source).diagnostics,[]);
});
test('optional arguments, nested callbacks and declared permissions are accepted',()=>{
 assert.deepEqual(preflightSource("exomina.fetch('https://example.com');exomina.ai.ask('hello');exomina.tools.handle('x',()=>({x:1,y:2}));",{network:['example.com'],ai:true}).diagnostics,[]);
});
test('dynamic, aliased, spread and interpolated access explicitly cannot be analysed',()=>{
 for(const source of ["const alias=exomina;alias.foo();","exomina['notify']('x')","exomina.notify(...args)","const x=\x60${exomina.notify('x')}\x60"]){
  const result=preflightSource(source,{notify:true});assert.equal(result.complete,false,source);assert.ok(result.diagnostics.some(d=>d.code==='cannot_analyse'),source);
 }
});
test('source, diagnostic and time bounds; one authoring repair per draft',()=>{
 assert.equal(preflightSource('a'.repeat(30),{},{sourceBytes:10}).complete,false);
 assert.equal(preflightSource('exomina.bad();'.repeat(100),{},{diagnostics:3}).diagnostics.length,3);
 assert.equal(preflightSource('exomina.info()',{},{milliseconds:-1}).complete,false);
 const counter=createDraftRepairCounter(),a={},b={};assert.equal(counter.claim(a),true);assert.equal(counter.claim(a),false);assert.equal(counter.claim(b),true);
});
