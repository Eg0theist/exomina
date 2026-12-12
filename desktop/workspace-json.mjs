/** Source-addressed JSON selection. No value tree, number conversion or writes.
 * Full grammar, decoded-key uniqueness and Unicode checks precede publication.
 * Ranges refer to the caller's ordinary decoded source, including a UTF-8 BOM.
 */
import {WORKSPACE_SELECTION_BYTES, workspaceTextResultFits} from './workspace-text-result.mjs';

export const JSON_SELECTION_LIMITS = Object.freeze({
 characters: 8 * 1024 * 1024, pointers: 16, pointerUnits: 512, depth: 128, values: 100000,
 keyUnits: 4096, totalKeyUnits: 1048576, rawUnits: 8192, resultBytes: WORKSPACE_SELECTION_BYTES,
});
const fail=(message,code='WORKSPACE_JSON_INVALID')=>Object.assign(Error(message),{code});
const object=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));

/** Copy nested request options before any approval or IO wait. */
export function workspaceJsonInput(args){
 if(args.json===undefined)return null;
 if(['find','table','zip','offset','limit'].some(key=>args[key]!==undefined))throw fail('JSON selection cannot be combined with find, table, ZIP or top-level offset/limit.');
 const input=args.json;
 if(!object(input,['pointers'])||!Array.isArray(input.pointers)||!input.pointers.length||input.pointers.length>JSON_SELECTION_LIMITS.pointers)throw fail('Select 1 to 16 distinct plain JSON Pointers.');
 const pointers=[...input.pointers];
 if(pointers.some(pointer=>typeof pointer!=='string'||pointer.length>JSON_SELECTION_LIMITS.pointerUnits||!pointer.isWellFormed()||pointer!==''&&!pointer.startsWith('/')||/~(?:[^01]|$)/.test(pointer))||new Set(pointers).size!==pointers.length)throw fail('Use distinct well-formed JSON Pointer strings of at most 512 UTF-16 units; only ~0 and ~1 escapes are supported.');
 return Object.freeze({pointers:Object.freeze(pointers)});
}
const node=()=>({children:new Map(),indices:[]});
const high=unit=>unit>=0xd800&&unit<=0xdbff,low=unit=>unit>=0xdc00&&unit<=0xdfff;
const digit=unit=>unit>=48&&unit<=57;
const simpleEscapes = [34, 47, 92, 98, 102, 110, 114, 116];

function hexDigit(unit) {
 if (unit >= 48 && unit <= 57) {
  return unit - 48;
 }
 if (unit >= 65 && unit <= 70) {
  return unit - 55;
 }
 return unit >= 97 && unit <= 102 ? unit - 87 : -1;
}

/** Caller supplies a strict decoded stable snapshot and validated options.
 * allowUtf8Bom defaults to a UTF-8 snapshot; marked UTF-16 callers set false.
 * Root depth is zero. Values include containers/root but exclude object keys.
 * Duplicate decoded keys anywhere refuse the complete request. Global source
 * size/Unicode checks precede depth-first parsing; errors never quote source.
 */
