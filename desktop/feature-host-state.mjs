import {lstat,readFile} from 'node:fs/promises';

export const FEATURE_HOST_LIMIT=256*1024;
export const FEATURE_TASK_LIMIT=50;
export const FEATURE_HOST_UNAVAILABLE='FEATURE_HOST_UNAVAILABLE';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>Object.hasOwn(value,key);
const integer=(value,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
const unavailable=()=>Object.assign(Error("This feature's saved controls could not be read. Access to Exomina, AI requests and automations are unavailable. Saved files were left untouched."),{code:FEATURE_HOST_UNAVAILABLE});

// Older files may omit fields. Present control fields must be usable: treating a
// broken access switch or quota as absent would restore a more permissive default.
// Unknown fields and harmless history are left to the existing normalizer.
function validControls(saved){
  if(!object(saved))return false;
  for(const [field,keys] of [['placements',['page','panel']],['off',['chats','notes','memory','tasks']]]){
    if(!own(saved,field))continue;
    if(!object(saved[field]))return false;
    if(keys.some(key=>own(saved[field],key)&&typeof saved[field][key]!=='boolean'))return false;
  }
  if(own(saved,'autoTasks')&&typeof saved.autoTasks!=='boolean')return false;
  if(own(saved,'limits')){
    if(!object(saved.limits))return false;
    for(const [key,max] of [['aiPerDay',500],['tasksPerDay',FEATURE_TASK_LIMIT]])if(own(saved.limits,key)&&!integer(saved.limits[key],max))return false;
  }
  if(own(saved,'usage')){
    if(!object(saved.usage))return false;
    if(own(saved.usage,'day')&&(typeof saved.usage.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(saved.usage.day)))return false;
    if(['ai','tasks','runs'].some(key=>own(saved.usage,key)&&!integer(saved.usage[key])))return false;
  }
  if(own(saved,'automations')){
    if(!object(saved.automations))return false;
    for(const [key,value] of Object.entries(saved.automations)){
      if(!/^[a-z][a-z0-9_-]{0,29}$/.test(key))continue;
      if(!object(value))return false;
      if(own(value,'enabled')&&typeof value.enabled!=='boolean')return false;
      if(own(value,'lastRun')&&value.lastRun!==null&&(!Number.isFinite(value.lastRun)||value.lastRun<0))return false;
    }
  }
  return true;
}

// Only an absent entry at the first observation means first use. If an existing
// file disappears during the read, or cannot be trusted, never create defaults.
export async function readFeatureHost(file,io={lstat,readFile}){
  let info;
  try{info=await io.lstat(file);}catch(error){if(error.code==='ENOENT')return {};throw unavailable();}
  if(!info.isFile()||info.isSymbolicLink()||info.size>=FEATURE_HOST_LIMIT)throw unavailable();
  let saved;
  try{
    const text=await io.readFile(file,'utf8');
    if(Buffer.byteLength(text,'utf8')>=FEATURE_HOST_LIMIT)throw unavailable();
    saved=JSON.parse(text);
  }catch{throw unavailable();}
  if(!validControls(saved))throw unavailable();
  return saved;
}
