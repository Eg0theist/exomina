import {INLINE} from './markdown-inline.mjs';

// Keep the existing dialect/captures authoritative. Skip only starts that cannot
// match, instead of asking a global backtracking expression to fail at each one.
// This removes repeated scans of literal bracket/backtick runs; it is not a
// general complexity guarantee for every remaining regular-expression branch.
export function createInlinePattern(){
 const pattern=new RegExp(INLINE.source,INLINE.flags.replace('g','')+'y');
 const candidates=/[`*_~\[]|https?:\/\/|file:\/\/\/|exomina:\/\/|[a-z]:[\\/]/gi;
 let previous,lastTicks,tickEnd=0,labelEnd=-1,labelFailed=false,position=0;
 return {lastIndex:0,exec(input){
  const text=String(input);
  if(text!==previous){
   previous=text;lastTicks=new Map();tickEnd=0;labelEnd=-1;labelFailed=false;position=0;
   for(let at=0;at<text.length;at++)if(text[at]==='`'){
    const start=at;while(at+1<text.length&&text[at+1]==='`')at++;
    lastTicks.set(at-start+1,start);
   }
  }
  if(this.lastIndex<position){tickEnd=0;labelEnd=-1;labelFailed=false;}
  candidates.lastIndex=this.lastIndex;
  let candidate;
  while((candidate=candidates.exec(text))){
   const at=candidate.index;let possible=true;
   if(text[at]==='`'){
    if(at>=tickEnd){tickEnd=at+1;while(text[tickEnd]==='`')tickEnd++;}
    // A delimiter consumes the rest of its maximal opening run. A closing
    // delimiter must be a later maximal run of that exact length. Suffixes of
    // a longer opening run are intentionally checked, preserving old matches.
    possible=(lastTicks.get(tickEnd-at)??-1)>tickEnd;
   }else if(text[at]==='['){
    if(at>=labelEnd){
     labelEnd=at+1;while(labelEnd<text.length&&!['\n',']'].includes(text[labelEnd]))labelEnd++;
     labelFailed=false;
    }
    possible=!labelFailed&&labelEnd>at+1&&text[labelEnd]===']'&&text[labelEnd+1]==='(';
   }
   if(possible){
    pattern.lastIndex=at;const match=pattern.exec(text);
    if(match){this.lastIndex=position=pattern.lastIndex;return match;}
    if(text[at]==='[')labelFailed=true;
   }
   candidates.lastIndex=at+1;
  }
  position=text.length+1;this.lastIndex=0;return null;
 }};
}