export function selectWorkspaceJson(data, options, {path, sha256, allowUtf8Bom = true, inlineBytes}) {
 const L=JSON_SELECTION_LIMITS;
 if(typeof data!=='string'||data.length>L.characters)throw fail('JSON selection is limited to 8 Mi UTF-16 source units.','WORKSPACE_JSON_LIMIT');
 if(!data.isWellFormed())throw fail('JSON source contains an unpaired Unicode surrogate.');
 const root=node(),results=options.pointers.map(pointer=>({pointer,found:false}));
 options.pointers.forEach((pointer,index)=>{let current=root;if(pointer!=='')for(const raw of pointer.slice(1).split('/')){const token=raw.replaceAll('~1','/').replaceAll('~0','~');if(!current.children.has(token))current.children.set(token,node());current=current.children.get(token);}current.indices.push(index);});
 let at=allowUtf8Bom&&data.charCodeAt(0)===0xfeff?1:0,values=0,keyUnits=0;
 const invalid=message=>{throw fail(message+' At UTF-16 offset '+at+'.');};
 const limit=message=>{throw fail(message+' At UTF-16 offset '+at+'.','WORKSPACE_JSON_LIMIT');};
 const whitespace=()=>{while(at<data.length){const unit=data.charCodeAt(at);if(unit!==32&&unit!==9&&unit!==10&&unit!==13)break;at++;}};
 const plain = /[^"\\\x00-\x1f]*/y;
 function string(key = false) {
  const start = at++;
  let length = 0, pending = false;
  while (at < data.length) {
   let unit = data.charCodeAt(at++);
   if (unit === 34) {
    if (pending) {
     invalid('Unpaired Unicode surrogate in JSON string.');
    }
    return key ? JSON.parse(data.slice(start, at)) : undefined;
   }
   if (unit < 32) {
    invalid('Unescaped control character in JSON string.');
   }
   if (unit === 92) {
    unit = data.charCodeAt(at++);
    if (unit === 117) {
     unit = 0;
     for (let i = 0; i < 4; i++) {
      const digit = hexDigit(data.charCodeAt(at++));
      if (digit < 0) {
       invalid('Invalid JSON Unicode escape.');
      }
      unit = unit * 16 + digit;
     }
    } else if (!simpleEscapes.includes(unit)) {
     invalid('Invalid JSON string escape.');
    }
   } else if (!key && !pending) {
    // The source is well formed. Stop at the next escape, quote or control.
    plain.lastIndex = at;
    plain.test(data);
    at = plain.lastIndex;
    continue;
   }
   if (pending) {
    if (!low(unit)) {
     invalid('Unpaired Unicode surrogate in JSON string.');
    }
    pending = false;
   } else if (high(unit)) {
    pending = true;
   } else if (low(unit)) {
    invalid('Unpaired Unicode surrogate in JSON string.');
   }
   if (key && ++length > L.keyUnits) {
    limit('An object key exceeds 4096 UTF-16 units.');
   }
  }
  invalid('Unclosed JSON string.');
 }
 function number(){
  if(data[at]==='-')at++;
  if(data[at]==='0')at++;
  else{if(data.charCodeAt(at)<49||data.charCodeAt(at)>57||at>=data.length)invalid('Invalid JSON number.');while(digit(data.charCodeAt(at)))at++;}
  if(data[at]==='.'){at++;if(!digit(data.charCodeAt(at)))invalid('JSON fraction requires a digit.');while(digit(data.charCodeAt(at)))at++;}
  if(data[at]==='e'||data[at]==='E'){at++;if(data[at]==='+'||data[at]==='-')at++;if(!digit(data.charCodeAt(at)))invalid('JSON exponent requires a digit.');while(digit(data.charCodeAt(at)))at++;}
 }
 function value(depth,trie){
  if(depth>L.depth)limit('JSON nesting exceeds depth 128.');
  if(++values>L.values)limit('JSON selection exceeds 100000 values.');
  whitespace();const start=at;let type;
  const first=data[at];
  if(first==='{'){
   type='object';at++;whitespace();const keys=new Set();
   if(data[at]==='}')at++;
   else for(;;){
    if(data[at]!== '"')invalid('JSON object requires a quoted key.');
    const key=string(true);keyUnits+=key.length;if(keyUnits>L.totalKeyUnits)limit('JSON decoded keys exceed 1048576 UTF-16 units.');
    if(keys.has(key))invalid('Duplicate decoded JSON object key.');keys.add(key);
    whitespace();if(data[at++]!==':')invalid('JSON object requires a colon.');
    value(depth+1,trie?.children.get(key));whitespace();
    if(data[at]==='}'){at++;break;}
    if(data[at++]!==',')invalid('JSON object requires a comma or closing brace.');whitespace();
   }
  }else if(first==='['){
   type='array';at++;whitespace();let index=0;
   if(data[at]===']')at++;
   else for(;;){value(depth+1,trie?.children.get(String(index++)));whitespace();if(data[at]===']'){at++;break;}if(data[at++]!==',')invalid('JSON array requires a comma or closing bracket.');whitespace();}
  }else if(first==='"'){type='string';string();}
  else if(first==='-'||digit(data.charCodeAt(at))){type='number';number();}
  else if(data.startsWith('true',at)){type='boolean';at+=4;}
  else if(data.startsWith('false',at)){type='boolean';at+=5;}
  else if(data.startsWith('null',at)){type='null';at+=4;}
  else invalid('Expected a JSON value.');
  if(trie?.indices.length)for(const index of trie.indices){const entry={pointer:options.pointers[index],found:true,type,start,end:at};if(at-start<=L.rawUnits)entry.raw=data.slice(start,at);else entry.rawOmitted='value-too-large';results[index]=entry;}
 }
 value(0,root);whitespace();if(at!==data.length)invalid('Unexpected content after the JSON root.');
 const output={path,sha256,json:{pointers:options.pointers},totalCharacters:data.length,values,results};
 if (workspaceTextResultFits(output, inlineBytes)) {
  return output;
 }
 if (inlineBytes === undefined) {
  throw fail('JSON selection exceeds the 64 KiB response limit; request fewer pointers.',
   'WORKSPACE_JSON_LIMIT');
 }
 // Reserve every pointer and source range before admitting raw values in request order.
 const entries = results.map(result => {
  const {raw, ...metadata} = result;
  if (raw === undefined) {
   return result;
  }
  const omitted = {...metadata, rawOmitted: 'response-limit'};
  return Buffer.byteLength(JSON.stringify(omitted)) < Buffer.byteLength(JSON.stringify(result))
   ? omitted : result;
 });
 output.results = entries;
 if (!workspaceTextResultFits(output, inlineBytes)) {
  throw fail('JSON selection metadata exceeds the inline response limit; request fewer pointers.',
   'WORKSPACE_JSON_LIMIT');
 }
 for (const [index, result] of results.entries()) {
  const omitted = entries[index];
  if (omitted === result) {
   continue;
  }
  entries[index] = result;
  if (!workspaceTextResultFits(output, inlineBytes)) {
   entries[index] = omitted;
  }
 }
 return output;
}
