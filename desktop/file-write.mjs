/** Finish one buffer at the current file position before its caller flushes it.
 * A successful write may consume only a prefix. Advance in bytes so UTF-8
 * characters split by the filesystem are preserved; never retry a rejected I/O.
 */
export async function writeFileBytes(handle,value){
  const buffer=typeof value==='string'?Buffer.from(value,'utf8'):value;
  if(!Buffer.isBuffer(buffer))throw TypeError('File content must be a string or Buffer.');
  let offset=0;
  while(offset<buffer.length){
    const remaining=buffer.length-offset;
    const {bytesWritten}=await handle.write(buffer,offset,remaining,null);
    if(!Number.isInteger(bytesWritten)||bytesWritten<=0||bytesWritten>remaining)throw Object.assign(Error('File write did not make valid progress.'),{code:'EIO'});
    offset+=bytesWritten;
  }
}
