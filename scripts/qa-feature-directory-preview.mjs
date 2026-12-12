// Directory-admission trials for the existing synthetic input backend. All
// sources live inside the runner's owned OS-temporary root. No owner projects.
import {mkdir,writeFile,symlink,unlink,rename,realpath} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {createWorkspaceInputTarget} from '../desktop/workspace-file-input.mjs';

export const DIRECTORY_PREVIEW_MARKER='Reviewed folder preview';
export function directoryPreviewTrials({root,packages,files,owner}){
 let trial=0;
 return async mode=>{
  assert.ok(['aliasRedirect','workspaceSwitch','directoryReplace','stable'].includes(mode));
  const trialRoot=path.join(root,'directory-trial-'+(++trial)),workspace=path.join(trialRoot,'workspace'),source=path.join(workspace,'source'),other=path.join(trialRoot,'other'),alias=path.join(workspace,'selected'),privateData=path.join(trialRoot,'private');
  const expected=files.map(file=>({...file,text:file.name==='page.html'?file.text.replace('<h1>Input board</h1>','<h1>Input board</h1><p id="directory-source">'+DIRECTORY_PREVIEW_MARKER+'</p>'):file.text}));
  async function put(folder,substituted=false){
   await mkdir(folder,{recursive:true});
   for(const file of expected)await writeFile(path.join(folder,file.name),substituted?file.text.replaceAll('Input board','Substituted board').replaceAll(DIRECTORY_PREVIEW_MARKER,'Substituted directory'):file.text);
  }
  await mkdir(privateData,{recursive:true});await put(source);await put(other,true);
  await symlink(source,alias,process.platform==='win32'?'junction':'dir');
  let selected=workspace,approvalCalls=0,mutationApplied=false;
  const tools=new WorkspaceTools({dataDir:privateData,getSettings:()=>({workspace:selected}),approve:async()=>true});
  const resolveTarget=createWorkspaceInputTarget({workspaceTools:tools,workspace,getWorkspace:()=>selected});
  const beforeIds=[...packages.previews.keys()],approve=packages.approve,exclude=packages.exclude;
  packages.exclude=file=>tools.excludePrivate(file);
  packages.approve=async request=>{
   approvalCalls++;assert.equal(request.action.tool,'feature_package');assert.equal(request.action.kind,'read');
   assert.equal(request.action.target,await realpath(source));
   if(mode==='aliasRedirect'){await unlink(alias);await symlink(other,alias,process.platform==='win32'?'junction':'dir');mutationApplied=true;}
   if(mode==='workspaceSwitch'){selected=other;mutationApplied=true;}
   if(mode==='directoryReplace'){await rename(source,source+'-prior');await put(source,true);mutationApplied=true;}
   return true;
  };
  try{
   let result,error;
   try{result=await packages.call({action:'preview',path:alias},owner,{resolveTarget});}catch(problem){error=problem;}
   assert.equal(approvalCalls,1,'The mutation must occur at the real package read-approval boundary');
   if(mode!=='stable'){
    assert.equal(mutationApplied,true);assert.ok(error,'A substituted source must reject before publishing');
    assert.match(error.message,/changed|outside|verified|identity/i);
    assert.deepEqual([...packages.previews.keys()],beforeIds,'Rejection must not add or discard previews');
    return {mode,rejected:true,mutationApplied,approvalCalls,message:error.message,previewsBefore:beforeIds.length,previewsAfter:packages.previews.size};
   }
   if(error)throw error;
   const preview=JSON.parse(result.content[0].text),candidate=packages.candidate(preview.previewId,owner);
   assert.equal(candidate.inline,false);assert.equal(candidate.root,await realpath(source));
   const content=await packages.source({previewId:preview.previewId},owner);
   assert.deepEqual(content.files.map(file=>({name:file.name,text:file.text})).sort((a,b)=>a.name.localeCompare(b.name)),expected.sort((a,b)=>a.name.localeCompare(b.name)));
   return {mode,previewId:preview.previewId,sha256:preview.sha256,inline:candidate.inline,canonicalSource:true,exactSource:true,approvalCalls,marker:DIRECTORY_PREVIEW_MARKER};
  }finally{packages.approve=approve;packages.exclude=exclude;}
 };
}
