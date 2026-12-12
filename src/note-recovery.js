// Read-only recovery snapshots. A malformed read must never mean “note deleted”.
export function recoveryNote(view,id){
 if(!view||!Array.isArray(view.notes))throw Error('The saved note could not be read. Your draft is unchanged.');
 if(view.notes.some(note=>!note||typeof note.id!=='string'||!note.id))throw Error('The saved notebook is incomplete. Your draft is unchanged.');
 const matches=view.notes.filter(note=>note?.id===id);
 if(matches.length>1)throw Error('The saved note could not be identified. Your draft is unchanged.');
 const note=matches[0];
 if(!note)return null;
 if(typeof note.title!=='string'||typeof note.text!=='string'||typeof note.allowAI!=='boolean'||!Number.isSafeInteger(note.revision)||note.revision<1)throw Error('The saved note is incomplete. Your draft is unchanged.');
 return {...note};
}
export function sameRecoveryNote(left,right){
 if(left===null||right===null)return left===right;
 return !!left&&!!right&&['id','revision','title','text','allowAI'].every(key=>left[key]===right[key]);
}
export function draftMatchesSavedNote(draft,note){
 return !!draft&&!!note&&draft.id===note.id&&(draft.title.trim()||'Untitled note')===note.title&&draft.text===note.text&&draft.allowAI===note.allowAI;
}
export function recoveryDraftText(draft){return `${draft.title}\n\n${draft.text}`;}
