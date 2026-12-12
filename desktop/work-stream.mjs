import {toolActivityState,toolActivityTitle} from './activity-visibility.mjs';
import {nativeActivityText} from './provider-activity.mjs';

const text=(value,limit=600)=>nativeActivityText(value,limit).trim();
// R&D's machine-readable records belong in its ledger, not in the live display.
// Remove an unfinished block too, so streamed JSON never flashes on screen.
export function workProse(value,limit=3200){
  return text(value,12000).replace(/\[(RND_[A-Z_]+)\][\s\S]*?(?:\[\/\1\]|$)/g,'').trim().slice(-limit);
}
const at=row=>row.updatedAt||row.endedAt||row.startedAt||null;

const displayLabel = value => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
  : '';
const displayReference = value => typeof value === 'string' ? value : null;

/** Select the research status needed by the live work displays at the IPC boundary. */
export function researchWorkSnapshot({programs = [], activeProgramId, busy} = {}) {
  const program = programs.find(item => item.id === activeProgramId)
    || programs.find(item => item.enabled) || programs[0];
  const running = !!program && busy === true && activeProgramId === program.id;
  const task = program?.tasks?.find(item => item.id === program.currentTaskId);
  const latest = program?.steps?.at(-1);
  const nextTask = latest?.retrospective
    ? 'Reviewing the research workflow'
    : 'Scouting the next opportunity';
  const finished = (program?.tasks || []).filter(item =>
    item.status === 'done' && item.title !== 'Work recorded before task tracking');
  return {
    running,
    program: program ? {
      id: displayReference(program.id),
      conversationId: displayReference(program.conversationId),
      name: displayLabel(program.name),
      enabled: program.enabled === true,
      status: running ? 'running' : displayLabel(program.status) || 'paused',
      reason: displayLabel(program.reason),
      task: displayLabel(task?.title) || (running ? nextTask : ''),
    } : null,
    completed: finished.length,
    sources: program?.research?.length || 0,
    files: program?.adoption?.files?.length ?? null,
    recent: finished.slice(-3).reverse().map(item => ({
      title: displayLabel(item.title), at: displayReference(item.lastAt),
    })),
    usage: latest?.usageBefore?.windows
      ?.filter(item =>
        Number.isFinite(item.remainingPercent) && Number.isFinite(item.reservePercent))
      .map(item => ({
        label: displayLabel(item.label),
        remaining: item.remainingPercent,
        reserve: item.reservePercent,
      })) || [],
    snapshotAt: displayReference(latest?.startedAt) || null,
  };
}

/** The owner's bounded work display. No prompts or raw tool input/output.
 * Reasoning text stays omitted unless the local owner view opts in explicitly. */
export function workSnapshot(chat,{running=false,includeThinking=false}={}){
  if(!chat||chat.private===true)return {id:null,running:false,messages:[]};
  const replies=[];
  const scanLimit=includeThinking?120:80,rowLimit=includeThinking?80:50;
  for(let index=(chat.messages?.length||0)-1;index>=0&&replies.length<2;index--){
    const message=chat.messages[index];if(message?.role!=='assistant')continue;
    const messageId=text(message.id||message.startedAt||`reply-${index}`,160);
    const rows=[];
    for(const [i,step] of (message.activity||[]).slice(-scanLimit).entries()){
      if(!step||step.hidden)continue;
      const base={id:text(step.id||`row-${i}`,200),at:at(step),...(includeThinking&&step.startedAt?{startedAt:step.startedAt}:{}),...(includeThinking&&step.endedAt?{endedAt:step.endedAt}:{})};
      if(step.kind==='tool')rows.push({...base,kind:'tool',category:text(step.category,24),status:toolActivityState(step),label:text(toolActivityTitle(step),180),target:text(step.target,300)});
      else if(['note','status'].includes(step.kind)){
        const prose=workProse(step.text,1600);if(prose)rows.push({...base,kind:step.kind,status:text(step.status,24),text:prose});
      }else if(step.kind==='native'&&step.native?.kind==='plan'){
        const plan=step.native.steps?.find(item=>item.status==='inProgress');
        const planSteps=includeThinking&&Array.isArray(step.native.steps)?step.native.steps.slice(0,12).map(item=>({text:text(item.text,200),status:text(item.status,24)})).filter(item=>item.text):undefined;
        if(plan?.text||planSteps?.length)rows.push({...base,kind:'plan',status:plan?.text?'running':'recorded',label:text(plan?.text||step.native.explanation||'Plan',300),...(planSteps?{planSteps}:{})});
      }else if(step.kind==='thinking'){
        if(includeThinking){
          const prose=workProse(step.text,4000);
          if(prose||step.status==='running')rows.push({...base,kind:'thinking',status:text(step.status,24)||'done',...(prose?{text:prose}:{label:'Working through the next step'})});
        }else if(step.status==='running'){
          // A thinking indicator may be shown, but never the underlying text.
          rows.push({...base,kind:'thinking',status:'running',label:'Working through the next step'});
        }
      }
    }
    replies.unshift({id:messageId,startedAt:message.startedAt||null,finishedAt:message.finishedAt||null,error:!!message.error,content:workProse(message.content),rows:rows.slice(-rowLimit)});
  }
  return {id:chat.id||null,title:text(chat.title,120),running:running===true,messages:replies};
}

/** Rows from several sources. Each row keeps its task (lane, title); a finished reply ends with one 'done' row carrying its duration. */
export function workStreamRows(sources,{limit=60}={}){
  const rows=[];
  for(const source of sources){
    const lane=source.id,title=text(source.title||source.snapshot?.title||source.label,120);
    for(const [i,message] of (source.snapshot?.messages||[]).entries()){
      const live=source.snapshot.running&&i===source.snapshot.messages.length-1,task={source:source.label,lane,title};
      for(const row of message.rows||[])rows.push({...row,...task,id:`${source.id}:${message.id}:${row.id}`,live:live&&row.status==='running',status:!live&&row.status==='running'?'recorded':row.status,at:row.at||message.startedAt});
      if(message.content)rows.push({...task,id:`${source.id}:${message.id}:text`,kind:'note',text:message.content,status:message.error?'error':live?'running':'recorded',live,at:message.finishedAt||message.rows.at(-1)?.at||message.startedAt});
      const ended=Date.parse(message.finishedAt);
      if(!live&&Number.isFinite(ended)){
        const began=Date.parse(message.startedAt),took=Number.isFinite(began)&&ended>=began?ended-began:null;
        rows.push({...task,id:`${source.id}:${message.id}:done`,kind:'done',status:message.error?'error':'done',live:false,label:message.error?'Stopped with a problem':'Done',took,at:message.finishedAt});
      }
    }
  }
  // Stable sort: a reply's closing note stays ahead of its 'done' row at the same instant.
  return rows.sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0)).slice(-limit);
}
