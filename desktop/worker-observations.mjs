import {createHash} from 'node:crypto';
export const attributionFields=['delegateId','runId','provider','model','taskId','stepKind'];
export function attribution(value){
 if(value===undefined||value===null)return null;
 if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!attributionFields.includes(k)))throw Error('Invalid worker attribution.');
 const result={};
 for(const key of attributionFields)if(value[key]!==undefined){
  if(typeof value[key]!=='string'||!value[key]||value[key].length>300)throw Error('Invalid worker attribution field.');
  result[key]=value[key];
 }
 return Object.freeze(result);
}
export const contentHash=text=>createHash('sha256').update(text).digest('hex');
export function observation(chatId,id,text,metadata){
 const identity=attribution(metadata?.attribution);
 return {attribution:identity||'unattributed',reference:{chatId,id,sha256:contentHash(text)}};
}
