import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceJsonInput,selectWorkspaceJson,JSON_SELECTION_LIMITS as L} from '../desktop/workspace-json.mjs';
import {jsonSelectionCases} from './support/json-selection-cases.mjs';
const options=pointers=>workspaceJsonInput({json:{pointers}});
const read=(data,pointers=[''])=>selectWorkspaceJson(data,options(pointers),{path:'input.json',sha256:'a'.repeat(64)});
for(const item of jsonSelectionCases)test('append-time golden pointers, raw tokens and UTF16 ranges: '+item.name,()=>{for(const task of item.tasks){const result=read(item.text,task.pointers);assert.deepEqual(result.results,task.expected);for(const entry of result.results)if(entry.found)assert.equal(item.text.slice(entry.start,entry.end),entry.raw);}});
for(const [data,type] of [['0','number'],['-0','number'],['1.2300E+400','number'],['1e-9999','number'],['9007199254740993','number'],['true','boolean'],['false','boolean'],['null','null'],['""','string'],['{}','object'],['[]','array']])test('root exact lexeme '+data,()=>assert.deepEqual(read(' \n'+data+'\t').results,[{pointer:'',found:true,type,start:2,end:data.length+2,raw:data}]));
test('overlapping/root selections retain request order and exact token bounds',()=>{const source=' { "a": [ {"b": 42} ] }\r\n',result=read(source,['/a/0/b','','/a','/a/0']);assert.deepEqual(result.results.map(x=>x.raw),['42','{ "a": [ {"b": 42} ] }','[ {"b": 42} ]','{"b": 42}']);});
test('RFC6901 examples, no normalization, no object prototype traversal',()=>{const document={foo:['bar','baz'],'':0,'a/b':1,'c%d':2,'e^f':3,'g|h':4,'i\\j':5,'k"l':6,' ':7,'m~n':8,'~1':9,'01':10,'-':11,'__proto__':12};const data=JSON.stringify(document),pointers=['/foo/0','/','/a~1b','/c%d','/e^f','/g|h','/i\\j','/k"l','/ ','/m~0n','/~01','/01','/-','/toString'];const result=read(data,pointers);assert.deepEqual(result.results.map(x=>x.found?JSON.parse(x.raw):'MISSING'),['bar',0,1,2,3,4,5,6,7,8,9,10,11,'MISSING']);});
test('canonical array indices and scalar descent never invent a value',()=>{const result=read('[null,{"00":1,"-":2}]',['/0','/00','/01','/-','/2','/9007199254740993','/0/a','/1/00','/1/-']);assert.deepEqual(result.results.map(x=>x.found?x.raw:null),['null',null,null,null,null,null,null,'1','2']);});
for(const source of ['', ' ', '[', '{', '[1,]', '{"a":1,}', '{a:1}', '{"a" 1}', '{"a":}', 'truefalse', '01', '-01', '+1', '.', '1.', '1e', '1e+', '--1', 'NaN', 'Infinity', 'null null', '/*a*/0', '\u00a00', '0\u00a0', '\ufeff\ufeff0', ' \ufeff0', '"raw\nline"', '"\\x20"', '"\\u123"', '"\\u12xz"', '"\\"', '"open'])test('strict invalid syntax withholds selections '+JSON.stringify(source),()=>assert.throws(()=>read(source),error=>error.code==='WORKSPACE_JSON_INVALID'));
for(const source of ['{"chosen":1,"a":2,"a":3}', '{"chosen":1,"nested":{"a":0,"\\u0061":1}}', '{"a/b":1,"a\\/b":2}', '{"🧪":1,"\\uD83E\\uDDEA":2}', '{"":0,"":1}'])test('duplicate decoded keys including unselected content refuse whole selection '+source,()=>assert.throws(()=>read(source,['/chosen']),/Duplicate decoded/));
test('same key in separate objects is valid; case and normalization stay distinct',()=>{assert.deepEqual(read('{"a":{"x":1},"b":{"x":2},"é":3,"é":4,"X":5}',['/a/x','/b/x','/é','/é','/X','/x']).results.map(x=>x.raw),['1','2','3','4','5',undefined]);});
for(const source of ['"\\uD800"','"\\uDC00"','"\\uD800x"','"\\uD800\\uD800"','{"chosen":1,"bad":"\\uDC00"}','"\ud800"','"\udc00"'])test('unpaired Unicode refuses selected and unselected strings '+JSON.stringify(source),()=>assert.throws(()=>read(source,['/chosen']),/surrogate/));
for(const source of ['"\\uD800\\uDC00"','"🧪"','"\\u0000"','"\ufeff"','"\u2028\u2029"'])test('valid Unicode escapes and literal characters '+source,()=>assert.equal(read(source).results[0].raw,source));
for(const json of [null,[],{}, {pointers:[]},{pointers:['a']},{pointers:['#']},{pointers:['/~']},{pointers:['/~2']},{pointers:['/a~x']},{pointers:['\ud800']},{pointers:['','']},{pointers:[0]},{pointers:['/'+ 'a'.repeat(512)]},{pointers:Array.from({length:17},(_,i)=>'/'+i)},{pointers:[''],extra:1}])test('invalid request '+JSON.stringify(json),()=>assert.throws(()=>workspaceJsonInput({json})));
for(const key of ['find','table','zip','offset','limit'])test('no mixed mode '+key,()=>assert.throws(()=>workspaceJsonInput({json:{pointers:['']},[key]:key==='offset'?0:{}}),/combined/));
test('request snapshots are deeply immutable and absent mode leaves ordinary input alone',()=>{const pointers=['/a'],input={pointers},saved=workspaceJsonInput({json:input});pointers[0]='/b';input.pointers=[];assert.deepEqual(saved.pointers,['/a']);assert.ok(Object.isFrozen(saved)&&Object.isFrozen(saved.pointers));assert.equal(workspaceJsonInput({}),null);});
test('exact raw-token bound omits one-over with recoverable range',()=>{for(const length of [8190,8191]){const raw='"'+'x'.repeat(length)+'"',entry=read(raw).results[0];assert.equal(entry.end,raw.length);if(length===8190)assert.equal(entry.raw,raw);else{assert.equal(entry.raw,undefined);assert.equal(entry.rawOmitted,'value-too-large');}}});
test('depth and value bounds are inclusive; omitted root does not stop validation',()=>{assert.equal(read('['.repeat(128)+'0'+']'.repeat(128)).values,129);assert.throws(()=>read('['.repeat(129)+'0'+']'.repeat(129)),/depth 128/);assert.equal(read('['+'0,'.repeat(99998)+'0]').values,100000);assert.throws(()=>read('['+'0,'.repeat(99999)+'0]'),/100000 values/);});
test('individual and aggregate decoded-key bounds count occurrences and UTF16 units',()=>{const key='🧪'.repeat(2048);assert.equal(read(JSON.stringify({[key]:0}),['/absent']).values,2);assert.throws(()=>read(JSON.stringify({[key+'x']:0})),/4096/);const keys=Array.from({length:256},(_,i)=>'x'.repeat(4092)+String(i).padStart(4,'0'));assert.equal(read(JSON.stringify(Object.fromEntries(keys.map(k=>[k,0]))),['/absent']).values,257);assert.throws(()=>read(JSON.stringify(Object.fromEntries([...keys.map(k=>[k,0]),['a',0]]))),/1048576/);});
test('raw character and serialized escaping limits refuse whole request',()=>{assert.throws(()=>read(' '.repeat(L.characters+1)),/8 Mi/);const data=JSON.stringify(Object.fromEntries(Array.from({length:16},(_,i)=>['k'+i,'\\'.repeat(3000)])));assert.throws(()=>read(data,Array.from({length:16},(_,i)=>'/k'+i)),/64 KiB/);assert.throws(()=>selectWorkspaceJson('0',options(['']),{path:'é'.repeat(70000),sha256:'a'.repeat(64)}),/64 KiB/);});

