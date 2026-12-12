import {DatabaseSync} from 'node:sqlite';
import {sqlitePath} from './sqlite-path.mjs';

/** One independently pinned, read-only export. The writer remains usable in WAL
 * mode; a long export may retain WAL pages until this reader closes.
 * pin must read a table now: BEGIN alone would defer the snapshot until iteration.
 */
export function sqliteExportSnapshot(file,pin,read){
 const db=new DatabaseSync(sqlitePath(file),{readOnly:true});
 let iterator,closed=false;
 const close=()=>{
  if(closed)return;closed=true;
  let failure;
  try{iterator?.return?.();}catch(error){failure=error;}
  try{db.close();}catch(error){failure??=error;}
  if(failure)throw failure;
 };
 try{
  db.exec('BEGIN');db.prepare(pin).get();
  iterator=read(db)[Symbol.iterator]();
  return {close,rows:{
   [Symbol.iterator](){if(closed)throw Error('The export snapshot is closed.');return this;},
   next(){
    if(closed)throw Error('The export snapshot is closed.');
    try{const row=iterator.next();if(row.done)close();return row;}
    catch(error){try{close();}catch{}throw error;}
   },
   return(){close();return {done:true};}
  }};
 }catch(error){try{close();}catch{}throw error;}
}
