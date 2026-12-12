import {createHash} from 'node:crypto';
import {readFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {plainPath} from './update-source.mjs';
import {packageInventory} from './update-package.mjs';

export const hashReceipt=bytes=>createHash('sha256').update(bytes).digest('hex');
export function localReceiptPath(release,id){
  if(typeof id!=='string'||!/^[-\w]{8,64}$/.test(id))throw Error('Invalid local update identity.');
  return path.join(release,'qualified-'+id+'.json');
}
export function localReceiptBytes(id,files){
  return JSON.stringify({format:1,buildId:id,files:files.filter(f=>f.path.toLowerCase()!=='debug.log').map(({path,size,sha256})=>({path,size,sha256}))});
}
// A local comparison to the owner's qualification run, not a publisher signature.
export async function verifyLocalReceipt(release,directory,id){
  const receipt=localReceiptPath(release,id);
  await plainPath(receipt);
  const info=await lstat(receipt).catch(error=>{if(error.code==='ENOENT')throw Error('The local qualification receipt is missing. Exomina will stay open.');throw error;});
  if(!info.isFile()||info.nlink!==1||info.size>16*1024**2)throw Error('Invalid local qualification receipt.');
  const expected=await readFile(receipt,'utf8');
  const actual=localReceiptBytes(id,await packageInventory(directory));
  if(actual!==expected)throw Error('The local package differs from its tested files. Exomina will stay open.');
  return {receipt,receiptHash:hashReceipt(actual)};
}
