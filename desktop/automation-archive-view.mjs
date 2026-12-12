import {ARCHIVE_AGE_MS} from './automation-archive.mjs';
const reduce=item=>({id:item.id,kind:item.kind,name:String(item.definition?.name||''),archivedAt:item.archivedAt,expiresAt:new Date(Date.parse(item.archivedAt)+ARCHIVE_AGE_MS).toISOString(),runs:Array.isArray(item.history)?item.history.length:0});
export function archiveView(scheduleArchives=[],triggerArchives=[]){return {schedules:scheduleArchives.map(reduce),triggers:triggerArchives.map(reduce)};}
