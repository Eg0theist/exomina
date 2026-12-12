import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fixture,png,textUpload} from './upload-disposal-fixture.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const image={name:'source.png',mimeType:'image/png',dataBase64:png};
const original='SOURCE_VERSION_A',changed='SOURCE_VERSION_B';
export const attachmentSourceCases=Object.freeze([
 ['text','same-size edit','same'],['text','truncated text','short'],['text','appended text','append'],['text','emptied text','empty'],
 ['image','same-size image edit','image-edit'],['image','truncated image copy','image-short'],['image','missing image copy','image-missing'],['image','image copy replaced with text','image-text'],
 ['late','earlier text changes during image read','late-earlier'],['late','later text changes during image read','late-later'],['late','image copy changes during asset read','late-image'],['late','binary changes during image read','late-binary'],
 ['legacy','changed legacy text','legacy-edit'],['legacy','unchanged legacy text','legacy'],['legacy','165-character legacy name','legacy-long'],['legacy','stable selected workspace alias','alias'],
 ['ordinary','UTF-8 BOM and Unicode text','unicode'],['ordinary','binary without inline text','binary'],['ordinary','text above 256 KiB','large'],['ordinary','duplicate-named image selections','two-images'],
 ['cache','corrupt cached text','cache-edit'],['cache','incorrect acknowledged digest','digest-edit'],['cache','unchanged bytes with newer timestamps','touch'],['cache','missing useful captured root identity','root-identity'],
].map(([family,name,mode],i)=>Object.freeze({id:i+1,family,name,mode,refuse:['same','short','append','empty','image-edit','image-short','image-missing','image-text','late-earlier','late-later','late-image','late-binary','legacy-edit','digest-edit'].includes(mode)})));

export async function exerciseAttachmentSource(t,card){
 const f=await fixture(t),items=[];let fired=false,lateState;
 const put=async value=>{const a=await f.put(value);items.push(a);return a;};
 const mode=card.mode;
 if(mode==='root-identity')f.hook('lstat',async(real,file,...args)=>{const info=await real(file,...args);return String(file)===f.workspace?Object.assign(Object.create(info),{ino:0n,birthtimeNs:0n}):info;});
 if(mode==='alias'){const alias=path.join(f.root,'selected');await fs.symlink(f.workspace,alias,process.platform==='win32'?'junction':'dir');f.settings.workspace=alias;}
 if(mode==='late-later'){await put(image);await put(textUpload('notes.txt',original));}
 else if(mode==='late-earlier'){await put(textUpload('notes.txt',original));await put(image);}
 else if(mode==='late-binary'){await put({name:'opaque.bin',dataBase64:Buffer.from([1,2,3,4]).toString('base64')});await put(image);}
 else if(mode.startsWith('image-')||mode==='late-image'||mode==='two-images'){await put(image);if(mode==='two-images')await put(image);}
 else if(mode==='unicode')await put(textUpload('unicode.txt','\uFEFFVerified 🧪 é\r\nSecond line'));
 else if(mode==='binary')await put({name:'opaque.bin',dataBase64:Buffer.from([0,255,1,2]).toString('base64')});
 else if(mode==='large')await put(textUpload('large.txt','x'.repeat(256*1024+1)));
 else await put(textUpload('source.txt',original));
 const one=items[0],record=f.uploads.records[one.uploadId];
 if(['legacy','legacy-edit','legacy-long'].includes(mode))delete record.ownership;
 if(mode==='legacy-long'){
  const name='file-CON'+ 'a'.repeat(153)+'.txt',old=f.location(one);one.name=name;one.relativePath=path.join(path.dirname(one.relativePath),name);await fs.rename(old,f.location(one));
 }
 const originals=new Map();for(const a of items)originals.set(a.uploadId,await fs.readFile(f.location(a)));
 if(['same','legacy-edit'].includes(mode))await fs.writeFile(f.location(one),changed);
 if(mode==='short')await fs.writeFile(f.location(one),'SHORT');
 if(mode==='append')await fs.appendFile(f.location(one),' APPENDED');
 if(mode==='empty')await fs.writeFile(f.location(one),'');
 if(mode==='image-edit'){const bytes=Buffer.from(originals.get(one.uploadId));bytes[bytes.length-5]^=1;await fs.writeFile(f.location(one),bytes);}
 if(mode==='image-short')await fs.truncate(f.location(one),20);
 if(mode==='image-missing')await fs.unlink(f.location(one));
 if(mode==='image-text')await fs.writeFile(f.location(one),original);
 if(mode==='cache-edit')record.text='CORRUPTED_CACHE';
 if(mode==='digest-edit')one.sha256='0'.repeat(64);
 if(mode==='touch'){await fs.utimes(f.location(one),new Date(1000000),new Date(2000000));}
 if(mode.startsWith('late-')){
  const get=f.assets.get.bind(f.assets);f.assets.get=async(...args)=>{const result=await get(...args);if(!fired){fired=true;const target=mode==='late-later'?items[1]:one;const bytes=mode==='late-image'?Buffer.from(originals.get(target.uploadId)):Buffer.from(mode==='late-binary'?[4,3,2,1]:changed);if(mode==='late-image')bytes[bytes.length-5]^=1;await fs.writeFile(f.location(target),bytes);lateState=await fileState();}return result;};
 }
 const fileState=async()=>{const rows=[];for(const a of items){try{rows.push({id:a.uploadId,sha256:hash(await fs.readFile(f.location(a)))});}catch(e){rows.push({id:a.uploadId,error:e.code});}}return rows;};
 const beforeIndex=await f.bytes(),beforeRecords=structuredClone(f.uploads.records),before=await fileState();
 let input,error;const started=performance.now();
 try{input=await f.uploads.input(f.uploads.resolve(items.map(a=>a.uploadId)));}catch(e){error=e.message;}
 const elapsedMs=performance.now()-started,after=await fileState();
 const unchanged=beforeIndex===await f.bytes()&&JSON.stringify(beforeRecords)===JSON.stringify(f.uploads.records);
 let exact=false;
 if(input){
  const sections=input.context.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
  const expectedTexts=items.map(a=>['binary','large','two-images'].includes(mode)?null:mode==='unicode'?'Verified 🧪 é\r\nSecond line':a.kind==='image'?null:original);
  exact=sections.length===items.length&&sections.every((s,i)=>s.name===items[i].name&&s.path===f.location(items[i])&&(expectedTexts[i]===null?!Object.hasOwn(s,'text'):s.text===expectedTexts[i]))&&input.files.every((row,i)=>row.path===f.location(items[i])&&row.name===items[i].name)&&input.images.every(a=>a.dataBase64===png)&&input.images.length===items.filter(a=>a.kind==='image').length;
  for(const a of items){const bytes=await fs.readFile(f.location(a)).catch(()=>null);if(!bytes||hash(bytes)!==hash(originals.get(a.uploadId)))exact=false;}
 }
 const filesPreserved=JSON.stringify(mode.startsWith('late-')?lateState:before)===JSON.stringify(after);
 return {id:card.id,family:card.family,name:card.name,expected:card.refuse?'complete refusal':'exact source',returned:!!input,error,exact,indexAndRecordsUnchanged:unchanged,filesPreserved,lateMutationTriggered:mode.startsWith('late-')?fired:undefined,elapsedMs,passed:(card.refuse?!input&&!!error:!!input&&exact)&&unchanged&&filesPreserved};
}
