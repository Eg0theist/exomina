import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseBlocks} from '../desktop/markdown-blocks.mjs';
import {createReplyExport,replyExportInfo} from '../desktop/reply-export.mjs';
import {saveReplyExport} from '../desktop/reply-export-files.mjs';
import {annotatedFences,fenceControls} from './support/code-fence-fixtures.mjs';
import {wordParagraphs,storedEntry} from './support/reply-package-read.mjs';
const decode=bytes=>new TextDecoder().decode(bytes);
function expectedText(fixture){return ['Fixture '+fixture.id,...(fixture.id==='adjacent'?['Intro adjacent.']:[]),fixture.body,...(fixture.after?[fixture.after]:[])].join('\n\n')+'\n';}
for(const fixture of annotatedFences){
 test('annotated fence preserves literal body, offsets and exports: '+fixture.id,()=>{
  const blocks=parseBlocks(fixture.source),codes=blocks.filter(block=>block.type==='code');
  assert.equal(codes.length,1);assert.deepEqual(codes[0],{type:'code',language:fixture.language,text:fixture.body,start:fixture.start,languageStart:fixture.languageStart});
  assert.equal(fixture.source.slice(codes[0].start,codes[0].start+fixture.body.length),fixture.body);
  assert.equal(fixture.source.slice(codes[0].languageStart,codes[0].languageStart+fixture.language.length),fixture.language);
  if(fixture.after)assert.deepEqual(blocks.at(-1),{type:'paragraph',lines:[{value:fixture.after,start:fixture.source.indexOf(fixture.after)}]});
  assert.equal(decode(createReplyExport({text:fixture.source,format:'txt'}).bytes),expectedText(fixture));
  assert.equal(decode(createReplyExport({text:fixture.source,format:'md'}).bytes),fixture.source);
  const paragraphs=wordParagraphs(createReplyExport({text:fixture.source,format:'docx'}).bytes);
  assert.deepEqual(paragraphs.filter(p=>p.style==='Code').map(p=>p.text),fixture.body.split('\n'));
  if(fixture.after)assert.deepEqual(paragraphs.at(-1),{style:'Normal',text:fixture.after});
  assert.equal(replyExportInfo(fixture.source).tables,0);
 });
}
for(const fixture of fenceControls){
 test('fence compatibility control: '+fixture.id,()=>{
  const blocks=parseBlocks(fixture.source);assert.deepEqual(blocks.map(b=>b.type),fixture.types);
  if(fixture.code!==undefined){assert.equal(blocks[0].text,fixture.code);assert.equal(blocks[0].language,fixture.language);}
  assert.equal(decode(createReplyExport({text:fixture.source,format:'txt'}).bytes),fixture.txt);
 });
}
test('all annotated fixtures survive real production TXT/DOCX/Markdown save routes',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-code-fence-saves-'));
 for(const fixture of annotatedFences)for(const format of ['txt','docx','md']){
  const target=path.join(root,fixture.id+'.'+format),seen=[];
  const result=await saveReplyExport({text:fixture.source,format},{chooseFile:async()=>({canceled:false,filePath:target}),excludePrivate:async file=>{assert.ok(file===root||path.dirname(file)===root);seen.push(file);}});
  assert.equal(result.path,target);assert.deepEqual(seen,[root,target]);const bytes=await readFile(target);
  if(format==='docx')assert.deepEqual(wordParagraphs(bytes).filter(p=>p.style==='Code').map(p=>p.text),fixture.body.split('\n'));
  else assert.equal(decode(bytes),format==='txt'?expectedText(fixture):fixture.source);
 }
});
test('annotated code does not expose body tables as spreadsheet data',()=>{
 const source='```text title=literal\n| A | B |\n| --- | --- |\n| 1 | 2 |\n```\n\n| Actual | Value |\n| --- | --- |\n| code | 42 |';
 assert.equal(replyExportInfo(source).tables,1);
 const bytes=createReplyExport({text:source,format:'xlsx'}).bytes;
 assert.match(storedEntry(bytes,'xl/sharedStrings.xml'),/>Actual</);assert.match(storedEntry(bytes,'xl/sharedStrings.xml'),/>code</);assert.doesNotMatch(storedEntry(bytes,'xl/sharedStrings.xml'),/>A</);
});
test('annotated info is passive label data and cannot alter literal markup',()=>{
 const source='```<img src=x onerror=alert(1)> title=example\n<script>**literal**</script>\n```\nAfter';
 const blocks=parseBlocks(source);assert.equal(blocks[0].language,'<img');assert.equal(blocks[0].text,'<script>**literal**</script>');assert.equal(decode(createReplyExport({text:source,format:'txt'}).bytes),'<script>**literal**</script>\n\nAfter\n');
 const xml=storedEntry(createReplyExport({text:source,format:'docx'}).bytes,'word/document.xml');assert.ok(xml.includes('&lt;script&gt;**literal**&lt;/script&gt;'));assert.ok(!xml.includes('<script>'));
});
