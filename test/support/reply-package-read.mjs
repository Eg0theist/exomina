// Independent reader for the small stored ZIP/XML reply packages used in these tests.
import assert from 'node:assert/strict';
import {Parser} from 'htmlparser2';
export function storedEntry(input, wanted) {
  const bytes=Buffer.from(input);let offset=0;
  while(offset+30<=bytes.length&&bytes.readUInt32LE(offset)===0x04034b50){
    assert.equal(bytes.readUInt16LE(offset+8),0,'Fixture expects stored ZIP entries');
    const size=bytes.readUInt32LE(offset+18),nameSize=bytes.readUInt16LE(offset+26),extra=bytes.readUInt16LE(offset+28),start=offset+30+nameSize+extra;
    assert.ok(start+size<=bytes.length);
    if(bytes.subarray(offset+30,offset+30+nameSize).toString('utf8')===wanted)return bytes.subarray(start,start+size).toString('utf8');
    offset=start+size;
  }
  throw Error('Missing package entry '+wanted);
}
export function wordParagraphs(bytes) {
  const output=[];let paragraph=null,inText=false;
  const parser=new Parser({onopentag(name,attrs){
    if(name==='w:p')paragraph={style:'Normal',text:''};
    if(name==='w:pStyle'&&paragraph)paragraph.style=attrs['w:val'];
    if(name==='w:t')inText=true;
    if(name==='w:tab'&&paragraph)paragraph.text+='\t';
    if(name==='w:br'&&paragraph)paragraph.text+='\n';
  },ontext(text){if(inText&&paragraph)paragraph.text+=text;},onclosetag(name){if(name==='w:t')inText=false;if(name==='w:p'&&paragraph){output.push(paragraph);paragraph=null;}}},{xmlMode:true,decodeEntities:true});
  parser.end(storedEntry(bytes,'word/document.xml'));return output;
}
