/** Durable exclusion for explicit joined-cache maintenance. No source text is stored here. */
export const JOINED_MAINTENANCE_SCHEMA = `CREATE TABLE IF NOT EXISTS tree_join_maintenance(
 chat_id TEXT PRIMARY KEY REFERENCES tree_chats(chat_id) ON DELETE CASCADE,
 epoch INTEGER NOT NULL,state TEXT NOT NULL);`;
export function joinedMaintenance(db,chatId){
 const row=db.prepare('SELECT epoch,state FROM tree_join_maintenance WHERE chat_id=?').get(chatId);
 return {epoch:row?.epoch??0,fenced:Boolean(row&&row.state!=='done'),state:row?.state??'not-started'};
}
export function assertJoinedAvailable(db,chatId){
 if(joinedMaintenance(db,chatId).fenced)throw Object.assign(Error('Chat memory is held for explicit joined-cache maintenance. Originals remain available; inspect status and resume maintenance.'),{code:'CHAT_MEMORY_MAINTENANCE'});
}
export function beginJoinedMaintenance(db,chatId){
 if(!db.prepare('SELECT 1 FROM tree_chats WHERE chat_id=?').get(chatId))return {missing:true,epoch:0,fenced:false};
 const current=joinedMaintenance(db,chatId);if(current.fenced)return {...current,newRun:false};
 if(!Number.isSafeInteger(current.epoch+1))throw Error('Maintenance epoch exhausted.');
 db.prepare("INSERT INTO tree_join_maintenance(chat_id,epoch,state) VALUES(?,?,'active') ON CONFLICT(chat_id) DO UPDATE SET epoch=excluded.epoch,state='active'").run(chatId,current.epoch+1);
 return {...joinedMaintenance(db,chatId),newRun:true};
}
export function finishJoinedMaintenance(db,chatId){
 const current=joinedMaintenance(db,chatId);
 if(!current.fenced)return {...current,released:!db.prepare('SELECT 1 FROM tree_chats WHERE chat_id=?').get(chatId)};
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tree_join_repairs'").get())return {...current,released:false,reason:'repair-not-started'};
 const repair=db.prepare('SELECT phase,blocked,revision,next_id,maintenance_epoch FROM tree_join_repairs WHERE chat_id=?').get(chatId);
 const chat=db.prepare('SELECT revision,next_id FROM tree_chats WHERE chat_id=?').get(chatId);
 // The bottom-up verifier has visited every non-leaf, checking hashes/current
 // child text and preserving model-summary boundaries, before phase becomes done.
 if(!repair||repair.phase!=='done'||repair.blocked||repair.maintenance_epoch!==current.epoch||repair.revision!==chat?.revision||repair.next_id!==chat?.next_id)return {...current,released:false,reason:repair?.blocked?'blocked-nodes':'repair-incomplete-or-changed'};
 db.prepare("UPDATE tree_join_maintenance SET state='done' WHERE chat_id=?").run(chatId);
 return {...joinedMaintenance(db,chatId),released:true};
}

/** Administrative entry point shared by the host dispatch and production-import tests. */
export async function joinedMaintenanceCommand(service,getChat,payload={}){
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||typeof payload.chatId!=='string'||!payload.chatId||!['run','status'].includes(payload.action))throw Error('Choose a chat and maintenance action.');
 const chat=getChat(payload.chatId);
 if(!chat)throw Error('This chat is unavailable.');
 if(payload.action==='status')return service.joinedMaintenanceStatus(chat,{limit:payload.limit??20,cursor:payload.cursor??null});
 return service.maintainJoinedHistory(chat,{limit:payload.limit??64,reset:payload.reset??false});
}
