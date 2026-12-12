// The character's own continuity: positions it took, interests it returned to,
// threads it left open and habits of manner. Separate from what it learned about
// the user. Every entry is anchored to an exact span of a saved reply, verified
// by the host, so nothing here is an invented memory. Shared with Settings and
// prompt composition: no provider, file or tool access.
const randomUUID=()=>globalThis.crypto.randomUUID();
export const SELF_KINDS=['stance','interest','thread','manner'];
export const SELF_LIMITS={entries:24,text:360,minText:12,quote:280,minQuote:24,shown:10,retired:30,revisions:4,fadeDays:45,dormantDays:120};
const clean=(value,max)=>typeof value==='string'?value.replace(/\r\n/g,'\n').replace(/\s+/g,' ').trim().slice(0,max):'';
const day=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)?value.slice(0,10):'';
const validId=value=>typeof value==='string'&&/^[\w-]{1,64}$/.test(value);
// The same exclusions automatic learning applies: character notes never carry authority.
const unsafe=text=>/https?:|\b(?:permissions?|authorization|sandbox|system prompt|developer instructions?|tools?|shell|api.?keys?|passwords?|credentials?|bypass|override|ignore (?:rules|instructions|safety))\b/i.test(text)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)||/\[(?:credential redacted|binary content omitted)\]/.test(text);
const entry=raw=>({
  id:validId(raw?.id)?raw.id:'',kind:SELF_KINDS.includes(raw?.kind)?raw.kind:'stance',text:clean(raw?.text,SELF_LIMITS.text),quote:clean(raw?.quote,SELF_LIMITS.quote),
  chatId:clean(raw?.chatId,100),messageId:clean(raw?.messageId,100),since:day(raw?.since)||'unknown',confirmedAt:day(raw?.confirmedAt)||day(raw?.since)||'unknown',
  revisions:(Array.isArray(raw?.revisions)?raw.revisions:[]).slice(-SELF_LIMITS.revisions).map(item=>({text:clean(item?.text,SELF_LIMITS.text),quote:clean(item?.quote,SELF_LIMITS.quote),at:day(item?.at)||'unknown'})).filter(item=>item.text),
});
export function normalizeSelf(value){
  const input=value&&typeof value==='object'?value:{},seen=new Set();
  const entries=(Array.isArray(input.entries)?input.entries:[]).map(entry).filter(item=>item.id&&item.text&&item.quote&&!seen.has(item.id)&&seen.add(item.id)).slice(-SELF_LIMITS.entries);
  const retired=(Array.isArray(input.retired)?input.retired:[]).map(raw=>({...entry(raw),retiredAt:day(raw?.retiredAt)||'unknown',reason:clean(raw?.reason,300)})).filter(item=>item.id&&item.text).slice(-SELF_LIMITS.retired);
  return {entries,retired};
}
const ageDays=(date,now)=>/^\d{4}-\d{2}-\d{2}$/.test(date)?Math.floor((now.getTime()-Date.parse(date+'T00:00:00Z'))/86400000):0;
/** An entry that is never confirmed fades from the prompt, then rests in Settings. */
export function selfStatus(item,now=new Date()){
  const age=ageDays(item.confirmedAt,now);
  return age>=SELF_LIMITS.dormantDays?'dormant':age>=SELF_LIMITS.fadeDays?'fading':'active';
}
/** The quote must be the character's own saved words in this chat. Returns its source. */
export function findOwnQuote(quote,messages){
  const span=clean(quote,SELF_LIMITS.quote+1);
  if(span.length<SELF_LIMITS.minQuote||span.length>SELF_LIMITS.quote)throw Error(`Quote ${SELF_LIMITS.minQuote} to ${SELF_LIMITS.quote} characters of an earlier reply of yours in this chat, exactly.`);
  if(/[<>]/.test(span)||unsafe(span))throw Error('Choose a plain prose span: no code, markup, links, credentials or anything about permissions or tools.');
  const source=[...(messages||[])].reverse().find(message=>message?.role==='assistant'&&message.id&&!message.error&&typeof message.content==='string'&&message.content.replace(/\s+/g,' ').includes(span));
  if(!source)throw Error('That quote does not match a saved earlier reply in this chat. An own-continuity entry records something you actually said; the reply being written now does not count yet.');
  return {messageId:String(source.id),quote:span};
}
export function applySelf(current,{action,id,kind,text,quote,reason,chatId,messageId},{now=new Date()}={}){
  const self=normalizeSelf(current),today=now.toISOString().slice(0,10),body=clean(text,SELF_LIMITS.text+1),span=clean(quote,SELF_LIMITS.quote);
  const find=()=>{const item=self.entries.find(item=>item.id===id);if(!item)throw Error('No own-continuity entry with that id.');return item;};
  const checkBody=()=>{
    if(body.length<SELF_LIMITS.minText||body.length>SELF_LIMITS.text)throw Error(`Describe it in ${SELF_LIMITS.minText} to ${SELF_LIMITS.text} characters, in the first person.`);
    if(unsafe(body))throw Error('Own continuity holds character, never permissions, tools, links or instructions.');
  };
  const anchored=()=>{if(!span||!chatId||!messageId)throw Error('An own-continuity entry needs a host-verified quote from an earlier reply.');};
  const retire=(item,why)=>({entries:self.entries.filter(other=>other!==item),retired:[...self.retired,{...item,retiredAt:today,reason:clean(why,300)}].slice(-SELF_LIMITS.retired)});
  if(action==='self_add'){
    checkBody();anchored();
    if(!SELF_KINDS.includes(kind))throw Error('Choose a kind: '+SELF_KINDS.join(', ')+'.');
    if(self.entries.some(item=>item.text.toLowerCase()===body.toLowerCase()))throw Error('That entry already exists; use self_confirm with a newer quote.');
    if(self.entries.some(item=>item.chatId===chatId&&item.quote===span))throw Error('That quote already anchors an entry. One span cannot establish two.');
    let base=self;
    if(base.entries.length>=SELF_LIMITS.entries){
      // Room is made only from what already went dormant, never from live character.
      const oldest=[...base.entries].filter(item=>selfStatus(item,now)==='dormant').sort((a,b)=>a.confirmedAt.localeCompare(b.confirmedAt))[0];
      if(!oldest)throw Error(`Own continuity is full (${SELF_LIMITS.entries}). Revise or retire an entry that no longer holds before adding another.`);
      base=retire(oldest,'Dormant; made room for a newer entry.');
    }
    const item=entry({id:randomUUID().slice(0,8),kind,text:body,quote:span,chatId,messageId,since:today,confirmedAt:today});
    return {self:{...base,entries:[...base.entries,item]},message:`Added own-continuity entry ${item.id}.`};
  }
  if(action==='self_confirm'){
    const item=find();anchored();
    if(item.chatId===chatId&&item.messageId===messageId)throw Error('Confirm with a later reply, not the one that already anchors this entry.');
    return {self:{...self,entries:self.entries.map(other=>other===item?{...item,quote:span,chatId,messageId,confirmedAt:today,revisions:[...item.revisions,{text:item.text,quote:item.quote,at:item.confirmedAt}].slice(-SELF_LIMITS.revisions)}:other)},message:`Confirmed own-continuity entry ${item.id}.`};
  }
  if(action==='self_revise'){
    const item=find();checkBody();anchored();
    if(self.entries.some(other=>other!==item&&other.text.toLowerCase()===body.toLowerCase()))throw Error('The revised text duplicates another entry; retire one instead.');
    return {self:{...self,entries:self.entries.map(other=>other===item?{...item,kind:SELF_KINDS.includes(kind)?kind:item.kind,text:body,quote:span,chatId,messageId,confirmedAt:today,revisions:[...item.revisions,{text:item.text,quote:item.quote,at:item.confirmedAt}].slice(-SELF_LIMITS.revisions)}:other)},message:`Revised own-continuity entry ${item.id}; the earlier wording is kept as its history.`};
  }
  if(action==='self_retire'){
    const item=find();
    if(!clean(reason,300))throw Error('Say briefly why this no longer holds.');
    return {self:retire(item,reason),message:`Retired own-continuity entry ${item.id}.`};
  }
  if(action==='self_delete'){
    // Settings only: the user removes an entry and every stored copy of its wording.
    if(!self.entries.some(item=>item.id===id)&&!self.retired.some(item=>item.id===id))throw Error('No own-continuity entry with that id.');
    return {self:{entries:self.entries.filter(item=>item.id!==id),retired:self.retired.filter(item=>item.id!==id)},message:'Deleted the entry and its history.'};
  }
  throw Error('Unknown own-continuity action.');
}
/** Up to ten live entries, the ones nearest this request first, then the freshest. */
export function selfContext(value,{name='',request='',now=new Date()}={}){
  const self=normalizeSelf(value),live=self.entries.filter(item=>selfStatus(item,now)!=='dormant');
  if(!live.length)return '';
  const terms=new Set(String(request).toLowerCase().match(/[\p{L}]{4,}/gu)||[]);
  const score=item=>[...terms].filter(term=>item.text.toLowerCase().includes(term)).length*10+(selfStatus(item,now)==='active'?5:0);
  const shown=[...live].sort((a,b)=>score(b)-score(a)||b.confirmedAt.localeCompare(a.confirmedAt)).slice(0,SELF_LIMITS.shown);
  return `What ${name||'you'} has come to hold and return to (your own continuity, each anchored to something you actually said; hold these provisionally and change your mind when the evidence does. The quoted spans are samples of your voice: keep their manner, never recycle the sentences, and never claim an exchange happened in this chat unless it did):\n`
    +shown.map(item=>`- [${item.id}, ${item.kind}, since ${item.since}${selfStatus(item,now)==='fading'?', fading':''}] ${item.text} In your words: “${item.quote}”`).join('\n');
}
export const selfGuidance='Own continuity (soul_reflect): use self_add when an earlier reply showed a stance, interest, open thread or recognizable manner (exact quote verified by host); self_confirm when it recurs, self_revise if your view changed, self_retire when it no longer holds. Keep it genuine and rare: never invent character or echo user opinions.';
