import {createHash} from 'node:crypto';

// A shareable feature is one UTF-8 JSON file holding only the package's own
// text files. Saved data, settings, grants and machine paths are never part of
// the format, so an export cannot carry them. The checksum detects damage or
// editing; it does not prove who made the file.
export const PORTABLE_FORMAT='exomina-feature';
export const PORTABLE_EXTENSION='exomina-feature';
export const PORTABLE_LIMIT=1024*1024;

const digestOf=files=>createHash('sha256').update(JSON.stringify(files.map(({name,sha256})=>({name,sha256})))).digest('hex');
const sha=text=>createHash('sha256').update(Buffer.from(text,'utf8')).digest('hex');

export function encodePortable({files}){
  if(!Array.isArray(files)||!files.length)throw Error('There is nothing to export.');
  const listed=files.map(file=>{
    const data=Buffer.isBuffer(file.data)?file.data:Buffer.from(String(file.text??''),'utf8');
    const text=data.toString('utf8');
    if(!data.equals(Buffer.from(text,'utf8')))throw Error(`${file.name} is not text, so this feature cannot be shared as a single file.`);
    return {name:file.name,text,sha256:sha(text)};
  }).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const output=JSON.stringify({format:PORTABLE_FORMAT,formatVersion:1,sha256:digestOf(listed),files:listed.map(({name,text})=>({name,text}))},null,1);
  if(Buffer.byteLength(output,'utf8')>PORTABLE_LIMIT)throw Error('This feature is larger than the 1 MiB sharing limit.');
  return output;
}

/** Returns [{name,text}] for preparedFiles(). Throws on anything unexpected. */
export function decodePortable(text){
  if(typeof text!=='string'||!text.trim())throw Error('This file is empty.');
  if(Buffer.byteLength(text,'utf8')>PORTABLE_LIMIT)throw Error('Shared feature files are limited to 1 MiB.');
  let value;try{value=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw Error('This is not an Exomina feature file.');}
  if(!value||typeof value!=='object'||Array.isArray(value)||value.format!==PORTABLE_FORMAT)throw Error('This is not an Exomina feature file.');
  if(value.formatVersion!==1)throw Error('This feature file needs a newer Exomina.');
  if(Object.keys(value).some(key=>!['format','formatVersion','sha256','files'].includes(key)))throw Error('This feature file contains unexpected fields, so it was not opened.');
  if(!Array.isArray(value.files)||!value.files.length||value.files.length>100||value.files.some(file=>!file||typeof file!=='object'||Object.keys(file).some(key=>!['name','text'].includes(key))||typeof file.name!=='string'||typeof file.text!=='string'))throw Error('This feature file’s contents are malformed.');
  const files=value.files.map(({name,text})=>({name,text}));
  const listed=[...files].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(file=>({name:file.name,sha256:sha(file.text)}));
  if(typeof value.sha256!=='string'||value.sha256!==digestOf(listed))throw Error('This feature file was changed or damaged after it was exported.');
  return files;
}
