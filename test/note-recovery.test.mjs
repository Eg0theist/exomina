import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryNote,sameRecoveryNote,draftMatchesSavedNote,recoveryDraftText} from '../src/note-recovery.js';

const note={id:'note-a',title:'Idea',text:'Keep\n\nCafé 🌙\n',allowAI:false,revision:4};
test('valid recovery snapshot preserves full note metadata and returns a copy',()=>{
 const original={...note,lastCleanup:{id:'history'}};const result=recoveryNote({notes:[original]},note.id);
 assert.deepEqual(result,original);assert.notEqual(result,original);
});
test('an empty valid notebook means the note was removed',()=>assert.equal(recoveryNote({notes:[]},note.id),null));
test('unrelated notes do not replace the requested identity',()=>assert.equal(recoveryNote({notes:[note]},'other'),null));
for(const [name,view] of [['null',null],['missing list',{}],['malformed entry',{notes:[null]}],['missing identity',{notes:[{text:'unknown'}]}],['wrong list',{notes:{}}],['duplicate identity',{notes:[note,note]}],['missing title',{notes:[{...note,title:undefined}]}],['wrong body',{notes:[{...note,text:null}]}],['missing sharing',{notes:[{...note,allowAI:undefined}]}],['invalid revision',{notes:[{...note,revision:0}]}]]){
 test('invalid '+name+' never authorizes deletion',()=>assert.throws(()=>recoveryNote(view,note.id),/draft is unchanged/));
}
for(const [field,value] of [['id','other'],['revision',5],['title','Changed'],['text','Changed\n'],['allowAI',true]]){
 test('confirmation rejects changed '+field,()=>assert.equal(sameRecoveryNote(note,{...note,[field]:value}),false));
}
test('confirmation matches only complete equal snapshots, including absence',()=>{
 assert.equal(sameRecoveryNote(note,{...note}),true);assert.equal(sameRecoveryNote(null,null),true);
 assert.equal(sameRecoveryNote(null,note),false);assert.equal(sameRecoveryNote(note,null),false);assert.equal(sameRecoveryNote(undefined,note),false);
});
test('lost acknowledgement reconciles exact text/sharing and backend-normalized title',()=>{
 assert.equal(draftMatchesSavedNote({...note,title:'  Idea  '},note),true);
 assert.equal(draftMatchesSavedNote({...note,title:'   '},{...note,title:'Untitled note'}),true);
 for(const patch of [{id:'other'},{text:note.text.trimEnd()},{allowAI:true},{title:'Other'}])assert.equal(draftMatchesSavedNote({...note,...patch},note),false);
 assert.equal(draftMatchesSavedNote(note,null),false);
});
test('copy retains exact title and body with only a separator; no metadata is exposed',()=>{
 assert.equal(recoveryDraftText({...note,title:'  Idea  ',privateMetadata:'sentinel'}),'  Idea  \n\n'+note.text);
});