test('independent JSON.parse and tree navigation agree on 2000 seeded source selections',()=>{
 let seed=0x12345678;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
 const esc=key=>key.replaceAll('~','~0').replaceAll('/','~1');
 let checked=0;
 for(let i=0;i<250;i++){
  const tree={label:'unique-'+i,rows:Array.from({length:5},(_,j)=>({['key/~'+j]:[i*100+j,'🧪-'+random(),!!(random()%2),null]})),nested:{'':{value:random()%10000}}};
  const source=JSON.stringify(tree,null,i%3),parsed=JSON.parse(source);
  const requests=['/label','/nested//value',...Array.from({length:5},(_,j)=>'/rows/'+j+'/'+esc('key/~'+j)+'/'+(i%4)),'/absent'];
  const result=read(source,requests);
  for(let j=0;j<requests.length;j++){
   let value=parsed,found=true;for(const token of requests[j].slice(1).split('/').map(x=>x.replaceAll('~1','/').replaceAll('~0','~'))){if(value===null||typeof value!=='object'||!Object.hasOwn(value,token)){found=false;break;}value=value[token];}
   assert.equal(result.results[j].found,found);if(found){assert.deepEqual(JSON.parse(result.results[j].raw),value);assert.equal(source.slice(result.results[j].start,result.results[j].end),result.results[j].raw);}checked++;
  }
  assert.throws(()=>read(source+' trailing'));
 }
 assert.equal(checked,2000);
});
