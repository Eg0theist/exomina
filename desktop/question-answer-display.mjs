// Presentation-only recovery for older host-generated answer envelopes.
// Stored messages, question IDs and tool/activity records remain source data.
const advice='\nUse these answers for the current task if relevant. They do not grant tool permissions. If work was already completed, explain what this answer changes before making any changes.';
const COMPARE_CHARACTERS=32768;

// A proof can contain a very long answer. Compare its pieces without joining
// the entire body or making one uninterruptible whole-string comparison.
function* displayText(text,id,groups){
  if(typeof text!=='string'||typeof id!=='string')return text;
  const group=groups.get(id);
  if(group?.status!=='answered'||!Array.isArray(group.questions)||!group.questions.length)return text;
  let offset=0;
  function* same(part){
    for(let start=0;start<part.length;start+=COMPARE_CHARACTERS){
      const piece=part.slice(start,start+COMPARE_CHARACTERS);
      const equal=text.startsWith(piece,offset);offset+=piece.length;
      yield piece.length;
      if(!equal)return false;
    }
    return true;
  }
  for(const part of ['Answer to the question card ',id,':\n'])if(!(yield* same(part)))return text;
  const headingLength=offset;
  for(let index=0;index<group.questions.length;index++){
    yield 0;
    const question=group.questions[index];
    if(!question||typeof question!=='object')return text;
    const answer=group.answers?.[question.id]?.answers?.[0];
    if(typeof question.question!=='string'||typeof answer!=='string')return text;
    for(const part of [index?'\n\n':'',question.question,'\nUser answer: ',answer])if(!(yield* same(part)))return text;
  }
  if(!(yield* same(advice))||offset!==text.length)return text;
  // The proof is exact: preserve its existing body and replace only the heading.
  return 'Your '+(group.questions.length===1?'answer':'answers')+' to:\n'+text.slice(headingLength);
}

/** Checkpoint iterator for the same presentation projection used by the app.
 * Numbers report bounded proof/structural work; objects carry a display message.
 * Consumers that yield must supply stable input for the duration of a traversal.
 */
export function* questionAnswerDisplaySteps(messages=[]){
  const groups=new Map();
  for(const message of messages){
    yield 0;
    for(const group of message.questions||[]){
      yield 0;
      if(typeof group?.id!=='string')continue;
      // An ambiguous duplicate is insufficient evidence, even when one copy matches.
      groups.set(group.id,groups.has(group.id)?null:group);
    }
  }
  for(let index=0;index<messages.length;index++){
    yield 0;
    const message=messages[index];
    const content=message.role==='user'?(yield* displayText(message.content,message.questionId,groups)):message.content;
    let followups=message.followups;
    if(message.role==='assistant'&&Array.isArray(followups)){
      const projected=[];let changed=false;
      for(const item of followups){
        yield 0;
        const text=yield* displayText(item.text,item.questionId,groups);
        projected.push(text===item.text?item:{...item,text});changed||=text!==item.text;
      }
      if(changed)followups=projected;
    }
    yield {index,message:content===message.content&&followups===message.followups?message:{...message,content,...(followups!==message.followups?{followups}:{})}};
  }
}

/** Rewrite only an exact old generated envelope with matching structured proof.
 * User-authored prose, partial matches and activity/tool output are not rewritten.
 * Passing another chat's messages never resolves this chat's question metadata.
 */
export function questionAnswerDisplayMessages(messages=[]){
  const projected=[];
  for(const step of questionAnswerDisplaySteps(messages))if(typeof step==='object')projected.push(step.message);
  return projected;
}
