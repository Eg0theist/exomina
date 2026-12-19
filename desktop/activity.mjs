import {createHash, randomUUID} from 'node:crypto';
import {describeTool} from './describe.mjs';
import {mergeHelperActivity} from './helper-activity.mjs';
import {extractNextPrompt} from './next-prompt.mjs';
import {findTextQuestions} from './text-questions.mjs';

const MAX_STEPS=400,MAX_TOTAL_STEPS=2000,MIN_RECENT_TOOLS=80,MAX_THINKING=40000,MAX_OUTPUT=4000,MAX_NOTE=20000,MAX_SAVED=400000;
const PROTECTED_STEP_KINDS=new Set(['thinking','note','followup','question','brief','status','reroute']);
const MAX_NATIVE = 200_000;
const clip=(value,limit)=>{const text=String(value??'');return text.length>limit?text.slice(0,limit)+'…':text;};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
// Avoid comparing clipped command previews or display labels. Missing arguments
// provide no operation identity, so they never establish a later recovery.
const operationKey=(name,input,context)=>name&&input&&typeof input==='object'&&Object.keys(input).length?createHash('sha256').update(String(name)+'\0'+JSON.stringify(canonical(input))+'\0'+JSON.stringify(canonical(context))).digest('hex'):undefined;

function compactSavedActivity(steps) {
  // For a nonempty array, one opening bracket plus each row and its separator
  // (comma or closing bracket) gives the length without joining the rows.
  let size = 1;
  for (const step of steps) {
    size += JSON.stringify(step).length + 1;
    if (size > MAX_SAVED) {
      break;
    }
  }
  if (size <= MAX_SAVED) {
    return;
  }

  size = 1;
  const lengths = [];
  const questionNotes = new Set();
  for (const step of steps) {
    delete step.input;
    delete step.output;
    // A recovered question is addressed by its original note and text offset.
    const {text} = step;
    const mayHaveQuestion = step.kind === 'note' && text?.includes('?');
    if (mayHaveQuestion && findTextQuestions(text).length) {
      questionNotes.add(step);
    } else if (text?.length > 4_000) {
      const preview = clip(text, 4_000);
      // A cutoff can make a longer list look like a valid set of choices.
      step.text = mayHaveQuestion && findTextQuestions(preview).length
        ? savedPreview(text, 4_000)
        : preview;
    }
    const length = JSON.stringify(step).length;
    lengths.push(length);
    size += length + 1;
  }

  for (const [index, step] of steps.entries()) {
    if (size <= MAX_SAVED) {
      return;
    }
    const {helper} = step;
    if (!helper || helper.omitted) {
      continue;
    }
    step.helper = {provider: helper.provider, type: helper.type, omitted: true};
    const saved = JSON.stringify(helper).length - JSON.stringify(step.helper).length;
    lengths[index] -= saved;
    size -= saved;
  }

  // Keep the most recent full details. Older rows still carry their timing,
  // identity, permission decision and outcome after their prose is shortened.
  // When clearing text completely (limit = 0), clear thinking/tool details before
  // dropping user-facing progress note text.
  const passes = [
    {limit: 256, kinds: new Set(['thinking', 'note']), includeDetail: true},
    {limit: 0, kinds: new Set(['thinking']), includeDetail: true},
    {limit: 0, kinds: new Set(['note']), includeDetail: false},
  ];
  for (const {limit, kinds, includeDetail} of passes) {
    for (const [index, step] of steps.entries()) {
      if (size <= MAX_SAVED) {
        return;
      }
      const {text, detail, kind} = step;
      let changed = false;
      if (kinds.has(kind) && !questionNotes.has(step) &&
          typeof text === 'string' && (!limit || text.length > limit)) {
        step.text = limit ? savedPreview(text, limit) : undefined;
        changed = true;
      }
      if (includeDetail && typeof detail === 'string' && (!limit || detail.length > limit)) {
        step.detail = limit ? savedPreview(detail, limit) : undefined;
        changed = true;
      }
      if (changed) {
        const length = JSON.stringify(step).length;
        size -= lengths[index] - length;
        lengths[index] = length;
      }
    }
  }
}

