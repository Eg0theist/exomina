import {setImmediate as nextTurn} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {literalSearchExpression,messageTextSteps} from './chat-search.mjs';
import {questionAnswerDisplaySteps} from './question-answer-display.mjs';

export const SEARCH_WINDOW_CHARACTERS=32768;
const literal=value=>String(value||'').trim().slice(0,1000);
const low=unit=>unit>=0xDC00&&unit<=0xDFFF;
const high=unit=>unit>=0xD800&&unit<=0xDBFF;

/** Earliest literal /iu match, with original UTF-16 offsets. Each regex sees
 * one bounded window. The existing query cap bounds the overlap too. Simple
 * Unicode case folding matches one code point at a time: twice the query's
 * UTF-16 length covers its maximum possible matched width. Neither window edge
 * splits a surrogate pair, including for a query with an unpaired surrogate.
 */
export function* firstTextMatchSteps(text, query) {
  const needle = literal(query);
  if (!needle) {
    return null;
  }
  return yield* firstMatchInWindows(text, literalSearchExpression(needle), needle.length);
}

function* firstMatchInWindows(text, pattern, needleLength) {
  if (typeof text !== 'string') {
    return null;
  }
  const overlap = 2 * needleLength + 2;
  for (let start = 0; start < text.length;) {
    let coreEnd = Math.min(text.length, start + SEARCH_WINDOW_CHARACTERS);
    if (coreEnd < text.length &&
        high(text.charCodeAt(coreEnd - 1)) && low(text.charCodeAt(coreEnd))) {
      coreEnd++;
    }
    let end = Math.min(text.length, coreEnd + overlap);
    if (end < text.length && high(text.charCodeAt(end - 1)) && low(text.charCodeAt(end))) {
      end++;
    }
    pattern.lastIndex = 0;
    const match = pattern.exec(text.slice(start, end));
    yield end - start;
    if (match) {
      return {start: start + match.index, end: start + match.index + match[0].length};
    }
    if (end === text.length) {
      break;
    }
    start = coreEnd;
  }
  return null;
}

function snippet(text,start,end){
  let from=Math.max(0,start-50),to=Math.min(text.length,Math.max(end,start+120));
  if(from&&low(text.charCodeAt(from)))from--;
  if(to<text.length&&high(text.charCodeAt(to-1)))to++;
  return (from?'…':'')+text.slice(from,to).replace(/\s+/g,' ')+(to<text.length?'…':'');
}

/** Resumable stable-input scan. Every structural visit, projection proof and
 * regex window emits a work checkpoint, including inputs with no visible text.
 * This is not a snapshot or a mutable-library/caller ownership boundary.
 */
export function* librarySearchSteps(conversations,{query='',scope='active',limit=20,savedOnly=false}={}){
  // The library path trims again after applying the query length cap.
  const needle = literal(literal(query));
  const results = [];
  results.truncated = false;
  if (!needle) {
    return results;
  }
  const pattern = literalSearchExpression(needle);
  const bound=Math.max(1,Math.min(100,Number(limit)||20));
  for(const chat of Array.isArray(conversations)?conversations:[]){
    yield 0;
    if(!chat||(savedOnly&&chat.private===true)||(scope==='archived'?!chat.archived:scope!=='all'&&chat.archived))continue;
    const titleMatch = yield* firstMatchInWindows(chat.title, pattern, needle.length);
    let messageIndex=null,preview='',hit=null,index=0;
    // Title hits need no history traversal. Content hits preserve the same
    // presentation-only projection and visible message indices as chat search.
    if(!titleMatch){
      const messages=Array.isArray(chat.messages)?chat.messages:[];
      for(const step of questionAnswerDisplaySteps(messages)){
        if(typeof step==='number'){yield step;continue;}
        yield 0;
        const {message}=step;
        if(!message||message.role==='system')continue;
        for(const segment of messageTextSteps(message)){
          if(typeof segment==='number'){yield segment;continue;}
          const found = yield* firstMatchInWindows(segment.text, pattern, needle.length);
          if(found){messageIndex=index;hit={...found,...(segment.source?{source:segment.source}:{})};preview=snippet(segment.text,found.start,found.end);break;}
        }
        if(hit)break;
        index++;
      }
    }
    if(!titleMatch&&messageIndex===null)continue;
    if(results.length>=bound){results.truncated=true;break;}
    results.push({chat,messageIndex,snippet:preview||'Matches the chat title',titleMatch:!!titleMatch,...(hit||{})});
  }
  return results;
}

/** Allow timers, IPC and provider callbacks between bounded batches. Aborting
 * stops this scan only. Caller identity and mutation ownership belong to the
 * service that supplies stable input; do not wire a mutable store directly.
 */
export async function searchChatsCooperatively(conversations,options={},
  {signal,maxCharacters=262144,maxSteps=1024,maxMs=4,yieldTurn=nextTurn,now=()=>performance.now()}={}){
  if(!Number.isSafeInteger(maxCharacters)||maxCharacters<1||!Number.isSafeInteger(maxSteps)||maxSteps<1||!Number.isFinite(maxMs)||maxMs<=0)
    throw new RangeError('Search slice budgets must be positive finite values.');
  const scan=librarySearchSteps(conversations,options);
  let characters=0,steps=0,started=now();
  try{
    for(;;){
      signal?.throwIfAborted();
      const step=scan.next();
      if(step.done)return step.value;
      characters+=step.value;steps++;
      if(characters>=maxCharacters||steps>=maxSteps||now()-started>=maxMs){
        await yieldTurn();
        signal?.throwIfAborted();
        characters=0;steps=0;started=now();
      }
    }
  }finally{scan.return();}
}
