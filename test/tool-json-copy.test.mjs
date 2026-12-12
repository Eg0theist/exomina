import test from 'node:test';
import assert from 'node:assert/strict';
import {sameJsonCopy} from '../desktop/tool-json-copy.mjs';

const literals=[{},[],{a:1,b:[true,false,null,-3.5,1e30]}, {text:'sp ace\t\r\n quote\" slash\\ 🧭 literal\\u0061',nested:{empty:[],n:123}}, {['__proto__']:'literal',constructor:1}];
for(const [index,value]of literals.entries())test('exact tokens with JSON whitespace '+index,()=>{
 const compact=JSON.stringify(value);
 for(const indent of [0,1,2,4,'\t','          ']){
  const formatted=JSON.stringify(value,null,indent);
  for(const newline of ['\n','\r\n','\r'])assert.equal(sameJsonCopy(' \t\r\n'+formatted.replaceAll('\n',newline)+' \t\r\n',compact),true);
 }
});

const distinct=[
 ['{"n":1.0}',{n:1}],['{"n":1e0}',{n:1}],['{"n":-0}',{n:0}],['{"n":9007199254740993}',{n:9007199254740992}],
 ['{"s":"\\u0061"}',{s:'a'}],['{"s":"a\\/b"}',{s:'a/b'}],['{"s":"é"}',{s:'é'}],['{"b":2,"a":1}',{a:1,b:2}],
 ['{"a":0,"a":1}',{a:1}],['{"a":[2,1]}',{a:[1,2]}],['{"n":1 2}',{n:12}],['{"b":tru e}',{b:true}],
 ['{"n":1}\nprose',{n:1}],['prose\n{"n":1}',{n:1}],['{\u00a0"n":1}',{n:1}],['{\v"n":1}',{n:1}],
 ['{\f"n":1}',{n:1}],['\ufeff{"n":1}',{n:1}],['{"s":"a b"}',{s:'ab'}],['{"s":"a\nb"}',{s:'a\nb'}],
 ['{"s":"unterminated}',{s:'unterminated'}],['{"n":01}',{n:1}],['{"b":true0}',{b:true}],['{"n":1,}',{n:1}],
 ['{"n":1}{"n":1}',{n:1}],['{"s":"\\q"}',{s:'q'}],['{"n":1/*note*/}',{n:1}],['{"b":tr ue}',{b:true}],
];
for(const [index,[source,value]]of distinct.entries())test('distinct or malformed spelling retains another representation '+index,()=>assert.equal(sameJsonCopy(source,JSON.stringify(value)),false));

test('fixed generated structured values and inserted token whitespace remain exact',()=>{
 for(let i=0;i<256;i++){
  const value={id:i,word:'w'+i+' \\" \t\n',values:[i/8,i%2===0,null,{['k'+i]:i}]},compact=JSON.stringify(value),pretty=JSON.stringify(value,null,i%2?'\t':2);
  assert.equal(sameJsonCopy(pretty,compact),true);
  assert.equal(sameJsonCopy(pretty+'x',compact),false);
  assert.equal(sameJsonCopy(pretty.replace('"id"','"other"'),compact),false);
 }
});

test('deep already-serialized JSON is compared without recursive parsing',()=>{
 const compact='['.repeat(20000)+'null'+']'.repeat(20000),pretty=compact.replaceAll('[','[\t').replaceAll(']','\r\n]');
 assert.equal(sameJsonCopy(pretty,compact),true);
 assert.equal(sameJsonCopy(pretty+' ',compact),true);
 assert.equal(sameJsonCopy(pretty.slice(0,-1),compact),false);
 for(const value of [null,undefined,13,{},[]])assert.equal(sameJsonCopy(value,'{}'),false);
});
