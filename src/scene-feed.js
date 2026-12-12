// What the scene feed shows about tasks: which lane each row belongs to, the
// task strip above the stream, and how long things took. No drawing here.
const workStamp=row=>Date.parse(row?.at);

// Lane hues are turns of the theme's own accent, so every theme keeps its palette.
export const LANE_TURNS=[0,62,-62,124,-124,180];
export const RECENT_DONE_MS=180000;

// Other chats stay watched this long after they finish, so their last reply and completion arrive.
export const SETTLE_MS=120000,MAX_OTHERS=6;
/** Which other chats to watch: running ones first, then recently finished ones until they settle. */
export function watchedChats(previous,running,now,{exclude=[],settle=SETTLE_MS,max=MAX_OTHERS}={}){
  const skip=new Set(exclude.filter(Boolean)),next=new Map();
  for(const chat of running||[])if(chat?.id&&!skip.has(chat.id))next.set(chat.id,{id:chat.id,title:chat.title||'',startedAt:chat.startedAt||null,until:Infinity});
  for(const [id,chat] of previous||[])if(!next.has(id)&&!skip.has(id)){const until=chat.until===Infinity?now+settle:chat.until;if(until>now)next.set(id,{...chat,until});}
  return new Map([...next].slice(0,max));
}

export function duration(ms){
  if(!Number.isFinite(ms)||ms<0)return '';
  const s=Math.round(ms/1000);
  if(s<60)return `${s}s`;
  if(s<3600)return `${Math.floor(s/60)}m ${String(s%60).padStart(2,'0')}s`;
  return `${Math.floor(s/3600)}h ${String(Math.floor(s%3600/60)).padStart(2,'0')}m`;
}

/** A lane index per task that never changes while the task is in view; a new task takes the lowest free index. */
export function laneIndex(tasks,rows,previous=new Map()){
  const ids=[...new Set([...(tasks||[]).map(task=>task.id),...(rows||[]).map(row=>row.lane)].filter(Boolean))];
  const lanes=new Map();
  for(const id of ids)if(previous.has(id))lanes.set(id,previous.get(id));
  const used=new Set(lanes.values());
  for(const id of ids)if(!lanes.has(id)){let index=0;while(used.has(index))index++;lanes.set(id,index);used.add(index);}
  return lanes;
}

/** Running tasks, then tasks that finished in the last few minutes and are not running again. */
export function taskStrip(tasks,rows,now,{recent=RECENT_DONE_MS}={}){
  const running=(tasks||[]).map(task=>({...task,state:'running'}));
  const ids=new Set(running.map(task=>task.id)),done=new Map();
  for(const row of rows||[]){
    if(row.kind!=='done'||ids.has(row.lane))continue;
    const at=workStamp(row);if(!(now-at<recent))continue;
    done.set(row.lane,{id:row.lane,title:row.title||row.source||'Task',kind:row.source==='R&D'?'research':'chat',state:row.status==='error'?'failed':'done',took:row.took,at});
  }
  return [...running,...[...done.values()].sort((a,b)=>b.at-a.at)];
}

/** The newest completion if it is fresh enough to announce. */
export function latestCompletion(rows,now,window=9000){
  for(let i=(rows?.length||0)-1;i>=0;i--){const row=rows[i];if(row.kind==='done'){const at=workStamp(row);return now-at<window&&now-at>=-1000?row:null;}}
  return null;
}

/** Rows with a lane caption wherever the task changes, but only when more than one task is in view. */
export function withLaneMarks(rows){
  const many=new Set(rows.map(row=>row.lane)).size>1,out=[];let last;
  for(const row of rows){
    if(many&&row.lane!==last)out.push({mark:true,id:'mark:'+row.id,lane:row.lane,title:row.title||row.source});
    out.push(row);last=row.lane;
  }
  return out;
}

// What kind of step a row is, for its icon and its mark in a task's trace. Tool rows carry
// a category from the host; older rows without one fall back to their label.
export function rowCategory(row){
  if(!row)return 'tool';
  if(row.kind!=='tool')return row.kind||'note';
  if(row.category)return row.category;
  const label=String(row.label||'').toLowerCase();
  if(/command|terminal|shell|powershell/.test(label))return 'execute';
  if(/search/.test(label))return 'search';
  if(/page|website|browser|\bweb\b|url/.test(label))return 'web';
  if(/edit|wrote|writ|chang|creat|delet|mov/.test(label))return 'write';
  if(/read|open|file|list/.test(label))return 'read';
  if(/helper|worker|delegat|consult/.test(label))return 'agent';
  if(/memory|recall/.test(label))return 'memory';
  return 'tool';
}

/** Consecutive rows of one task, kept together as a block in the stream. */
export function laneGroups(rows){
  const groups=[];
  for(const row of rows||[]){
    const last=groups.at(-1);
    if(last&&last.lane===row.lane){last.rows.push(row);last.to=row.at;}
    else groups.push({id:'group:'+row.id,lane:row.lane,title:row.title||row.source||'',rows:[row],from:row.at,to:row.at});
  }
  return groups;
}

/** One task at a glance: what it is doing now, how many steps it took, and its recent steps. */
export function laneDigest(rows,lane,{trace=16}={}){
  const own=(rows||[]).filter(row=>row.lane===lane&&row.kind!=='done');
  // A running step says more about the moment than the reply text streaming alongside it.
  const backwards=[...own].reverse(),now=backwards.find(row=>row.live&&row.kind!=='note')||backwards.find(row=>row.live)||own.at(-1)||null;
  return {now,steps:own.filter(row=>row.kind==='tool').length,trace:own.slice(-trace).map(row=>({id:row.id,cat:rowCategory(row),status:row.status,live:row.live===true}))};
}
