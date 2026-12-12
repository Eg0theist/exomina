import test from 'node:test';
import assert from 'node:assert/strict';
import {extractNextPrompt,stripNextPrompt} from '../desktop/next-prompt.mjs';
const tag='<next-prompt>Show the report</next-prompt>';
const literalCases={
 inline:'Use <next-prompt> as a literal tag. Keep this explanation.',
 inlineClosed:'Write `'+tag+'` and keep the rest.',
 fenced:'Example:\n```xml\n'+tag+'\n```\nKeep this explanation.',
 fencedTerminal:'Example:\n```xml\n'+tag,
 tilde:'~~~xml\n'+tag,
 indentedFence:'  ```xml\n'+tag,
 mismatchedFence:'````xml\n```\n'+tag,
 differentFence:'```xml\n~~~\n'+tag,
 closingFenceWithText:'```xml\n``` more\n'+tag,
 quote:'Quoted:\n> '+tag,
 indentation:'Code:\n    '+tag,
 tab:'Code:\n\t'+tag,
 bullet:'- '+tag,
 followingProse:'Before.\n'+tag+'\nKeep this explanation.',
 followingSameLine:'Before.\n'+tag+' Keep this explanation.',
 multiline:'Before.\n<next-prompt>Show\nthe report</next-prompt>',
 nested:'Before.\n<next-prompt>Show '+tag+'</next-prompt>',
 angle:'Before.\n<next-prompt>Compare a > b</next-prompt>',
 empty:'Before.\n<next-prompt></next-prompt>',
 whitespace:'Before.\n<next-prompt>   </next-prompt>',
 overlength:'Before.\n<next-prompt>'+ 'x'.repeat(241)+'</next-prompt>',
 malformed:'Before.\n<next-prompt>Show the report</next-prompt extra>',
 crOnly:'Before.\r'+tag,
};
for(const [name,text] of Object.entries(literalCases))test('preserves literal or invalid '+name,()=>{
 assert.deepEqual(extractNextPrompt(text),{text,suggestion:''});
 assert.equal(stripNextPrompt(text),text);
});
for(const ending of ['','\n','\r\n',' \t\n\n'])test('accepts complete terminal metadata with suffix '+JSON.stringify(ending),()=>{
 const text='Answer.\r\n'+tag+ending;
 assert.deepEqual(extractNextPrompt(text),{text:'Answer.',suggestion:'Show the report'});
 assert.equal(stripNextPrompt(text),'Answer.');
});
test('valid metadata after closed and longer fences preserves the entire example',()=>{
 for(const fence of ['```','~~~','````']){
  const content='Example:\n'+fence+'xml\n'+tag+'\n'+fence+'\nAfter.';
  assert.deepEqual(extractNextPrompt(content+'\n'+tag),{text:content,suggestion:'Show the report'});
 }
});
test('multiple standalone records only extract the final record',()=>{
 const text='Answer.\n'+tag+'\n'+tag;
 assert.deepEqual(extractNextPrompt(text),{text:'Answer.\n'+tag,suggestion:'Show the report'});
});
test('accepted body normalization and UTF-16 size boundary are preserved',()=>{
 assert.equal(extractNextPrompt('Answer.\n<next-prompt>  "Show\t the report"  </next-prompt>').suggestion,'Show the report');
 for(const body of ['x'.repeat(240),'🛰'.repeat(120)])assert.equal(extractNextPrompt('Answer.\n<next-prompt>'+body+'</next-prompt>').suggestion,body);
 const text='Answer.\n<next-prompt>'+'🛰'.repeat(121)+'</next-prompt>';
 assert.deepEqual(extractNextPrompt(text),{text,suggestion:''});
});
test('every incomplete prefix hides only while streaming and survives finalization',()=>{
 for(let i=1;i<tag.length;i++){
  const text='Answer.\n'+tag.slice(0,i);
  assert.equal(stripNextPrompt(text),'Answer.',String(i));
  assert.deepEqual(extractNextPrompt(text),{text,suggestion:''},String(i));
 }
});
test('a previously hidden candidate reappears when the stream diverges',()=>{
 for(const suffix of [' <not-a-close>','</wrong>','\nFurther explanation.']){
  const text='Answer.\n<next-prompt>Show the report'+suffix;
  assert.equal(stripNextPrompt(text),text);
 }
 const text='Answer.\n'+tag+'\nMore prose';
 assert.equal(stripNextPrompt(text),text);
});
test('literal fence prefixes remain visible at every chunk boundary',()=>{
 for(const fence of ['```xml\n','~~~text\n'])for(let i=1;i<=tag.length;i++){
  const text=fence+tag.slice(0,i);
  assert.equal(stripNextPrompt(text),text);
 }
});
test('ordinary trailing whitespace and angle brackets are untouched',()=>{
 for(const text of ['',null,'Plain text.  \n','Use a < b','Tag <n']){
  assert.equal(stripNextPrompt(text),String(text??''));
  assert.deepEqual(extractNextPrompt(text),{text:String(text??''),suggestion:''});
 }
});
