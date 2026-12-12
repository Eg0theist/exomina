import {chatTextEncoding} from './chat-memory-text.mjs';

/** Summary budgets count UTF-8 bytes, including when SQLite stores UTF-16.
 * Audit uses bounded chunks rather than materializing an oversized cache. */
export function oversizedChatNodes(db,chatId,maxBytes){
 const encoding=chatTextEncoding(db);
 if(encoding==='utf-8')return db.prepare('SELECT COUNT(*) AS n FROM tree_nodes WHERE chat_id=? AND text IS NOT NULL AND length(CAST(text AS BLOB))>?').get(chatId,maxBytes).n;
 const read=db.prepare('SELECT substr(CAST(text AS BLOB),?,65536) AS chunk FROM tree_nodes WHERE chat_id=? AND id=? AND count=?');
 let oversized=0;
 for(const row of db.prepare('SELECT id,count,length(CAST(text AS BLOB)) AS bytes FROM tree_nodes WHERE chat_id=? AND text IS NOT NULL').iterate(chatId)){
  const decoder=new TextDecoder(encoding,{fatal:true,ignoreBOM:true});let total=0;
  for(let offset=0;offset<row.bytes;offset+=65536){total+=Buffer.byteLength(decoder.decode(read.get(offset+1,chatId,row.id,row.count).chunk,{stream:true}),'utf8');if(total>maxBytes)break;}
  if(total<=maxBytes)total+=Buffer.byteLength(decoder.decode(),'utf8');
  if(total>maxBytes)oversized++;
 }
 return oversized;
}
