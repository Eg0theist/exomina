import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveView} from '../desktop/automation-archive-view.mjs';
import {ARCHIVE_AGE_MS} from '../desktop/automation-archive.mjs';
const MARK='SECRET-MARKER-9f3a';
const at='2026-11-01T10:00:00.000Z';
const entry=(kind,id,name,runs)=>({kind,id,archivedAt:at,definition:{id,name,prompt:'Do '+MARK,folder:'/home/private/'+MARK,enabled:true},history:Array.from({length:runs},(_,i)=>({id:'r'+i,note:MARK}))});
test('archive view keeps only name, dates and run count',()=>{
 const view=archiveView([entry('schedules','s1','Weekly report',3)],[entry('triggers','t1','Inbox watcher',0)]);
 const expires=new Date(Date.parse(at)+ARCHIVE_AGE_MS).toISOString();
 assert.deepEqual(view,{schedules:[{id:'s1',kind:'schedules',name:'Weekly report',archivedAt:at,expiresAt:expires,runs:3}],triggers:[{id:'t1',kind:'triggers',name:'Inbox watcher',archivedAt:at,expiresAt:expires,runs:0}]});
 assert.equal(Date.parse(view.schedules[0].expiresAt)-Date.parse(at),90*86400000);
});
test('archive view never exposes definition, history, prompt or folder',()=>{
 const text=JSON.stringify(archiveView([entry('schedules','s1','A',2)],[entry('triggers','t1','B',1)]));
 for(const bad of [MARK,'definition','history','prompt','folder','private'])assert.ok(!text.includes(bad),bad);
});
test('archive view handles empty input',()=>{assert.deepEqual(archiveView([],[]),{schedules:[],triggers:[]});assert.deepEqual(archiveView(),{schedules:[],triggers:[]});});