function savedPreview(text, limit) {
  // A note preview is one line, so shortening it cannot create a choice list.
  const [line] = text.slice(0, limit).split('\n', 1);
  return line.replace(/\r$|[\uD800-\uDBFF]$/, '') + '…';
}

/** Builds a reply's work timeline from provider events and keeps the final answer
 * separate. Text written before a tool call is narration ("note"), not the answer:
 * only text after the last tool call stays in message.content. Steps are stored on
 * the message (persisted with the chat) and mirrored to the renderer as
 * chat.activity / chat.segment events.
 */
export class RunActivity {
  constructor(message,{conversationId,emit,now=()=>Date.now()}){
    Object.assign(this,{message,conversationId,emit,now});
    message.activity=Array.isArray(message.activity)?message.activity:[];
    message.startedAt??=new Date(now()).toISOString();
    this.block=null;
    // Length of answer text sealed by a host continuation; cut() never moves it.
    this.kept=0;this.sealed=false;this.lastNote=null;
  }
  get steps(){return this.message.activity;}
  stamp(){return new Date(this.now()).toISOString();}
  send(step,extra={}){const {text,...meta}=step;this.emit({type:'chat.activity',conversationId:this.conversationId,step:extra.append!==undefined?meta:step,...extra});}
  #trimRoutine(){
    if(this.steps.length<MAX_STEPS)return;
    // Prefer evicting old finished routine tool calls once above the reserved
    // recent-tool window, so both recent tool history and progress/CoT/follow-ups
    // survive long multi-hour runs and mid-turn handoffs.
    let finishedTools=0;
    for(const item of this.steps)if(item.kind==='tool'&&item.status!=='running')finishedTools++;
    let index=-1;
    if(finishedTools>MIN_RECENT_TOOLS){
      index=this.steps.findIndex(item=>item.kind==='tool'&&item.status==='done'&&item.outcomeConfirmed!==false);
      if(index<0)index=this.steps.findIndex(item=>item.kind==='tool'&&item.status!=='running');
    }
    if(index<0){
      const latestNative=new Map();
      for(let i=this.steps.length-1;i>=0;i--){
        const k=this.steps[i]?.native?.kind;
        if(this.steps[i]?.kind==='native'&&k&&!latestNative.has(k))latestNative.set(k,i);
      }
      index=this.steps.findIndex((item,i)=>item.kind==='native'&&item.status!=='running'&&latestNative.get(item.native?.kind)!==i);
    }
    if(index>=0){this.steps.splice(index,1);return;}
    if(this.steps.length<MAX_TOTAL_STEPS)return;
    // At the hard cap, preserve the recent-tool window ahead of ancient CoT.
    index=this.steps.findIndex(item=>!PROTECTED_STEP_KINDS.has(item.kind)&&item.kind!=='tool'&&item.status!=='running');
    if(index<0)index=this.steps.findIndex(item=>item.kind==='thinking'&&item.status!=='running');
    if(index<0)index=this.steps.findIndex(item=>['note','brief','status'].includes(item.kind)&&item.status!=='running'&&!(item.kind==='note'&&item.text?.includes('?')&&findTextQuestions(item.text).length));
    if(index<0)index=this.steps.findIndex(item=>item.kind==='tool'&&item.status!=='running');
    if(index>=0)this.steps.splice(index,1);
  }
  add(step){
    this.#trimRoutine();
    this.steps.push(step);this.send(step);return step;
  }
  find(id){return id?this.steps.find(step=>step.id===id):null;}
  /** Helper cards belong to the originating assistant message, including late
   * lifecycle receipts. They are separate from the parent's answer text.
   */
  helper(value){
    const result=mergeHelperActivity(this.message.helpers,value);
    this.message.helpers=result.helpers;
    if(result.omitted)this.message.helpersOmitted=(this.message.helpersOmitted||0)+result.omitted;
    const helper=result.helpers.find(item=>item.id===value?.id);if(!helper)return;
    this.emit({type:'chat.helper',conversationId:this.conversationId,messageId:this.message.id,helper,helpersOmitted:this.message.helpersOmitted||0});return helper;
  }
  #nativeLengths = new WeakMap();

  #nativeLength(snapshot) {
    let length = this.#nativeLengths.get(snapshot);
    if (length === undefined) {
      length = JSON.stringify(snapshot).length;
      if (typeof snapshot === 'object') {
        this.#nativeLengths.set(snapshot, length);
      }
    }
    return length;
  }

  /** Replaces native turn snapshots without splitting answer text or ending
   * reasoning. A plan notification is a snapshot, not proof its tasks finished.
   */
  native(data) {
    if (!data || !['plan', 'diff', 'usage', 'reroute'].includes(data.kind)) {
      return;
    }
    const reroute = data.kind === 'reroute';
    const suffix = reroute ? `:${data.fromModel}:${data.toModel}` : '';
    const id = `native:${data.threadId}:${data.turnId}:${data.kind}${suffix}`;
    const title = data.kind === 'plan' ? 'Task plan'
      : data.kind === 'diff' ? 'File changes'
      : data.kind === 'usage' ? 'Tokens and context'
      : `Model changed to ${data.toModel}`;
    let step = this.find(id);
    if (step) {
      step.native = data;
      step.title = title;
      step.updatedAt = this.stamp();
      this.send(step);
    } else {
      step = this.add({
        id, kind: reroute ? 'reroute' : 'native', title, native: data,
        status: 'done', startedAt: this.stamp(), updatedAt: this.stamp(),
        endedAt: this.stamp(),
      });
    }
    // Recheck incoming details. Retained snapshots keep their size until replaced.
    // Count only details still in the timeline after any row eviction.
    this.#nativeLengths.delete(data);
    let size = this.steps.reduce((sum, {native}) => {
      return native ? sum + this.#nativeLength(native) : sum;
    }, 0);
    if (size <= MAX_NATIVE) {
      return step;
    }
    for (const previous of this.steps) {
      if (previous === step || !previous.native || previous.native.omitted) {
        continue;
      }
      const before = this.#nativeLength(previous.native);
      const {kind, threadId, turnId} = previous.native;
      previous.native = {kind, threadId, turnId, omitted: true};
      size += this.#nativeLength(previous.native) - before;
      this.send(previous);
      if (size <= MAX_NATIVE) {
        break;
      }
    }
    return step;
  }
  /** Ends any open thinking block; something else is happening now. */
  settleThinking(except){for(const step of this.steps)if(step.kind==='thinking'&&step.status==='running'&&step.id!==except){step.status='done';step.endedAt=this.stamp();this.send(step);}}

  /** Answer text. A new text block after another one gets a paragraph break, so
   * consecutive blocks never run together ("…theme code.The composer…"). */
  delta(text,block){
    if(!text)return '';
    this.settleThinking();
    let value=text;
    const fresh=block&&this.block&&block!==this.block||this.kept&&this.message.content.length===this.kept;
    if (fresh) {
      const previous = this.message.content;
      if (previous && !previous.includes('\n', previous.trimEnd().length)) {
        value = '\n\n' + value.trimStart();
      }
    }
    if(block)this.block=block;
    this.message.content+=value;return value;
  }
  /** Moves narration written so far into the timeline. A sealed answer stays. */
  cut(){
    const text=this.message.content.slice(this.kept).trim();
    if(!text)return;
    const step={id:randomUUID(),kind:'note',text:clip(text,MAX_NOTE),status:'done',startedAt:this.stamp(),endedAt:this.stamp()};
    this.message.content=this.message.content.slice(0,this.kept);this.block=null;
    this.#trimRoutine();
    this.steps.push(step);this.lastNote=step.id;
    this.emit({type:'chat.segment',conversationId:this.conversationId,step,content:this.message.content});
  }
  /** Exomina continues a reply after its answer is finished (accepted follow-ups,
   * the delivery check). That answer stays the reply and the continuation adds to
   * it. Cutting here filed a finished answer under the work notes. */
  seal(){
    // Its suggested next step is what the continuation now does, so it is stale.
    this.message.content=extractNextPrompt(this.message.content).text.replace(/\s+$/,'');
    this.kept=this.message.content.length;this.sealed=true;this.lastNote=null;this.block=null;
  }
  thinking({id,text='',done=false,start=false,late=null}){
    const key=id||'thinking';
    if(late)return this.lateThinking(key,text,late);
    const active=this.steps.findLast(item=>item.kind==='thinking'&&item.status==='running'&&(item.id===key||item.id.startsWith(`${key}:`)));
    let step=active||this.find(key);
    if(!step||step.status!=='running'&&(text||start)){
      if(!text&&!start)return;
      this.cut();this.settleThinking();
      step=this.add({id:step?`${key}:${randomUUID().slice(0,8)}`:key,kind:'thinking',text:'',status:'running',startedAt:this.stamp()});
    }
    if(text&&step.text.length<MAX_THINKING){const append=text.slice(0,MAX_THINKING-step.text.length);step.text+=append;this.send(step,{append});}
    if(done&&step.status==='running'){step.status='done';step.endedAt=this.stamp();this.send(step);}
  }
  /** Thinking a connection reports only once its step is done (Gemini through
   * Antigravity), after that step's text has streamed. Cutting here would file
   * the answer as a work note, so the finished block goes before the step's
   * narration and the tool it precedes, or after the timeline so far. */
  lateThinking(id,text,{before,seconds}={}){
    if(!text||this.find(id))return;
    const endedAt=this.stamp();
    const startedAt=seconds>0?new Date(this.now()-seconds*1000).toISOString():endedAt;
    const step={id,kind:'thinking',text:text.slice(0,MAX_THINKING),status:'done',startedAt,endedAt};
    this.#trimRoutine();
    let at=before?this.steps.findIndex(item=>item.id===before):-1;
    if(at<0){this.steps.push(step);this.send(step);return;}
    if(at>0&&this.steps[at-1].kind==='note')at--;
    const next=this.steps[at];
    this.steps.splice(at,0,step);
    this.send(step,{before:next.id});
  }
  /** Provider tool events: {id?, name, input?, status?, output?, detail?}. */
  tool({id,name,input,status,output,detail,helper,nativeToolUseId,nativeThreadId,executionContext,outcomeConfirmed,observational}){
    const legacyDone=!status&&/^(completed|done)$/i.test(String(detail||''));
    const state=status||(legacyDone?'done':'running');
    // Events without an ID complete the newest running step of the same tool.
    let step=this.find(id)||(!id&&state!=='running'?[...this.steps].reverse().find(item=>item.kind==='tool'&&item.status==='running'&&item.name===name):null);
    if(!step){
      if(state!=='running'&&!name)return;
      this.cut();this.settleThinking();
      const described=describeTool(name,input);
      const note=detail&&!/^(working…|working\.\.\.|completed|done)$/i.test(String(detail))?clip(detail,MAX_OUTPUT):undefined;
      step=this.add({id:id||randomUUID(),kind:'tool',name:String(name||'tool').slice(0,120),category:described.kind,title:described.active,doneTitle:described.done,target:described.target,input:input&&typeof input==='object'?clip(JSON.stringify(input,null,2),MAX_OUTPUT):undefined,operationKey:operationKey(name,input,{provider:this.message.provider||'',executionContext:executionContext||null,nativeThreadId:nativeThreadId||null}),detail:note,...(observational===true?{observational:true}:{}),...(helper?{helper}:{}),...(typeof nativeToolUseId==='string'&&nativeToolUseId.length<=300?{nativeToolUseId}:{}),status:'running',startedAt:this.stamp()});
      if(state==='running')return step;
    }
    if(state!=='running'&&step.status==='running'){step.status=state;step.outcomeConfirmed=state==='done'&&outcomeConfirmed===true;step.endedAt=this.stamp();}
    if(observational===true)step.observational=true;
    if(helper)step.helper={...step.helper,...helper};
    if(output!==undefined&&output!==null&&output!=='')step.output=clip(typeof output==='string'?output:JSON.stringify(output,null,2),MAX_OUTPUT);
    this.send(step);return step;
  }
  /** Records how a permission question was settled, on the step it belongs to. */
  permission(text,{denied=false}={}){
    const step=[...this.steps].reverse().find(item=>item.kind==='tool'&&item.status==='running');
    if(step){step.permission=clip(text,400);if(denied){step.status='denied';step.endedAt=this.stamp();}this.send(step);return;}
    this.cut();
    this.add({id:randomUUID(),kind:'status',text:clip(text,400),status:denied?'denied':'done',startedAt:this.stamp(),endedAt:this.stamp()});
  }
  /** One retry row follows the attempt to its observed outcome. */
  retry({retryId,phase,reason}){
    if(!retryId||!['waiting','started','succeeded','failed','cancelled'].includes(phase))return;
    const id=`retry:${retryId}`,status={waiting:'running',started:'running',succeeded:'done',failed:'error',cancelled:'stopped'}[phase];
    let step=this.find(id);
    if(step&&step.status!=='running')return;
    if(!step){this.cut();this.settleThinking();step=this.add({id,kind:'status',notice:'retry',status,phase,text:clip(reason,400),startedAt:this.stamp()});}
    else Object.assign(step,{phase,status,text:clip(reason,400)});
    if(status!=='running')step.endedAt=this.stamp();
    this.send(step);return step;
  }
  /** Discards unsealed reply text (such as a raw runtime error line before recovery). */
  discardTail(){
    if(this.message.content.length<=this.kept)return false;
    this.message.content=this.message.content.slice(0,this.kept);
    this.block=null;
    return true;
  }
  /** Closes the timeline. The provider's final text wins; narration that turns out
   * to be the last thing written becomes the answer instead of a duplicate note. */
  handoff(text,{discardTail=false}={}){
    this.settleThinking();
    for(const step of this.steps)if(step.status==='running'){step.status='stopped';step.outcomeConfirmed=false;step.endedAt=this.stamp();if(step.notice==='retry')step.text='The reply ended before the retry outcome was confirmed.';this.send(step);}
    if(discardTail&&this.discardTail()){
      const step={id:randomUUID(),kind:'status',notice:'handoff',text:clip(text,400),status:'done',startedAt:this.stamp(),endedAt:this.stamp()};
      this.#trimRoutine();
      this.steps.push(step);
      this.emit({type:'chat.segment',conversationId:this.conversationId,step,content:this.message.content});
      return;
    }
    this.cut();this.add({id:randomUUID(),kind:'status',notice:'handoff',text:clip(text,400),status:'done',startedAt:this.stamp(),endedAt:this.stamp()});this.block=null;
  }
  finish(finalText,{failed=false}={}){
    this.settleThinking();
    for(const step of this.steps)if(step.status==='running'){step.status='stopped';step.outcomeConfirmed=false;step.endedAt=this.stamp();if(step.notice==='retry')step.text='The reply ended before the retry outcome was confirmed.';this.send(step);}
    const answer=typeof finalText==='string'?finalText.trim():'';
    // After a seal, only narration from the continuation may become its answer.
    const index=this.sealed?this.steps.findIndex(step=>step.id===this.lastNote):this.steps.findLastIndex(step=>step.kind==='note'),last=this.steps[index];
    const kept=this.message.content.slice(0,this.kept);
    let tail=this.message.content.slice(this.kept);
    const lastText=typeof last?.text==='string'?last.text:'';
    if(!tail.trim()&&last&&lastText&&(!answer||lastText.trim()===answer||extractNextPrompt(lastText).text.trim()===answer)){this.steps.splice(index,1);tail=answer?finalText:lastText;}
    else if(answer)tail=finalText;
    // The final text is only the continuation's; repeating the sealed answer adds nothing.
    if(kept&&tail.trim()===kept.trim())tail='';
    this.message.content=kept&&tail.trim()?kept+'\n\n'+tail.replace(/^\s+/,''):kept||tail;
    this.message.finishedAt=this.stamp();
    if (!this.steps.length) {
      delete this.message.activity;
    } else {
      compactSavedActivity(this.steps);
    }
  }
}
