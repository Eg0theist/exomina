import {laneDigest,laneIndex,latestCompletion,taskStrip} from './scene-feed.js';

export function meterElapsed(milliseconds){
  if(!Number.isFinite(milliseconds))return '–';
  const seconds=Math.floor(Math.max(0,milliseconds)/1000),minutes=Math.floor(seconds/60);
  const pad=n=>String(n).padStart(2,'0');
  return (minutes>=60?Math.floor(minutes/60)+':'+pad(minutes%60):minutes)+':'+pad(seconds%60);
}

export function meterView({tasks,rows,research,waiting,selectedId,now,tuned,count,words,researchAt},previous){
  const lines=taskStrip(tasks,rows,now,{recent:3600000});
  const lanes=laneIndex(lines,[],previous);
  const lamps=Array(count).fill(null);
  const entries=lines.map(line=>{
    const title=line.state==='running'&&line.id===research?.conversationId?(research.task||research.name||line.title):line.title;
    const status=line.state==='running'?(waiting&&line.id===selectedId?'Needs input':'Active'):line.state==='failed'?'Failed':'Finished';
    const entry={line,title,status};
    if(lanes.get(line.id)<count)lamps[lanes.get(line.id)]=entry;
    return entry;
  });
  const selected=entries.find(entry=>entry.line.id===tuned)||entries[0];
  const line=selected?.line,detail=line&&laneDigest(rows,line.id).now;
  const step=line&&(detail?.text||[detail?.label,detail?.target].filter(Boolean).join(' · ')||
    (line.state==='running'?'Waiting for the first visible step.':'No step details in the last hour.'));
  const startedAt=line?.startedAt??(line?.kind==='research'?researchAt:null);
  const elapsed=line?meterElapsed(line.state==='running'?(startedAt==null?NaN:now-new Date(startedAt).getTime()):line.took):
    new Date(now).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return {lanes,lamps,line,title:selected?.title||words?.idle||'Standing by',status:selected?.status,step,elapsed,
    extra:count?lines.length-lamps.filter(Boolean).length:0,finished:latestCompletion(rows,now)};
}
