import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {SQLITE_LIMITS} from './workspace-sqlite-limits.mjs';
export {SQLITE_LIMITS};
const fail=message=>Object.assign(Error(message),{code:'WORKSPACE_SQLITE_REFUSED'});
export async function inspectWorkspaceSqlite(bytes, options = {}, {
 signal, timeoutMs = SQLITE_LIMITS.workerMs, scratchRoot = tmpdir(),
 observeStats = () => {}, delivery,
} = {}) {
 if(signal?.aborted)throw fail('SQLite inspection was stopped.');
 if(!(bytes instanceof Uint8Array)||bytes.byteLength>SQLITE_LIMITS.fileBytes)throw fail('SQLite inspection is limited to 8 MiB.');
 const snapshot=Buffer.from(bytes),sha256=createHash('sha256').update(snapshot).digest('hex');
 if(options.expectedSha256!==undefined&&options.expectedSha256!==sha256)throw fail('The SQLite snapshot bytes changed. Review a new catalog.');
 const fixedOptions={...options,...(options.columns?{columns:[...options.columns]}:{})};
 const directory=await mkdtemp(path.join(scratchRoot,'exomina-sqlite-read-'));let child;
 try{
  const file=path.join(directory,'snapshot.sqlite');await writeFile(file,snapshot,{flag:'wx',mode:0o600});
  if(signal?.aborted)throw fail('SQLite inspection was stopped.');
  const env={ELECTRON_RUN_AS_NODE:'1'};if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot||'C:\\Windows';
  const request = Buffer.from(JSON.stringify({file, options: fixedOptions, delivery}));
  if (request.length > SQLITE_LIMITS.requestBytes) {
   throw fail('SQLite worker request exceeds 64 KiB.');
  }
  child=spawn(process.execPath,['--max-old-space-size=128',fileURLToPath(new URL('./workspace-sqlite-worker.mjs',import.meta.url))],{cwd:directory,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  return await new Promise((resolve,reject)=>{
   let bytesRead=0,parts=[],failure=null,done=false,grace;
   const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(grace);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
   const halt=message=>{if(failure)return;failure=fail(message);child.kill();grace=setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();finish(failure);},1000);};
   const abort=()=>halt('SQLite inspection was stopped.');
   const timer=setTimeout(()=>halt('SQLite inspection exceeded its 2-second worker budget.'),timeoutMs);
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
   child.stdout.on('data',chunk=>{bytesRead+=chunk.length;if(bytesRead>SQLITE_LIMITS.resultBytes)halt('SQLite worker response exceeded 64 KiB.');else if(!failure)parts.push(chunk);});
   child.stderr.resume();child.stdin.on('error',()=>{});
   child.on('error',()=>finish(fail('SQLite worker could not start.')));
   child.on('close',code=>{
    if(failure)return finish(failure);let message;try{message=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return finish(fail('SQLite worker returned an invalid response.'));}
    if(code!==0||message.ok!==true)return finish(fail(typeof message.error==='string'?message.error:'SQLite worker failed.'));
    if(message.result?.sha256!==sha256)return finish(fail('SQLite worker snapshot identity did not match.'));
    try{observeStats(message.stats);}catch{}
    finish(null,message.result);
   });
   child.stdin.end(request);
  });
 }finally{await rm(directory,{recursive:true,force:true});}
}

export const SQLITE_SCHEMA = {
 type: 'object',
 description: 'Catalog standalone SQLite 3 or select an ordinary literal table. '
  + 'Continue with nextObject as fromObject or nextRow as fromRow. '
  + 'Catalog continuations and table reads require top-level expectedSha256. '
  + 'Use includeColumns:false to omit catalog column-name lists. '
  + 'Every call rereads/copies/checks the whole source. No SQL.',
 properties: {
  table: {type: 'string', minLength: 1, maxLength: 256},
  columns: {
   type: 'array', minItems: 1, maxItems: 16, uniqueItems: true,
   items: {type: 'string', minLength: 1, maxLength: 256},
  },
  fromRow: {type: 'integer', minimum: 1, maximum: SQLITE_LIMITS.rows + 1},
  maxRows: {type: 'integer', minimum: 1, maximum: 20},
  fromObject: {type: 'integer', minimum: 1, maximum: SQLITE_LIMITS.objects + 1},
  includeColumns: {type: 'boolean'},
 },
 additionalProperties: false,
};
export function workspaceSqliteInput(args){
 if(args.sqlite===undefined)return null;
 if(Object.keys(args).some(k=>!['path','sqlite','expectedSha256'].includes(k)))throw fail('SQLite cannot be combined with other read modes or top-level offset/limit.');
 const input=args.sqlite;
 if (!input || typeof input !== 'object' || Array.isArray(input)
  || Object.keys(input).some(key => !Object.hasOwn(SQLITE_SCHEMA.properties, key))) {
  throw fail('Supply a SQLite catalog or literal table selection.');
 }
 const validName=s=>typeof s==='string'&&s.length>0&&s.length<=256&&!s.includes('\0')&&s.isWellFormed();
 if(args.expectedSha256!==undefined&&(typeof args.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(args.expectedSha256)))throw fail('Provide a lowercase 64-character SHA-256 fingerprint.');
 if (input.table === undefined) {
  if (Object.keys(input).some(key => key !== 'fromObject' && key !== 'includeColumns')) {
   throw fail('Select a SQLite table before columns or row options.');
  }
  const {fromObject, includeColumns} = input;
  if (fromObject !== undefined && (!Number.isSafeInteger(fromObject)
   || fromObject < 1 || fromObject > SQLITE_LIMITS.objects + 1)) {
   throw fail('Choose a SQLite catalog position from 1 to 101.');
  }
  if (fromObject > 1 && args.expectedSha256 === undefined) {
   throw fail('Continuing a SQLite catalog requires expectedSha256.');
  }
  if (includeColumns !== undefined && typeof includeColumns !== 'boolean') {
   throw fail('SQLite catalog includeColumns must be a boolean.');
  }
  return Object.freeze({
   ...input, ...(args.expectedSha256 ? {expectedSha256: args.expectedSha256} : {}),
  });
 }
 if (Object.hasOwn(input, 'fromObject') || Object.hasOwn(input, 'includeColumns')) {
  throw fail('SQLite catalog options cannot be combined with a table selection.');
 }
 if(!validName(input.table))throw fail('Select an exact SQLite table name of at most 256 UTF-16 units.');
 if(args.expectedSha256===undefined)throw fail('SQLite table selection requires expectedSha256 from its catalog.');
 if(input.columns!==undefined&&(!Array.isArray(input.columns)||!input.columns.length||input.columns.length>16||input.columns.some(c=>!validName(c))||new Set(input.columns).size!==input.columns.length))throw fail('Select 1 to 16 distinct exact SQLite columns.');
 const fromRow=input.fromRow??1,maxRows=input.maxRows??20;
 if(!Number.isSafeInteger(fromRow)||fromRow<1||fromRow>10001||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>20)throw fail('Choose a SQLite source row from 1 to 10001 and 1 to 20 returned rows.');
 return Object.freeze({table:input.table,...(input.columns?{columns:Object.freeze([...input.columns])}:{}),fromRow,maxRows,expectedSha256:args.expectedSha256});
}
