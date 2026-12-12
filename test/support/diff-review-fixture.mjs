import {readFile,mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {TaskWorkspaces} from '../../desktop/task-workspaces.mjs';

const source=await readFile(process.env.EXOMINA_DIFF_REVIEW_SOURCE || new URL('../../src/DiffReview.jsx',import.meta.url),'utf8');
const start=source.indexOf('  const [anchor,'),end=source.indexOf('  return <section',start);
assert.ok(start>=0 && end>start,'actual DiffReview pre-JSX body exists');
const parseDiffReview=source.includes('parseDiffReview(')?(await import('../../src/diff-review-lines.js')).parseDiffReview:undefined;
const removeStart=source.indexOf('onClick={',source.indexOf('Remove comment ${index+1}'))+9;
const removeEnd=source.indexOf('}>Remove</button>',removeStart);
assert.ok(removeStart>=9 && removeEnd>removeStart,'actual Remove comment JSX callback exists');
const removeHandler=source.slice(removeStart,removeEnd);
const keepDisabled=source.match(/<button disabled=\{([^}]+)\}>Keep comment/)[1];
const addDisabled=source.match(/<button disabled=\{([^}]+)\} onClick=\{addToDraft\}/)[1];
const plain=value=>JSON.parse(JSON.stringify(value));
export const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
export const reviewFor=(diff,patch={})=>({diff,branch:'exomina/task-synthetic',base:'synthetic-base',revision:'synthetic-revision',truncated:false,...patch});

// Executes the actual component's pre-JSX parser and handlers. React setters and
// transport are controlled; this is not DOM rendering or native acceptance.
export function reviewFixture(review,{read=async()=>review,onDraft,conversationId='synthetic-chat',queued=false,replay=false}={}){
 const slots=[],calls=[],drafts=[],updates=[];
 const apply=(index,value)=>{
  if(typeof value!=='function'){slots[index]=value;return;}
  const previous=slots[index],next=value(previous);
  if(replay)assert.deepEqual(plain(value(previous)),plain(next),'functional updater is pure under replay');
  slots[index]=next;
 };
 const flush=()=>{for(const [index,value] of updates.splice(0))apply(index,value);};
 let cursor=0;
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=initial;return [slots[index],value=>{if(queued)updates.push([index,value]);else apply(index,value);}];};
 const context=vm.createContext({useState,parseDiffReview,review,conversationId,api:{invoke:async(method,args)=>{calls.push({method,args:plain(args)});assert.equal(method,'taskWorkspace.diff');return read();}},onDraft:onDraft||((text,id)=>drafts.push({text,id}))});
 const script=new vm.Script('globalThis.view=(function(){'+source.slice(start,end)+'\nreturn {lines,clipped,anchor,text,comments,error,busy,setAnchor,setText,setComments,keepComment,addToDraft,removeComment:index=>('+removeHandler+')(),keepDisabled:('+keepDisabled+'),addDisabled:('+addDisabled+')};})()',{filename:'actual-DiffReview-pre-JSX.js'});
 const render=()=>{flush();cursor=0;script.runInContext(context);return context.view;};
 const queueKeep=(row,text)=>{let view=render();assert.equal(view.lines[row].selectable,true,'only a selectable body row can be commented');view.setAnchor(view.lines[row].anchor);view.setText(text);view=render();view.keepComment({preventDefault(){}});};
 const keep=(row,text)=>{queueKeep(row,text);return render();};
 return {render,keep,queueKeep,remove:index=>render().removeComment(index),calls,drafts,plain};
}

export async function realGitReview(){
 const evidence=path.resolve('.rnd-evidence/diff-review-anchors');await mkdir(evidence,{recursive:true});
 const root=await mkdtemp(path.join(evidence,'git-')),repository=path.join(root,'repository');await mkdir(repository);
 const exec=promisify(execFile),git=async(args,cwd=repository)=>(await exec('git',args,{cwd,windowsHide:true,timeout:15000})).stdout;
 await git(['init']);await git(['config','core.autocrlf','false']);await git(['config','core.quotePath','true']);
 await writeFile(path.join(repository,'removed.txt'),'first removed\n-- a/not-a-header\nlast removed\n');
 await writeFile(path.join(repository,'changed.txt'),'original\ncontext\n');
 await writeFile(path.join(repository,'unchanged.txt'),'same\n');
 await git(['add','.']);await git(['-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-m','synthetic review']);
 const chat={id:'synthetic-chat'},manager=new TaskWorkspaces({root:path.join(root,'tasks'),getChat:()=>chat,getWorkspace:()=>repository,save:async()=>{},approve:async()=>true});
 const record=await manager.create(chat.id);
 // Generate a deletion by moving the synthetic file into evidence, preserving it.
 const {rename}=await import('node:fs/promises');await rename(path.join(record.folder,'removed.txt'),path.join(root,'removed.txt.retained'));
 await writeFile(path.join(record.folder,'changed.txt'),'++ b/not-a-header\ncontext\ntail\n');
 const review=await manager.diff(chat.id);
 await writeFile(path.join(root,'review.json'),JSON.stringify(review,null,2)+'\n');
 return {review,record,manager,git,root,repository};
}
