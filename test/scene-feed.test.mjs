import test from 'node:test';
import assert from 'node:assert/strict';
import {workSnapshot,workStreamRows} from '../desktop/work-stream.mjs';
import {watchedChats,duration,laneIndex,taskStrip,latestCompletion,withLaneMarks,SETTLE_MS} from '../src/scene-feed.js';

const reply=(id,{startedAt,finishedAt,error,content='Result.'}={})=>({id,role:'assistant',startedAt,finishedAt,error,content,activity:[{id:'t',kind:'tool',title:'Read',status:'done',outcomeConfirmed:true,startedAt}]});

test('a finished reply ends with one done row carrying its task and duration; a live reply has none',()=>{
  const done=workSnapshot({id:'a',title:'Theme work',messages:[reply('m',{startedAt:'2026-11-11T10:00:00Z',finishedAt:'2026-11-11T10:04:12Z'})]});
  const live=workSnapshot({id:'b',title:'Tests',messages:[reply('n',{startedAt:'2026-11-11T10:01:00Z'})]},{running:true});
  const rows=workStreamRows([{id:'a',label:'Theme work',snapshot:done},{id:'b',label:'Tests',snapshot:live}]);
  const finished=rows.filter(row=>row.kind==='done');
  assert.equal(finished.length,1);
  assert.deepEqual({lane:finished[0].lane,title:finished[0].title,status:finished[0].status,took:finished[0].took},{lane:'a',title:'Theme work',status:'done',took:252000});
  assert.equal(rows.at(-1).kind,'done','the done row follows its reply\'s closing note');
  assert.ok(rows.filter(row=>row.lane==='b').every(row=>row.kind!=='done'));
  assert.ok(rows.every(row=>row.lane&&row.title),'every row keeps its task identity');
});

test('a reply that failed closes with an error completion',()=>{
  const snapshot=workSnapshot({id:'a',messages:[reply('m',{startedAt:'2026-11-11T10:00:00Z',finishedAt:'2026-11-11T10:00:30Z',error:'boom'})]});
  const row=workStreamRows([{id:'a',label:'X',snapshot}]).find(item=>item.kind==='done');
  assert.equal(row.status,'error');assert.equal(row.label,'Stopped with a problem');
});

test('other chats are watched while running and for a settle window after, never the open or research chat',()=>{
  let watch=watchedChats(new Map(),[{id:'a',title:'A',startedAt:'x'},{id:'open'},{id:'rnd'}],1000,{exclude:['open','rnd']});
  assert.deepEqual([...watch.keys()],['a']);assert.equal(watch.get('a').until,Infinity);
  watch=watchedChats(watch,[],2000,{exclude:['open']});
  assert.equal(watch.get('a').until,2000+SETTLE_MS,'a finished chat stays watched so its completion arrives');
  watch=watchedChats(watch,[],2000+SETTLE_MS+1);
  assert.equal(watch.size,0);
  assert.equal(watchedChats(new Map(),Array.from({length:9},(_,i)=>({id:'c'+i})),0).size,6,'bounded');
});

test('lanes are stable, the strip shows running then recently finished tasks, and completions announce briefly',()=>{
  const now=Date.parse('2026-11-11T10:10:00Z');
  const rows=[{id:'1',lane:'b',title:'B',kind:'tool',at:'2026-11-11T10:05:00Z'},{id:'2',lane:'c',title:'C',kind:'done',status:'done',took:65000,at:'2026-11-11T10:09:55Z'},{id:'3',lane:'old',title:'Old',kind:'done',status:'done',at:'2026-11-11T09:00:00Z'}];
  const lanes=laneIndex([{id:'a'}],rows);
  assert.deepEqual([...lanes],[['a',0],['b',1],['c',2],['old',3]]);
  const after=laneIndex([{id:'z'},{id:'c'}],[{lane:'c'}],lanes);
  assert.deepEqual([...after].sort(),[['c',2],['z',0]],'a task keeps its colour when others finish; a new one takes the lowest free colour');
  const strip=taskStrip([{id:'a',title:'A',kind:'chat'}],rows,now);
  assert.deepEqual(strip.map(task=>[task.id,task.state]),[['a','running'],['c','done']]);
  assert.equal(latestCompletion(rows.slice(0,2),now)?.id,'2');
  assert.equal(latestCompletion(rows.slice(0,2),now+20000),null);
  assert.equal(duration(65000),'1m 05s');assert.equal(duration(42000),'42s');assert.equal(duration(3_900_000),'1h 05m');
});

