import {FEATURE_API} from './feature-api-declaration.mjs';
export const PREFLIGHT_LIMITS=Object.freeze({sourceBytes:512*1024,diagnostics:50,milliseconds:50});
/** A bounded lexical check, not a JavaScript parser or a safety verdict. */
export function preflightSource(source,permissions={},options={}){
 const limits={...PREFLIGHT_LIMITS,...options},diagnostics=[],started=performance.now();
 let complete=true;
 const report=(code,index,message,severity='error')=>{
  if(diagnostics.length>=limits.diagnostics){complete=false;return;}
  const before=source.slice(0,index),line=before.split('\n').length,column=index-before.lastIndexOf('\n');
  diagnostics.push({code,severity,line,column,message});
 };
 const uncertain=(i,why)=>{complete=false;report('cannot_analyse',i,'Cannot analyse: '+why,'warning');};
 if(Buffer.byteLength(source)>limits.sourceBytes){uncertain(0,'source size limit exceeded');return {ok:true,complete,diagnostics};}
 const tokens=[];
 const add=(value,index)=>tokens.push({value,index});
 for(let i=0;i<source.length;){
  if(performance.now()-started>limits.milliseconds||diagnostics.length>=limits.diagnostics){uncertain(i,'analysis budget exceeded');break;}
  const c=source[i],n=source[i+1],start=i;
  if(/\s/.test(c)){i++;continue;}
  if(c==='/'&&n==='/'){i=source.indexOf('\n',i+2);if(i<0)break;continue;}
  if(c==='/'&&n==='*'){const end=source.indexOf('*/',i+2);if(end<0){uncertain(i,'unterminated comment');break;}i=end+2;continue;}
  if(c==='"'||c==="'"){
   i++;while(i<source.length&&source[i]!==c){if(source[i]==='\\')i++;i++;}
   if(i>=source.length){uncertain(start,'unterminated string');break;}i++;add('#literal',start);continue;
  }
  if(c==='\x60'){
   // Interpolation can contain arbitrarily nested JavaScript. Do not guess.
   i++;let interpolation=false;
   while(i<source.length&&source[i]!=='\x60'){if(source[i]==='\\')i++;else if(source[i]==='$'&&source[i+1]==='{')interpolation=true;i++;}
   if(interpolation){uncertain(start,'template interpolation requires runtime/parser review');break;}
   if(i>=source.length){uncertain(start,'unterminated template');break;}i++;add('#literal',start);continue;
  }
  if(c==='/'){
   // Slash after an expression can be division or a regex after a statement.
   // Refuse to infer this grammar; this avoids calls embedded in regex text.
   const prev=tokens.at(-1)?.value;
   if(prev&&!['=','(',',','[',':','!','?',';','return','=>'].includes(prev)){uncertain(start,'ambiguous slash');break;}
   i++;let cls=false,closed=false;
   while(i<source.length){const ch=source[i++];if(ch==='\\'){i++;continue;}if(ch==='[')cls=true;if(ch===']')cls=false;if(ch==='/'&&!cls){closed=true;break;}if(ch==='\n')break;}
   if(!closed){uncertain(start,'ambiguous or unterminated regex');break;}
   while(/[a-z]/i.test(source[i]||'')&&i<source.length)i++;add('#literal',start);continue;
  }
  if(/[a-zA-Z_$]/.test(c)){i++;while(i<source.length&&/[\w$]/.test(source[i]))i++;add(source.slice(start,i),start);continue;}
  if(source.slice(i,i+3)==='...'){add('...',i);i+=3;continue;}
  if(source.slice(i,i+2)==='=>'){add('=>',i);i+=2;continue;}
  if(c==='\\'){uncertain(i,'escaped identifier');break;}
  add(c,i++);
 }
 for(let i=0;i<tokens.length;i++){
  if(performance.now()-started>limits.milliseconds){uncertain(tokens[i].index,'analysis budget exceeded');break;}
  if(tokens[i].value!=='exomina')continue;
  const start=tokens[i].index;
  if(tokens[i-1]?.value==='.'){uncertain(start,'qualified or shadowed host object');continue;}
  let j=i+1,parts=[];
  while(tokens[j]?.value==='.'&&/^[a-zA-Z_$][\w$]*$/.test(tokens[j+1]?.value||'')){parts.push(tokens[j+1].value);j+=2;}
  if(!parts.length||tokens[j]?.value!=='('){uncertain(start,'dynamic or aliased host access');continue;}
  const path=parts.join('.'),decl=FEATURE_API[path];
  if(!decl){report('unknown_api',start,'Unknown host API: exomina.'+path);continue;}
  if(decl.permission&&!(decl.permission==='network'?permissions.network?.length:decl.permission.split('|').some(p=>permissions[p]===true)))report('permission',start,'API requires declared permission: '+decl.permission);
  let stack=[')'],count=0,has=false,spread=false,k=j+1,balanced=true;
  for(;k<tokens.length&&stack.length;k++){
   if((k&255)===0&&performance.now()-started>limits.milliseconds){uncertain(start,'analysis budget exceeded');balanced=false;break;}
   const v=tokens[k].value;
   if(['(','[','{'].includes(v)){stack.push({'(':')','[':']','{':'}'}[v]);has=true;}
   else if([')',']','}'].includes(v)){if(stack.pop()!==v){balanced=false;break;}}
   else if(v===','&&stack.length===1){count++;has=false;}
   else {if(stack.length===1&&v==='...')spread=true;has=true;}
  }
  if(stack.length||!balanced){uncertain(start,'unbalanced call');continue;}
  if(spread){uncertain(start,'spread arguments');continue;}
  const arity=count+(has?1:0);
  if(decl.arity!==null&&arity!==decl.arity)report('arity',start,'exomina.'+path+' expects '+decl.arity+' arguments; found '+arity);
 }
 return {ok:!diagnostics.some(d=>d.severity==='error'),complete,diagnostics};
}
export function preflightPackage({manifest,files}){
 const diagnostics=[];let complete=true;const started=performance.now();let bytes=0;
 if(!manifest.app)return {ok:true,complete:true,diagnostics};
 for(const file of files){
  if(!/\.(?:m?js|html?)$/i.test(file.name))continue;
  bytes+=file.data.length;
  if(bytes>PREFLIGHT_LIMITS.sourceBytes||performance.now()-started>PREFLIGHT_LIMITS.milliseconds){diagnostics.push({code:'cannot_analyse',severity:'warning',file:file.name,line:1,column:1,message:'Cannot analyse: package analysis budget exceeded'});complete=false;break;}
  const source=file.data.toString('utf8');
  if(/\.html?$/i.test(file.name)&&/\bon\w+\s*=|javascript:/i.test(source)){complete=false;diagnostics.push({code:'cannot_analyse',severity:'warning',file:file.name,line:1,column:1,message:'Cannot analyse: HTML event or URL code requires review'});}
  const chunks=/\.html?$/i.test(file.name)?[...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m=>({text:m[1],prefix:source.slice(0,m.index+m[0].indexOf('>')+1)})):[{text:source,prefix:''}];
  for(const {text,prefix} of chunks){
   const result=preflightSource(text,manifest.permissions,{milliseconds:Math.max(0,PREFLIGHT_LIMITS.milliseconds-(performance.now()-started))});complete&&=result.complete;
   for(const d of result.diagnostics)diagnostics.push({...d,file:file.name,line:d.line+prefix.split('\n').length-1,column:d.column+(d.line===1?prefix.length-prefix.lastIndexOf('\n')-1:0)});
   if(diagnostics.length>=PREFLIGHT_LIMITS.diagnostics)return {ok:!diagnostics.some(d=>d.severity==='error'),complete:false,diagnostics:diagnostics.slice(0,PREFLIGHT_LIMITS.diagnostics)};
  }
 }
 return {ok:!diagnostics.some(d=>d.severity==='error'),complete,diagnostics};
}
// The caller owns the draft token. No model call, retry loop, or activation.
export function createDraftRepairCounter(){
 const used=new WeakSet();
 return {claim(draft){if(!draft||typeof draft!=='object')throw TypeError('Use a draft object.');if(used.has(draft))return false;used.add(draft);return true;}};
}
