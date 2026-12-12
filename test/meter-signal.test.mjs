import test from 'node:test';
import assert from 'node:assert/strict';
import {meterElapsed,meterView} from '../src/meter-signal.js';

test('meter tunes stable slots and shows line activity, duration and overflow',()=>{
  const now=Date.parse('2026-01-01T12:00:00Z'),at=new Date(now-2000).toISOString();
  const tasks=[{id:'a',title:'Chat',startedAt:at},{id:'r',title:'Research',startedAt:at}];
  const rows=[{lane:'a',kind:'tool',label:'Read',target:'file',live:true,at},
    {lane:'f',kind:'done',title:'Broken',status:'error',took:65000,at},{lane:'d',kind:'done',status:'done',took:1000,at}];
  const data={now,tasks,rows,count:3,research:{conversationId:'r',task:'Study'},selectedId:'a',waiting:true};
  const view=meterView(data);
  assert.deepEqual([view.title,view.step,view.elapsed,view.status,view.extra],['Chat','Read · file','0:02','Needs input',1]);
  assert.deepEqual(view.lamps.map(lamp=>lamp.status),['Needs input','Active','Failed']);
  const tuned=meterView({...data,tasks:tasks.toReversed(),tuned:'r',count:5},view.lanes);
  assert.equal(tuned.title,'Study');
  assert.equal(tuned.lamps[0].line.id,'a');
  assert.equal(tuned.lamps[3].status,'Finished');
  assert.equal(tuned.lamps[4],null);
  assert.equal(meterView({...data,tuned:'f'}).elapsed,'1:05');
  assert.equal(meterElapsed(3723000),'1:02:03');
  assert.equal(meterElapsed(null),'–');
  const idle=meterView({...data,tasks:[],rows:[],words:{idle:'Off duty'}});
  assert.equal(idle.title,'Off duty');
  assert.match(idle.elapsed,/^\d\d:\d\d$/);
});
