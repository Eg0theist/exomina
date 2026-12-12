// Synthetic source declarations frozen before the reader implementation.
// This writer is test-only; CRC uses an independent bitwise oracle.
import {deflateRawSync} from 'node:zlib';

export function oracleCrc(bytes){let value=0xffffffff;for(const byte of bytes){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);}return (value^0xffffffff)>>>0;}
export const utf16=(text,be=false)=>{const body=Buffer.from(text,'utf16le');if(be)body.swap16();return Buffer.concat([Buffer.from(be?[0xfe,0xff]:[0xff,0xfe]),body]);};
export function makeZip(entries,{comment=Buffer.alloc(0),centralOrder=entries.map((_,index)=>index)}={}){
 const locals=[],records=[],locations=[];let position=0;
 for(const source of entries){
  const name=source.rawName??Buffer.from(source.name,'utf8'),data=Buffer.isBuffer(source.data)?source.data:Buffer.from(source.data??'','utf8');
  const method=source.method??0,flags=source.flags??(0x800|(source.descriptor?8:0)),compressed=source.compressed??(method===8?deflateRawSync(data):data),crc=oracleCrc(data),extra=source.extra??Buffer.alloc(0);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(flags,6);local.writeUInt16LE(method,8);local.writeUInt16LE(0x21,12);
  if(!source.descriptor){local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(data.length,22);}local.writeUInt16LE(name.length,26);local.writeUInt16LE(extra.length,28);
  let descriptor=Buffer.alloc(0);
  if(source.descriptor){const signed=source.descriptor!=='unsigned';descriptor=Buffer.alloc(signed?16:12);let at=0;if(signed){descriptor.writeUInt32LE(0x08074b50);at=4;}descriptor.writeUInt32LE(crc,at);descriptor.writeUInt32LE(compressed.length,at+4);descriptor.writeUInt32LE(data.length,at+8);}
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(source.mode===undefined?20:0x314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(flags,8);central.writeUInt16LE(method,10);central.writeUInt16LE(0x21,14);central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);central.writeUInt16LE(extra.length,30);central.writeUInt32LE(source.mode===undefined?(source.name?.endsWith('/')?16:0):(source.mode*65536)>>>0,38);central.writeUInt32LE(position,42);
  locations.push({local:position,data:position+30+name.length+extra.length,descriptor:position+30+name.length+extra.length+compressed.length});
  records.push(Buffer.concat([central,name,extra]));locals.push(Buffer.concat([local,name,extra,compressed,descriptor]));position+=locals.at(-1).length;
 }
 const directoryOffset=position;let centralPosition=position;
 const ordered=centralOrder.map(index=>{locations[index].central=centralPosition;centralPosition+=records[index].length;return records[index];});
 const directory=Buffer.concat(ordered),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(directoryOffset,16);end.writeUInt16LE(comment.length,20);
 return {bytes:Buffer.concat([...locals,directory,end,comment]),locations,directoryOffset,endOffset:directoryOffset+directory.length};
}
const longText=Array.from({length:700},(_,i)=>`Record ${i}: code ${((i*7919)%1000003).toString(16)}; exact source line.\n`).join('');
export const zipInspectionCases=[
 {path:'stored.zip',entries:[{name:'README.md',data:'# Sample project\nStatus: ready for review.\n'},{name:'data.csv',data:'id,label\n07,"A, B"\n'},{name:'empty.txt',data:''},{name:'assets/',data:''}],questions:[{kind:'catalog'},{kind:'text',entry:1,text:'# Sample project\nStatus: ready for review.\n'},{kind:'text',entry:2,text:'id,label\n07,"A, B"\n'},{kind:'text',entry:3,text:''}]},
 {path:'deflated.zip',entries:[{name:'setup.txt',method:8,data:'Use the blue switch, then confirm.\n'},{name:'long.txt',method:8,data:longText},{name:'literal.xml',method:8,data:'<node value="&amp;">literal</node>\n'}],questions:[{kind:'catalog'},{kind:'text',entry:1,text:'Use the blue switch, then confirm.\n'},{kind:'paged',entry:2,text:longText},{kind:'text',entry:3,text:'<node value="&amp;">literal</node>\n'}]},
 {path:'duplicates.zip',entries:[{name:'note.txt',data:'FIRST revision\n'},{name:'note.txt',method:8,data:'SECOND revision\n'},{name:'odd!/literal.txt',data:'The separator is part of the member name.\n'},{name:'Note.txt',data:'CASE distinct\n'}],questions:[{kind:'catalog'},{kind:'text',entry:1,text:'FIRST revision\n'},{kind:'text',entry:2,text:'SECOND revision\n'},{kind:'text',entry:3,text:'The separator is part of the member name.\n'}]},
 {path:'unicode.zip',entries:[{name:'Grüße/世界.txt',method:8,data:'Héllo 世界 🧪\r\n'},{name:'little.txt',data:utf16('LE: Grüße 🧪\n')},{name:'big.txt',method:8,data:utf16('BE: 世界 🧪\n')}],questions:[{kind:'catalog'},{kind:'text',entry:1,text:'Héllo 世界 🧪\r\n'},{kind:'text',entry:2,text:'LE: Grüße 🧪\n'},{kind:'text',entry:3,text:'BE: 世界 🧪\n'}]},
 {path:'descriptor.zip',entries:[{name:'stored.txt',descriptor:'unsigned',data:'Stored descriptor text.\n'},{name:'stream.txt',method:8,descriptor:'signed',data:'Deflated descriptor text.\n'},{name:'zero.txt',method:8,descriptor:'signed',data:''}],comment:Buffer.from('Synthetic comment: PK\x05\x06 is not the end record.'),questions:[{kind:'catalog'},{kind:'text',entry:1,text:'Stored descriptor text.\n'},{kind:'text',entry:2,text:'Deflated descriptor text.\n'},{kind:'text',entry:3,text:''}]},
 {path:'mixed.zip',entries:[{name:'folder/',data:'',reason:'directory'},{name:'linked.txt',data:'target.txt',mode:0xa1ff,reason:'special-file'},{name:'locked.txt',data:'not actual ciphertext',flags:0x801,reason:'encrypted'},{name:'future.bin',data:'unsupported codec',method:93,reason:'compression'},{name:'../escape.txt',data:'No extraction.',reason:'unsafe-name'},{name:'pixels.bin',data:Buffer.from([0,1,2,3])},{name:'legacy.txt',rawName:Buffer.from([0x82,0x2e,0x74,0x78,0x74]),flags:0,reason:'filename-encoding'},{name:'safe.txt',method:8,data:'Ordinary project text remains readable.\n'}],questions:[{kind:'catalog'},{kind:'text',entry:8,text:'Ordinary project text remains readable.\n'},{kind:'error',entry:6,pattern:'binary'},{kind:'error',entry:7,pattern:'filename-encoding'}]}
];
