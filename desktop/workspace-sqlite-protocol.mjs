import {SQLITE_LIMITS} from './workspace-sqlite-limits.mjs';
// Pipe chunks are bytes, not separately decodable strings. Decode once, strictly.
export async function readSqliteWorkerRequest(stream){
 const parts=[];let bytes=0;
 for await(const chunk of stream){bytes+=chunk.length;if(bytes>SQLITE_LIMITS.requestBytes)throw Error('SQLite worker request exceeds 64 KiB.');parts.push(chunk);}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
}
