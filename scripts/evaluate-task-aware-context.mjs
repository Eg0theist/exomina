import { performance } from 'node:perf_hooks';
import { formatChatView } from '../desktop/chat-memory-context.mjs';
import { longChat } from '../test/fixtures/task-aware-long-chat.mjs';
// A synthetic chronological compaction baseline: oldest entries become
// source-linked navigation summaries until the same budget fits. The current
// formatter itself has no character-budget option. No claim of model recall.
for (const size of [80,240]) {
 const f=longChat(size), budget=size*45+1200;
 const start=performance.now(), baseline=f.entries.map(e=>({...e}));
 let base=formatChatView({entries:baseline});
 for (let i=0;base.text.length>budget&&i<baseline.length;i++) {
  baseline[i].text='(settled branch; zoom for details)';
  base=formatChatView({entries:baseline});
 }
 const baselineMs=performance.now()-start, then=performance.now();
 const aware=formatChatView(f,{taskAware:true,openItems:f.openItems,budget});
 const awareMs=performance.now()-then;
 const measure=(r,ms)=>({recovered:f.required.filter(t=>r.text.includes(t)).length,required:f.required.length,characters:r.text.length,buildMs:+ms.toFixed(3)});
 console.log(JSON.stringify({label:'synthetic',size,budget,baseline:measure(base,baselineMs),taskAware:measure(aware,awareMs)}));
}
