/** Decode explicitly selected SQLite BLOB text without the Node TEXT bridge's
 * NUL termination. Callers choose projections; this never rewrites SQL. */
export function chatTextEncoding(db) {
  const encoding=db.prepare('PRAGMA encoding').get().encoding.toLowerCase();
  if(!['utf-8','utf-16le','utf-16be'].includes(encoding))throw Error('Unsupported chat database encoding.');
  return encoding;
}

export function chatTextReader(db) {
  const encoding=chatTextEncoding(db);
  const decode=bytes=>new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes);
  const row=value=>{
    if(value)for(const key of ['text','body'])if(value[key] instanceof Uint8Array)value[key]=decode(value[key]);
    return value;
  };
  return {
    encoding,
    prepare(sql) {
      const statement=db.prepare(sql);
      return {
        run:(...args)=>statement.run(...args),
        get:(...args)=>row(statement.get(...args)),
        all:(...args)=>statement.all(...args).map(row),
        *iterate(...args){for(const value of statement.iterate(...args))yield row(value);},
      };
    },
    /** Full code-point count over bounded encoded chunks, including NUL. */
    count(parts) {
      const decoder=new TextDecoder(encoding,{fatal:true,ignoreBOM:true});let count=0;
      for(const bytes of parts)for(const _ of decoder.decode(bytes,{stream:true}))count++;
      for(const _ of decoder.decode())count++;
      return count;
    },
    /** Callers select at most 4*points BLOB bytes from either end. A bounded
     * prefix may end within a character; a suffix may begin within one. */
    part(bytes,points,{tail=false}={}) {
      // SQLite substr of an empty NOT NULL source BLOB is exposed as null.
      if(bytes===null)bytes=new Uint8Array(0);
      if(!(bytes instanceof Uint8Array))throw Error('Expected encoded chat text bytes.');
      if(!Number.isSafeInteger(points)||points<1||bytes.length>4*points)throw Error('Invalid chat text excerpt bound.');
      if(tail&&encoding==='utf-8'){
        let start=0;while(start<bytes.length&&(bytes[start]&0xc0)===0x80)start++;
        bytes=bytes.subarray(start);
      }else if(tail&&bytes.length>=2&&encoding!=='utf-8'){
        const unit=encoding==='utf-16le'?bytes[0]+bytes[1]*256:bytes[0]*256+bytes[1];
        if(unit>=0xdc00&&unit<=0xdfff)bytes=bytes.subarray(2);
      }
      const text=tail?decode(bytes):new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes,{stream:true});
      const pointsText=Array.from(text);
      return (tail?pointsText.slice(-points):pointsText.slice(0,points)).join('');
    },
  };
}
