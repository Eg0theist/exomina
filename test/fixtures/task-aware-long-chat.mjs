// Synthetic replay, not real user chat or model accuracy.
export function longChat(size = 80) {
 const entries = Array.from({length:size},(_,id)=>({id,count:1,settled:true,contentVersion:1,text:`Completed unrelated task ${id}. `+'Verified and closed. '.repeat(30)}));
 entries[0].text='Export must use UTF-8 without BOM.';
 entries[1].text='Unresolved decision: retention duration needs owner approval.';
 entries[1].unresolvedDecision=true;
 entries.at(-1).text='Now finish the export under the original encoding constraint.';
 return {entries,openItems:[{id:'export',sources:[{id:size-1,count:1}],dependsOn:['encoding']},{id:'encoding',status:'done',sources:[{id:0,count:1}]}],required:['UTF-8 without BOM','retention duration needs owner approval']};
}
