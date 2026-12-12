import {randomUUID} from 'node:crypto';

const expired=()=>Error('This search cursor expired or changed. Restart conversation_find without cursor or offset.');
const scopeKey=ids=>JSON.stringify([...new Set(ids)].sort());

/** Ephemeral, authorized search traversals. No message bodies or disk writes. */
export class ChatMemoryPages {
  #entries=new Map(); #bytes=0;
  constructor({now=Date.now,ttlMs=5*60*1000,maxEntries=8,maxBytes=4*1024*1024}={}) {
    for(const value of [ttlMs,maxEntries,maxBytes])if(!Number.isSafeInteger(value)||value<1)throw Error('Invalid search page cache bound.');
    Object.assign(this,{now,ttlMs,maxEntries,maxBytes});
  }
  #remove(key){const entry=this.#entries.get(key);if(entry){this.#bytes-=entry.bytes;this.#entries.delete(key);}}
  #prune(){const now=this.now();for(const [key,entry] of this.#entries)if(now-entry.created>=this.ttlMs)this.#remove(key);}
  status(){this.#prune();return {snapshots:this.#entries.size,bytes:this.#bytes};}
  page(search,{owner,query,chatIds,cursor,offset=0,limit=10}) {
    this.#prune();
    const scope=scopeKey(chatIds);let entry;
    if(cursor!==undefined){
      if(typeof cursor!=='string'||!cursor||cursor.length>100)throw expired();
      entry=this.#entries.get(cursor);
      // Authorization has already run in ConversationTools. A token is never a grant.
      if(!entry||entry.owner!==owner||entry.query!==query||entry.scope!==scope||entry.search!==search)throw expired();
      if(!search.snapshotValid(entry.snapshot)){this.#remove(cursor);throw expired();}
      this.#entries.delete(cursor);this.#entries.set(cursor,entry);
    }else{
      if(offset)throw Error('Continue conversation_find with its returned cursor and nextOffset, or restart without offset.');
      const snapshot=search.snapshot(query,{chatIds});
      cursor=randomUUID();entry={owner,query,scope,search,snapshot,created:this.now()};
      entry.bytes=Buffer.byteLength(JSON.stringify({owner,query,scope,snapshot}),'utf8');
      if(entry.bytes>this.maxBytes)throw Error('This search snapshot is too large. Narrow the query and try again.');
      while(this.#entries.size>=this.maxEntries||this.#bytes+entry.bytes>this.maxBytes)this.#remove(this.#entries.keys().next().value);
      this.#entries.set(cursor,entry);this.#bytes+=entry.bytes;
    }
    const snapshot=entry.snapshot,results=snapshot.results.slice(offset,offset+limit);
    return {tokens:snapshot.tokens,mode:snapshot.mode,results,cursor,coverage:snapshot.coverage,
      reasons:snapshot.reasons,windowResults:snapshot.results.length,
      nextOffset:offset+limit<snapshot.results.length?offset+limit:null};
  }
}
