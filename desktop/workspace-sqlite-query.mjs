// Fixed literal queries for an isolated snapshot worker. Never open a source DB here.
import {readFileSync} from 'node:fs';
import {DatabaseSync,constants} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {SQLITE_LIMITS} from './workspace-sqlite-limits.mjs';
import {workspaceTextResultFits} from './workspace-text-result.mjs';
const fail=message=>Object.assign(Error(message),{code:'WORKSPACE_SQLITE_REFUSED'});
const quote=s=>'"'+s.replaceAll('"','""')+'"';
function name(s){if(typeof s!=='string'||!s.length||s.length>256||s.includes('\0')||!s.isWellFormed())throw fail('Unsupported SQLite identifier.');return s;}
function text(bytes,encoding){
 const result=new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes);
 const encoded=Buffer.from(result,encoding==='utf-8'?'utf8':'utf16le');if(encoding==='utf-16be')encoded.swap16();
 if(!Buffer.from(bytes).equals(encoded))throw fail('SQLite text cannot be decoded exactly.');return result;
}
function bound(result) {
 if (!workspaceTextResultFits(result)) {
  throw fail('SQLite result exceeds 64 KiB; no partial table is returned.');
 }
 return result;
}
function cell(type,value,encoding){
 if(type==='null')return {type,value:null};
 if(type==='integer')return {type,value:String(value)};
 if(type==='real'){if(!Number.isFinite(value))throw fail('Non-finite SQLite REAL values are unsupported.');return {type,value};}
 if(!['text','blob'].includes(type)||!(value instanceof Uint8Array))throw fail('Unsupported SQLite storage class.');
 if(value.byteLength>SQLITE_LIMITS.cellBytes)throw fail('Selected SQLite cell exceeds 8192 bytes.');
 return {type,value:type==='text'?text(value,encoding):Buffer.from(value).toString('base64')};
}
export function querySqliteSnapshot(file, options = {}, {responsePath, inlineBytes} = {}) {
 const fits = value => workspaceTextResultFits({path: responsePath, ...value}, inlineBytes);
 const bytes=readFileSync(file),L=SQLITE_LIMITS;
 if(bytes.length<100||bytes.length>L.fileBytes||bytes.toString('latin1',0,16)!=='SQLite format 3\0')throw fail('Select a standalone SQLite 3 snapshot up to 8 MiB.');
 if(bytes[18]!==1||bytes[19]!==1)throw fail('WAL-format databases are unsupported; export a standalone rollback-format snapshot.');
 const encoding={1:'utf-8',2:'utf-16le',3:'utf-16be'}[bytes.readUInt32BE(56)];if(!encoding)throw fail('Unsupported SQLite text encoding.');
 const result={sha256:createHash('sha256').update(bytes).digest('hex'),encoding,readOnly:true};
 const db=new DatabaseSync(file,{readOnly:true,allowExtension:false,timeout:0});
 try{
  if(typeof db.setAuthorizer!=='function'||typeof db.enableDefensive!=='function')throw fail('This runtime lacks required SQLite controls.');
  db.enableDefensive(true);
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA mmap_size=0; PRAGMA cell_size_check=ON; PRAGMA hard_heap_limit=67108864; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-2048;');
  db.setAuthorizer((action,arg1,arg2,database,origin)=>{
   if(origin)return constants.SQLITE_DENY;
   if(action===constants.SQLITE_SELECT)return constants.SQLITE_OK;
   if(action===constants.SQLITE_READ)return (database==='main'||database===null&&arg2===''&&arg1===options.table)?constants.SQLITE_OK:constants.SQLITE_DENY;
   if(action===constants.SQLITE_FUNCTION)return ['typeof','count'].includes(arg2)?constants.SQLITE_OK:constants.SQLITE_DENY;
   if(action===constants.SQLITE_PRAGMA)return ['quick_check','table_list','table_xinfo','index_list','index_xinfo','data_version'].includes(arg1)?constants.SQLITE_OK:constants.SQLITE_DENY;
   return constants.SQLITE_DENY;
  });
  const checks=db.prepare('PRAGMA quick_check(1)').all();if(checks.length!==1||checks[0].quick_check!=='ok')throw fail('SQLite snapshot failed its structure check.');
  const objects=[];
  for(const row of db.prepare('PRAGMA table_list').iterate()){
   if(row.schema!=='main'||row.name.startsWith('sqlite_'))continue;
   if(objects.length>=L.objects)throw fail('SQLite catalog exceeds 100 objects.');
   const object={name:name(row.name),kind:row.type,columns:row.ncol,withoutRowid:row.wr===1};
   if (row.type === 'table' && row.ncol <= L.columns && options.includeColumns !== false) {
    const info=db.prepare('PRAGMA table_xinfo('+quote(object.name)+')').all();
    object.columnNames=info.map(c=>name(c.name));object.generatedColumns=info.filter(c=>c.hidden!==0).map(c=>name(c.name));
   }
   objects.push(object);
  }
  objects.sort((a,b)=>Buffer.compare(Buffer.from(a.name),Buffer.from(b.name)));
  if (options.table === undefined) {
   const catalog = {...result, mode: 'catalog', objects};
   if (options.fromObject === undefined && options.includeColumns === undefined) {
    if (inlineBytes === undefined) {
     return bound(catalog);
    }
    if (fits(catalog)) {
     return catalog;
    }
   }
   const fromObject = options.fromObject ?? 1;
   if (fromObject > objects.length + 1) {
    throw fail('The requested SQLite catalog position is beyond this snapshot.');
   }
   const page = {
    ...catalog, objects: [], totalObjects: objects.length, fromObject, nextObject: null,
   };
   for (let index = fromObject - 1; index < objects.length; index++) {
    page.objects.push(objects[index]);
    page.nextObject = index + 1 < objects.length ? index + 2 : null;
    if (!fits(page)) {
     page.objects.pop();
     page.nextObject = index + 1;
     break;
    }
   }
   if ((!page.objects.length && page.nextObject !== null) || !fits(page)) {
    const hint = options.includeColumns === false ? '' : ' Retry with includeColumns:false.';
    throw fail('SQLite catalog metadata exceeds the response limit at position '
     + (page.nextObject ?? fromObject) + '.' + hint);
   }
   return page;
  }
  const table=objects.find(row=>row.name===options.table);if(!table)throw fail('SQLite table not found.');
  if(table.kind!=='table')throw fail('Select an ordinary stored SQLite table; views, virtual and shadow tables are unsupported.');
  if(table.columns>L.columns)throw fail('SQLite table exceeds 64 columns.');
  const info=db.prepare('PRAGMA table_xinfo('+quote(table.name)+')').all();
  if(!info.length||info.length!==table.columns||info.some(c=>c.hidden!==0))throw fail('Generated or hidden SQLite columns are unsupported.');
  const columns=info.map(c=>name(c.name));if(new Set(columns).size!==columns.length)throw fail('Ambiguous SQLite columns.');
  let ordering,identityColumns;
  if(table.withoutRowid){
   const primary=info.filter(c=>c.pk>0).sort((a,b)=>a.pk-b.pk);if(!primary.length)throw fail('SQLite table has no supported identity.');
   const index=db.prepare('PRAGMA index_list('+quote(table.name)+')').all().find(row=>row.origin==='pk');if(!index)throw fail('SQLite primary-key index is unavailable.');
   const keys=db.prepare('PRAGMA index_xinfo('+quote(name(index.name))+')').all().filter(c=>c.key);if(keys.some(c=>c.coll!=='BINARY'||c.desc))throw fail('Only ascending BINARY SQLite primary keys are supported.');
   identityColumns=primary.map(c=>c.name);ordering=identityColumns.map(quote).join(',');
  }else{
   const used=new Set(columns.map(c=>c.toLowerCase()));ordering=['rowid','_rowid_','oid'].find(c=>!used.has(c));if(!ordering)throw fail('All SQLite rowid aliases are shadowed.');
   identityColumns=null;
  }
  const selected=options.columns||columns;
  if(selected.length>16)throw fail('Select at most 16 SQLite columns.');
  if(selected.some(c=>!columns.includes(c)))throw fail('Selected SQLite column not found.');
  const queried=[...new Set([...selected,...(identityColumns||[])])];
  const expressions=queried.flatMap(c=>['typeof('+quote(c)+')','CASE WHEN typeof('+quote(c)+")='text' THEN CAST("+quote(c)+' AS BLOB) ELSE '+quote(c)+' END']);
  const statement=db.prepare('SELECT '+(identityColumns?'':ordering+',')+expressions.join(',')+' FROM '+quote(table.name)+' ORDER BY '+ordering+' LIMIT '+(L.rows+1));statement.setReadBigInts(true);statement.setReturnArrays(true);
  const output = {
   ...result, mode: 'table', table: table.name, columns: selected,
   identityKind: identityColumns ? 'primary-key' : 'rowid', identityColumns,
   fromRow: options.fromRow ?? 1, rows: [],
  };
  let ordinal = 0, nextRow = null;
  const maxRows = options.maxRows ?? 20;
  for (const raw of statement.iterate()) {
   if (++ordinal > L.rows) {
    throw fail('SQLite table exceeds 10000 rows.');
   }
   if (ordinal < output.fromRow || nextRow !== null) {
    continue;
   }
   if (output.rows.length === maxRows) {
    nextRow = ordinal;
    continue;
   }
   const start = identityColumns ? 0 : 1;
   const allValues = queried.map((_column, i) =>
    cell(raw[start + i * 2], raw[start + i * 2 + 1], encoding));
   const identity = identityColumns
    ? identityColumns.map(column => allValues[queried.indexOf(column)])
    : {type: 'integer', value: String(raw[0])};
   const values = selected.map(column => allValues[queried.indexOf(column)]);
   output.rows.push({ordinal, identity, values});
   if (inlineBytes === undefined) {
    bound(output);
   } else if (!fits(output)) {
    output.rows.pop();
    nextRow = ordinal;
   }
  }
  output.totalRows = ordinal;
  output.nextRow = nextRow;
  if (inlineBytes === undefined) {
   return bound(output);
  }
  // With the exact total and cursor known, check the complete response.
  while (output.rows.length && !fits(output)) {
   output.nextRow = output.rows.pop().ordinal;
  }
  if ((!output.rows.length && output.nextRow !== null) || !fits(output)) {
   throw fail('SQLite row or metadata exceeds the response limit at row '
    + (output.nextRow ?? output.fromRow) + '. Retry with fewer selected columns.');
  }
  return output;
 }finally{db.close();}
}
