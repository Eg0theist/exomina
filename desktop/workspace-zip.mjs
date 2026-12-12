/** Read-only ZIP32 inspection. Member names are identities, never filesystem paths.
 * One caller-owned stable archive buffer is hashed/parsed; no extraction or cache.
 * This is a deliberately limited profile, not a general-purpose unzip library. */
import {inflateRaw,crc32} from 'node:zlib';
import {promisify} from 'node:util';
import {decodeLocalText} from './local-text.mjs';
import {workspaceTextFingerprint} from './workspace-text-find.mjs';
import {
 WORKSPACE_SELECTION_BYTES, fitWorkspaceTextPage, workspaceTextResultFits,
} from './workspace-text-result.mjs';

const inflate=promisify(inflateRaw);
export const ZIP_LIMITS = Object.freeze({
 archiveBytes: 32 * 1024 * 1024, memberBytes: 8 * 1024 * 1024,
 entries: 10000, directoryBytes: 4 * 1024 * 1024, nameBytes: 1024,
 resultBytes: WORKSPACE_SELECTION_BYTES, ratio: 200, ratioMinBytes: 1024 * 1024,
});
const fail=message=>Object.assign(Error(message),{code:'WORKSPACE_ZIP_INVALID'});
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const object=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
const stopped=signal=>{if(signal?.aborted)throw Object.assign(Error('ZIP reading was stopped.'),{code:'WORKSPACE_ZIP_STOPPED'});};

/** Copy all ZIP request fields before any approval/IO wait. */
export function workspaceZipInput(args){
 if(args.zip===undefined)return null;
 if(args.find!==undefined||args.table!==undefined||args.offset!==undefined||args.limit!==undefined)throw fail('ZIP inspection cannot be combined with find, table or top-level offset/limit.');
 const value=args.zip;
 if(!object(value,['entry','fromEntry','maxEntries','offset','limit']))throw fail('Choose ZIP catalog options or a numbered text entry.');
 const expectedSha256=args.expectedSha256;
 if(expectedSha256!==undefined&&(typeof expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedSha256)))throw fail('Provide a lowercase 64-character archive SHA-256 fingerprint.');
 if(value.entry!==undefined){
  if(value.fromEntry!==undefined||value.maxEntries!==undefined)throw fail('A selected ZIP entry cannot be combined with catalog pagination.');
  const {entry,offset=0,limit=12000}=value;
  if(!integer(entry,1,ZIP_LIMITS.entries)||!integer(offset,0,Number.MAX_SAFE_INTEGER)||!integer(limit,2,16000))throw fail('Choose a ZIP entry number, nonnegative UTF-16 offset and limit from 2 to 16000.');
  if(expectedSha256===undefined)throw fail('Selecting a ZIP entry requires expectedSha256 from its catalog.');
  return Object.freeze({entry,offset,limit,expectedSha256});
 }
 if(value.offset!==undefined||value.limit!==undefined)throw fail('Text offset/limit require a selected ZIP entry.');
 const {fromEntry=1,maxEntries=20}=value;
 if(!integer(fromEntry,1,ZIP_LIMITS.entries+1)||!integer(maxEntries,1,20))throw fail('Choose a positive catalog entry and 1 to 20 entries per page.');
 if(fromEntry>1&&expectedSha256===undefined)throw fail('Continuing a ZIP catalog requires expectedSha256.');
 return Object.freeze({fromEntry,maxEntries,expectedSha256});
}

