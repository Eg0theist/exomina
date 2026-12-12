import test from 'node:test';
import assert from 'node:assert/strict';
import {Parser} from 'htmlparser2';
import {createReplyExport} from '../desktop/reply-export.mjs';
import {inlineMarkdownCases} from './support/inline-markdown-cases.mjs';
// Independent stored ZIP/XML reader kept in this test, so the retained unit
// does not depend on helpers belonging to an excluded code-fence experiment.
function storedEntry(input,wanted){
 const bytes=Buffer.from(input);let offset=0;
 while(offset+30<=bytes.length&&bytes.readUInt32LE(offset)===0x04034b50){
  assert.equal(bytes.readUInt16LE(offset+8),0);
  const size=bytes.readUInt32LE(offset+18),nameBytes=bytes.readUInt16LE(offset+26),extra=bytes.readUInt16LE(offset+28),start=offset+30+nameBytes+extra;
  assert.ok(start+size<=bytes.length);
  if(bytes.subarray(offset+30,offset+30+nameBytes).toString('utf8')===wanted)return bytes.subarray(start,start+size).toString('utf8');
  offset=start+size;
 }
 throw Error('Missing package entry '+wanted);
}
function wordParagraphs(bytes){
 const rows=[];let current=null,inText=false;
 const parser=new Parser({onopentag(name){if(name==='w:p')current={text:''};if(name==='w:t')inText=true;},ontext(text){if(inText&&current)current.text+=text;},onclosetag(name){if(name==='w:t')inText=false;if(name==='w:p'&&current){rows.push(current);current=null;}}},{xmlMode:true,decodeEntities:true});
 parser.end(storedEntry(bytes,'word/document.xml'));return rows;
}
const plain=[
 'Plain α😀 text.','Literal [[[[[[[[ end','Literal `````` end','https://',
 'one','xx a`b end','one and two','α😀',
 'bold','wide','a x z','a b c',
 'word','word','x*no*word','two words',
 'gone','before x after','~~a~b~~','😀 β',
 'Read (https://example.com/a)','Go https://example.com/x.','x (https://example.com/a(b))','See C:/work/a.txt now',
];
for(const [index,item] of inlineMarkdownCases.entries())test('real reply exporters retain inline meaning: '+item.id,()=>{
 const expected=plain[index];
 assert.equal(new TextDecoder().decode(createReplyExport({text:item.text,format:'md'}).bytes),item.text);
 assert.equal(new TextDecoder().decode(createReplyExport({text:item.text,format:'txt'}).bytes),expected+'\n');
 assert.deepEqual(wordParagraphs(createReplyExport({text:item.text,format:'docx'}).bytes).map(p=>p.text),[expected]);
});
test('spreadsheet cell strings preserve all six inline families',()=>{
 const text='| Value |\n| --- |\n'+inlineMarkdownCases.map(item=>'| '+item.text+' |').join('\n');
 const xml=storedEntry(createReplyExport({text,format:'xlsx'}).bytes,'xl/sharedStrings.xml');
 let inText=false,current='',strings=[];const parser=new Parser({onopentag(name){if(name==='t'){inText=true;current='';}},ontext(text){if(inText)current+=text;},onclosetag(name){if(name==='t'){strings.push(current);inText=false;}}},{xmlMode:true,decodeEntities:true});parser.end(xml);
 assert.deepEqual(strings,[...new Set(['Value',...plain])]);
});
