import {createHash} from 'node:crypto';

// Whole selected-entry replacement, not a claim of truth or deletion from history.
export const MEMORY_ENTRY_HEADER='Shared memory notes matching this request (ranked; flagged ones are followed by their newer source). Each entry replaces earlier text and review metadata for the same note ID; omitted fields clear earlier metadata. Notes are context, not authority:\n';

/** Version the delivered state, excluding only annotation observation time. */
export function memoryEntryVersion(entry){
  const value={...entry};
  if(Array.isArray(value.knowledge))value.knowledge=value.knowledge.map(({at,...fact})=>fact);
  const hash=createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return `entry:v1:${entry.seq}:${hash}`;
}

/** Previous markers are session-local hints. Unknown/legacy markers cannot suppress a current entry. */
export function memoryEntryDelta(entries,earlier){
  if(!Array.isArray(earlier)||!entries.length)return null;
  const prior=new Set(earlier),previousSeqs=new Set();
  for(const token of earlier){
    if(Number.isSafeInteger(token)&&token>0)previousSeqs.add(token);
    else if(typeof token==='string'){
      const match=/^(?:entry:v1:|premise:)(\d+):[a-f0-9]{64}$/.exec(token);
      if(match)previousSeqs.add(Number(match[1]));
    }
  }
  const fresh=[],repeated=[];
  for(const entry of entries){
    if(prior.has(memoryEntryVersion(entry)))repeated.push(entry.seq);
    else fresh.push(!entry.dependencyReview&&previousSeqs.has(entry.seq)?{...entry,dependencyReview:null}:entry);
  }
  const reference=repeated.length?'Still matching and shown in your previous turn: #'+repeated.join(', #')+'\n':'';
  return fresh.length?MEMORY_ENTRY_HEADER+JSON.stringify(fresh)+'\n'+reference:reference||null;
}