function extras(bytes,start,length){
 const end=start+length,ids=new Set();
 while(start<end){
  if(start+4>end)throw fail('Truncated ZIP extra-field header.');
  const id=bytes.readUInt16LE(start),count=bytes.readUInt16LE(start+2);start+=4;
  if(start+count>end)throw fail('Truncated ZIP extra-field data.');
  if(id===1)throw fail('ZIP64 is not supported by ZIP inspection.');
  ids.add(id);start+=count;
 }
 return ids;
}
function filename(bytes,flags){
 if(!(flags&0x800))return bytes.some(byte=>byte>=128)?{name:null,nameEncoding:'unsupported'}:{name:bytes.toString('ascii'),nameEncoding:'ascii'};
 try{return {name:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),nameEncoding:'utf-8'};}
 catch{return {name:null,nameEncoding:'unsupported'};}
}
function eligibility(entry, name, kind) {
 const {flags, method, version, declaredBytes, declaredCompressedBytes, extraIds} = entry;
 if(kind==='directory')return 'directory';
 if(kind==='special')return 'special-file';
 if(flags&(1|64|8192)||extraIds.has(0x9901))return 'encrypted';
 if(flags&~0x080e||method===0&&(flags&6))return 'flags';
 if(![0,8].includes(method))return 'compression';
 if(version>20)return 'version';
 if(name===null)return 'filename-encoding';
 if(extraIds.has(0x7075))return 'filename-override';
 if(!name||name.startsWith('/')||/[\\:\x00-\x1f\x7f]/.test(name)||name.split('/').some(part=>part==='.'||part==='..'))return 'unsafe-name';
 if(declaredBytes>ZIP_LIMITS.memberBytes)return 'member-size';
 if(declaredBytes>=ZIP_LIMITS.ratioMinBytes&&(declaredCompressedBytes===0||declaredBytes>declaredCompressedBytes*ZIP_LIMITS.ratio))return 'compression-ratio';
 return null;
}
function parse(bytes,signal){
 const endings=[];
 for(let at=bytes.length-22;at>=Math.max(0,bytes.length-22-65535);at--){
  if(bytes.readUInt32LE(at)===0x06054b50&&at+22+bytes.readUInt16LE(at+20)===bytes.length)endings.push(at);
 }
 if(endings.length!==1)throw fail('Missing or ambiguous ZIP end record; trailing data is unsupported.');
 const end=endings[0],disk=bytes.readUInt16LE(end+4),directoryDisk=bytes.readUInt16LE(end+6),diskCount=bytes.readUInt16LE(end+8),count=bytes.readUInt16LE(end+10),directoryBytes=bytes.readUInt32LE(end+12),directoryOffset=bytes.readUInt32LE(end+16);
 if(count===65535||directoryBytes===0xffffffff||directoryOffset===0xffffffff)throw fail('ZIP64 is not supported by ZIP inspection.');
 if(disk||directoryDisk||diskCount!==count)throw fail('Split or multi-disk ZIP archives are unsupported.');
 if(count>ZIP_LIMITS.entries||directoryBytes>ZIP_LIMITS.directoryBytes)throw fail('ZIP inspection is limited to 10000 entries and a 4 MiB central directory.');
 if(directoryOffset+directoryBytes!==end)throw fail('ZIP central-directory bounds are inconsistent or use unsupported records.');
 let at=directoryOffset;const entries=[];
 for(let index=0;index<count;index++){
  if(index%128===0)stopped(signal);
  if(at+46>end||bytes.readUInt32LE(at)!==0x02014b50)throw fail('Truncated or invalid ZIP central-directory record.');
  const flags=bytes.readUInt16LE(at+8),method=bytes.readUInt16LE(at+10),nameLength=bytes.readUInt16LE(at+28),extraLength=bytes.readUInt16LE(at+30),commentLength=bytes.readUInt16LE(at+32),next=at+46+nameLength+extraLength+commentLength;
  if(!nameLength||nameLength>ZIP_LIMITS.nameBytes)throw fail('ZIP entry names must contain 1 to 1024 bytes.');
  if(next>end)throw fail('Truncated ZIP entry metadata.');
  if(bytes.readUInt16LE(at+34)!==0)throw fail('Split ZIP entries are unsupported.');
  const declaredCompressedBytes=bytes.readUInt32LE(at+20),declaredBytes=bytes.readUInt32LE(at+24),local=bytes.readUInt32LE(at+42);
  if([declaredCompressedBytes,declaredBytes,local].includes(0xffffffff))throw fail('ZIP64 entries are unsupported.');
  const nameEnd = at + 46 + nameLength;
  entries.push({
   entry: index + 1, rawName: bytes.subarray(at + 46, nameEnd),
   extraIds: extras(bytes, nameEnd, extraLength),
   creator: bytes[at + 5], attributes: bytes.readUInt32LE(at + 38),
   flags, method, version: bytes.readUInt16LE(at + 6), crc: bytes.readUInt32LE(at + 16),
   declaredCompressedBytes, declaredBytes, local,
  });
  at = next;
 }
 if(at!==end)throw fail('ZIP directory size/count is inconsistent or includes unsupported records.');
 // Account for all local ranges before publishing any catalog. This conservative
 // profile rejects prefixes, padding, shared local records and overlapping data.
 const ranges=[];
 for(const entry of entries){
  const local=entry.local;
  if(local+30>directoryOffset||bytes.readUInt32LE(local)!==0x04034b50)throw fail('Invalid ZIP local header.');
  const nameLength=bytes.readUInt16LE(local+26),extraLength=bytes.readUInt16LE(local+28),start=local+30+nameLength+extraLength,dataEnd=start+entry.declaredCompressedBytes;
  if(start>directoryOffset||dataEnd>directoryOffset)throw fail('ZIP member data overlaps the central directory or is truncated.');
  if(bytes.readUInt16LE(local+4)!==entry.version||bytes.readUInt16LE(local+6)!==entry.flags||bytes.readUInt16LE(local+8)!==entry.method||!bytes.subarray(local+30,local+30+nameLength).equals(entry.rawName))throw fail('ZIP local and central entry identities disagree.');
  const localExtra=extras(bytes,local+30+nameLength,extraLength);for(const id of localExtra)entry.extraIds.add(id);
  const values=[entry.crc,entry.declaredCompressedBytes,entry.declaredBytes],localValues=[bytes.readUInt32LE(local+14),bytes.readUInt32LE(local+18),bytes.readUInt32LE(local+22)];
  if(localValues.some((value,index)=>value!==values[index]&&(!(entry.flags&8)||value!==0)))throw fail('ZIP local and central sizes or CRC disagree.');
  let stop=dataEnd;
  if(entry.flags&8){
   const matches=position=>position+12<=directoryOffset&&values.every((value,index)=>bytes.readUInt32LE(position+index*4)===value);
   if(dataEnd+16<=directoryOffset&&bytes.readUInt32LE(dataEnd)===0x08074b50&&matches(dataEnd+4))stop=dataEnd+16;
   else if(matches(dataEnd))stop=dataEnd+12;
   else throw fail('ZIP data descriptor is missing or inconsistent.');
  }
  entry.start=start;entry.stop=dataEnd;ranges.push({start:local,stop});
 }
 ranges.sort((a,b)=>a.start-b.start);let covered=0;
 for(const range of ranges){if(range.start!==covered)throw fail('ZIP local ranges overlap or contain unsupported prefixes/gaps.');covered=range.stop;}
 if(covered!==directoryOffset)throw fail('ZIP data contains an unsupported prefix, gap or unlisted record.');
 return entries;
}
// Archive-wide structural validation finishes before formatting a selected entry.
function metadata(entry) {
 const {rawName, flags, creator, attributes} = entry;
 const {name, nameEncoding} = filename(rawName, flags);
 const unixType = creator === 3 || creator === 19 ? attributes >>> 28 : 0;
 let kind = 'file';
 if (unixType && unixType !== 4 && unixType !== 8) {
  kind = 'special';
 } else if (unixType === 4 || attributes & 16 || name?.endsWith('/')) {
  kind = 'directory';
 }
 const reason = eligibility(entry, name, kind);
 return {
  entry: entry.entry, name, nameEncoding, rawNameBase64: rawName.toString('base64'),
  kind, method: entry.method, declaredCompressedBytes: entry.declaredCompressedBytes,
  declaredBytes: entry.declaredBytes, declaredCrc32: entry.crc.toString(16).padStart(8, '0'),
  eligibleForTextRead: reason === null, reason,
 };
}
function catalog(entries, options, base, inlineBytes) {
 if(options.fromEntry>entries.length+1)throw fail('The requested catalog entry is beyond this archive.');
 const result={...base,mode:'catalog',metadataVerified:false,totalEntries:entries.length,fromEntry:options.fromEntry,entries:[],nextEntry:null};
 for(let index=options.fromEntry-1;index<entries.length&&result.entries.length<options.maxEntries;index++){
  result.entries.push(metadata(entries[index]));
  result.nextEntry = index + 2 <= entries.length ? index + 2 : null;
  if (!workspaceTextResultFits(result, inlineBytes)) {
   result.entries.pop();
   result.nextEntry = index + 1;
   if (!result.entries.length) {
    throw fail('ZIP catalog metadata cannot fit one bounded result.');
   }
   break;
  }
 }
 return result;
}

