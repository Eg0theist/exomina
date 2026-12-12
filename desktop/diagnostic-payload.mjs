// A display/search view of retained fields, never a replacement for stored payloads.
export const diagnosticFieldLimit=24000;
export function diagnosticText(value){
 if(value===undefined||value===null)return '';
 try{return typeof value==='string'?value:JSON.stringify(value,null,2)||'';}
 catch{return '[This field could not be displayed.]';}
}
export function diagnosticPayload(step){
 const fields={},lengths={},truncated={};
 for(const name of ['input','output','detail']){
  const text=diagnosticText(step[name]);
  // Missing and null fields have no display text. Empty strings remain explicit.
  if(step[name]!==undefined&&step[name]!==null)fields[name]=text.slice(0,diagnosticFieldLimit);
  lengths[name]=text.length;truncated[name]=text.length>diagnosticFieldLimit;
 }
 return {...fields,diagnosticLengths:lengths,diagnosticTruncated:truncated};
}