test('lane captions appear only where the task changes, and only when several tasks share the view',()=>{
  const one=[{id:'1',lane:'a'},{id:'2',lane:'a'}];
  assert.equal(withLaneMarks(one).filter(row=>row.mark).length,0);
  const many=[{id:'1',lane:'a',title:'A'},{id:'2',lane:'b',title:'B'},{id:'3',lane:'b'},{id:'4',lane:'a',title:'A'}];
  assert.deepEqual(withLaneMarks(many).filter(row=>row.mark).map(row=>row.title),['A','B','A']);
});

test('rows get a step type from their category, or from the label when older rows lack one',async()=>{
  const {rowCategory}=await import('../src/scene-feed.js');
  assert.equal(rowCategory({kind:'tool',category:'browser',label:'Ran a command'}),'browser');
  assert.equal(rowCategory({kind:'tool',label:'Running a command'}),'execute');
  assert.equal(rowCategory({kind:'tool',label:'Searched the web'}),'search');
  assert.equal(rowCategory({kind:'tool',label:'Reading a page'}),'web');
  assert.equal(rowCategory({kind:'tool',label:'Read a file'}),'read');
  assert.equal(rowCategory({kind:'tool',label:'Something new'}),'tool');
  assert.equal(rowCategory({kind:'note',text:'x'}),'note');
});

test('consecutive rows of one task form one block; a task returning later starts a new block',async()=>{
  const {laneGroups}=await import('../src/scene-feed.js');
  const rows=[{id:'1',lane:'a',title:'A',at:'1'},{id:'2',lane:'a',at:'2'},{id:'3',lane:'b',title:'B',at:'3'},{id:'4',lane:'a',title:'A',at:'4'}];
  const groups=laneGroups(rows);
  assert.deepEqual(groups.map(g=>[g.lane,g.rows.length,g.from,g.to]),[['a',2,'1','2'],['b',1,'3','3'],['a',1,'4','4']]);
  assert.equal(groups[0].title,'A');
});

test('a task digest shows its live step, counts tool steps and keeps a bounded trace',async()=>{
  const {laneDigest}=await import('../src/scene-feed.js');
  const rows=[...Array.from({length:20},(_,i)=>({id:'t'+i,lane:'a',kind:'tool',label:'Read a file',status:'done'})),{id:'n',lane:'a',kind:'note',text:'hi',status:'recorded'},{id:'live',lane:'a',kind:'tool',label:'Running a command',status:'running',live:true},{id:'x',lane:'b',kind:'tool',status:'done'},{id:'d',lane:'a',kind:'done',status:'done'}];
  const digest=laneDigest(rows,'a');
  assert.equal(digest.now.id,'live');assert.equal(digest.steps,21);assert.equal(digest.trace.length,16);
  assert.deepEqual(digest.trace.at(-1),{id:'live',cat:'execute',status:'running',live:true});
  assert.ok(!digest.trace.some(item=>item.id==='d'||item.id==='x'));
  assert.equal(laneDigest([],'a').now,null);
  assert.equal(laneDigest([{id:'s',lane:'a',kind:'tool',status:'running',live:true},{id:'n',lane:'a',kind:'note',text:'x',live:true}],'a').now.id,'s','a running step outranks the streaming reply');
});