export async function inspectWorkspaceZip(bytes, options, {path, signal, inlineBytes} = {}) {
 stopped(signal);
 if(!Buffer.isBuffer(bytes)||bytes.length<22)throw fail('This is not a complete ZIP archive.');
 if(bytes.length>ZIP_LIMITS.archiveBytes)throw fail('ZIP inspection is limited to 32 MiB per archive.');
 const sha256=workspaceTextFingerprint(bytes,options.expectedSha256),entries=parse(bytes,signal),base={path,sha256,archiveBytes:bytes.length,format:'ZIP32',extracted:false};
 if (options.entry === undefined) {
  const result = catalog(entries, options, base, inlineBytes);
  if (!workspaceTextResultFits(result, inlineBytes)) {
   throw fail('ZIP catalog metadata cannot fit a bounded result.');
  }
  return result;
 }
 const entry = entries[options.entry - 1];
 if (!entry) {
  throw fail('The selected entry is not in this ZIP catalog.');
 }
 const description = metadata(entry);
 if (description.reason) {
  throw fail('This ZIP entry is ineligible for text reading: ' + description.reason + '.');
 }
 const body=bytes.subarray(entry.start,entry.stop);let content;
 if(entry.method===0){if(body.length!==entry.declaredBytes)throw fail('Stored ZIP entry length is inconsistent.');content=body;}
 else{
  let unpacked;
  try{unpacked=await inflate(body,{maxOutputLength:Math.max(1,entry.declaredBytes),info:true});}
  catch{throw fail('The ZIP Deflate stream is invalid or exceeds its declared output limit.');}
  stopped(signal);
  if(unpacked.engine.bytesWritten!==body.length)throw fail('The ZIP Deflate stream has trailing compressed data.');content=unpacked.buffer;
 }
 if(content.length!==entry.declaredBytes||crc32(content)!==entry.crc)throw fail('ZIP member length or CRC verification failed.');
 stopped(signal);const text=decodeLocalText(content,{utf8:'strict'});
 if(text.includes('\0'))throw fail('This ZIP member looks like a binary file.');
 const {offset, limit} = options;
 if (offset > text.length) {
  throw fail('The requested offset is beyond this ZIP member text.');
 }
 const result = fitWorkspaceTextPage(text, offset, limit, {
  ...base, mode: 'text', entry: description, contentVerified: true,
  memberSha256: workspaceTextFingerprint(content), offset,
  totalCharacters: text.length, text: '', nextOffset: null,
 }, {fail, inlineBytes});
 stopped(signal);
 return result;
}
