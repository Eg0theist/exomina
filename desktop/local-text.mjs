/** Read-only decoding for user-selected source text. No charset guessing or writes.
 * UTF-8 policy is explicit because workspace reads replace malformed bytes while
 * shared project context withholds them. Both retain their existing UTF-8 BOM.
 * Only an initial BOM enables UTF-16; its one outer marker is not document text.
 */
export class LocalTextDecodeError extends Error {
 constructor(code,reason,message,cause){super(message,{cause});this.name='LocalTextDecodeError';this.code=code;this.reason=reason;}
}

export function decodeLocalText(bytes,{utf8}={}){
 if(!Buffer.isBuffer(bytes))throw new TypeError('Local text input must be a byte buffer.');
 if(!['strict','replace'].includes(utf8))throw new TypeError('Choose an explicit UTF-8 decoding policy.');
 // UTF-32LE overlaps UTF-16LE plus an initial NUL. Both callers already refuse
 // decoded NUL; precedence here gives that unsupported signature a clear reason.
 if(bytes.length>=4&&(bytes[0]===0xff&&bytes[1]===0xfe&&bytes[2]===0&&bytes[3]===0||bytes[0]===0&&bytes[1]===0&&bytes[2]===0xfe&&bytes[3]===0xff))
  throw new LocalTextDecodeError('UNSUPPORTED_TEXT_ENCODING','unsupported-encoding','UTF-32 text is not supported here. Save a copy as UTF-8 or BOM-marked UTF-16.');
 const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':null;
 if(encoding){
  try{return new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes.subarray(2));}
  catch(cause){throw new LocalTextDecodeError('INVALID_UTF16','invalid-utf16','This file contains invalid UTF-16 text. Save a valid UTF-8 or UTF-16 copy before reading it.',cause);}
 }
 if(utf8==='replace')return bytes.toString('utf8');
 return decodeStrictUtf8(bytes);
}

export function decodeStrictUtf8(bytes) {
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch (cause) {
    throw new LocalTextDecodeError(
      'INVALID_UTF8', 'invalid-utf8', 'This file contains invalid UTF-8 text.', cause,
    );
  }
}
