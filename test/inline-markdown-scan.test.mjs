import test from 'node:test';
import assert from 'node:assert/strict';
import {INLINE} from '../desktop/markdown-inline.mjs';
import {createInlinePattern} from '../desktop/markdown-inline-scan.mjs';
import {createReplyExport} from '../desktop/reply-export.mjs';
import {inlineMarkdownCases,inlineStressText} from './support/inline-markdown-cases.mjs';
import {measureInlineMarkdown} from '../scripts/benchmark-inline-markdown.mjs';
const matches=(pattern,text)=>{let m;const found=[];while((m=pattern.exec(text)))found.push({captures:Array.from(m),index:m.index,input:m.input,end:pattern.lastIndex});assert.equal(pattern.lastIndex,0);return found;};
for(const item of inlineMarkdownCases)test('inline dialect and UTF-16 offsets: '+item.id,()=>{
 const all=matches(createInlinePattern(),item.text);
 assert.deepEqual(all.map(m=>{const token=item.tokens.find(t=>t[0]===m.index);return [m.index,m.captures[0],token?.[2],m.captures[token?.[2]]];}),item.tokens);
 assert.deepEqual(all,matches(new RegExp(INLINE.source,INLINE.flags),item.text));
});

test('exact original matches on exhaustive short punctuation and deterministic mixed corpus',t=>{
 let comparisons=0;
 const check=text=>{comparisons++;assert.deepEqual(matches(createInlinePattern(),text),matches(new RegExp(INLINE.source,INLINE.flags),text),JSON.stringify(text));};
 const alphabet=['`','[',']','*','a','\n'];
 function enumerate(prefix,depth){check(prefix);if(depth)for(const part of alphabet)enumerate(prefix+part,depth-1);}
 enumerate('',5);
 let state=0x72935a;const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0;};
 const parts=['`','``','```','````','[',']','(',')','<','>','*','**','_','__','~','~~','a','b',' ','  ','\n','\r','😀','https://','file:///','C:/','\\','!'];
 for(let n=0;n<10000;n++){let text='';for(let j=0,count=next()%64;j<count;j++)text+=parts[next()%parts.length];check(text);}
 for(const text of ['```a``','``a```','```a``b```','[[](','[[a](x)','[**ok** [x](bad','[abc\n[x](z)','https://x','[x]('+(' '.repeat(50)),'[`x` [a] bad','😀 ``a`b`` ~~c~~'])check(text);
 for(let opening=1;opening<=16;opening++)for(let closing=1;closing<=16;closing++)for(const body of ['a','a\nb','a`b',' a ','😀','','\n','\r\n','\r'])check('p '+('`'.repeat(opening))+body+('`'.repeat(closing))+' tail');
 for(const text of ['[a]b](url)','[a\nb](url)','[a\r\nb](url)','[a\rb](url)','[outer[inner](url)','[outer\n[inner](url)','[outer\r[inner](url)','[outer[inner](missing','[outer **x** [inner](missing'])check(text);
 t.diagnostic(JSON.stringify({differentialComparisons:comparisons}));
});

test('matcher reset, backwards cursor and changed input preserve RegExp-like outcomes',()=>{
 const old=new RegExp(INLINE.source,INLINE.flags),scan=createInlinePattern();
 for(const [text,cursor] of [['[x](a) [y](b)',0],['[x](a) [y](b)',7],['[x](a) [y](b)',0],['[[[[',0],['`x`',0],['`x`',3],['`x`',0]]){
  old.lastIndex=scan.lastIndex=cursor;const a=old.exec(text),b=scan.exec(text);assert.deepEqual(b,a);assert.equal(scan.lastIndex,old.lastIndex);
 }
});

test('literal long replies keep complete TXT/Markdown content and exact source',()=>{
 for(const family of ['brackets','backticks']){
  const text=inlineStressText(family,65536);
  assert.deepEqual(matches(createInlinePattern(),text),[]);
  for(const format of ['md','txt']){const actual=new TextDecoder().decode(createReplyExport({text,format}).bytes);assert.equal(actual,format==='txt'?text+'\n':text);}
 }
});

test('64 KiB literal scans meet the isolated finite resource gate',{timeout:12000},async t=>{
 for(const family of ['brackets','backticks']){
  const result=await measureInlineMarkdown({family});t.diagnostic(JSON.stringify(result));
  assert.equal(result.count,0);assert.ok(result.p95<=50,'64 KiB scan p95 must remain <=50 ms');
 }
});
