import path from 'node:path';
import {realpath,stat} from 'node:fs/promises';

const staleWorkspace='The workspace changed while choosing a folder. Choose the folder again.';
const staleProject='The project changed while choosing its folder or shared files. Choose again.';
const sameFiles=(left,right)=>left.length===right.length&&left.every((file,index)=>file===right[index]);

/** Folder/file actions used by main dispatch. Prepare asynchronously; commit only
 * against the same live target. Revisions also reject equal-value and ABA commits.
 * They advance on mutation, before persistence, because failed saves do not roll
 * back live state. Opening, cancelling or failing validation advances nothing. */
export class WorkspaceChoices {
  constructor({store,workbench,providers,dialog,getWindow,active,getTerminals,workspaceTools,toolContext,stopVoice,isNativeProvider,samePath,emit=()=>{},resolveFolder=realpath}) {
    Object.assign(this,{store,workbench,providers,dialog,getWindow,active,getTerminals,workspaceTools,toolContext,stopVoice,isNativeProvider,samePath,emit,resolveFolder});
    this.workspaceRevision=0;this.projectRevisions=new WeakMap();
  }
  assertWorkspaceIdle() {
    if(this.active.size||this.getTerminals()?.busy)throw Error('Stop active tasks and terminal commands or sessions before changing folders.');
  }
  assertWorkspace(snapshot) {
    if(this.workspaceRevision!==snapshot.revision||this.store.state.settings.workspace!==snapshot.folder)throw Error(staleWorkspace);
    this.assertWorkspaceIdle();
  }
  captureProject(id) {
    const project=this.workbench.project(id);if(!project)throw Error('Project not found.');
    return {project,folder:project.folder,files:[...(project.files||[])],revision:this.projectRevisions.get(project)||0};
  }
  assertProject(snapshot) {
    const {project,folder,files,revision}=snapshot;
    if(this.workbench.project(project.id)!==project||project.folder!==folder||!sameFiles(project.files||[],files)||(this.projectRevisions.get(project)||0)!==revision)throw Error(staleProject);
  }
  assertProjectIdle(project, {excludeConversationId} = {}) {
    const terminals=this.getTerminals();
    if(this.store.state.conversations.some(chat=>chat.projectId===project.id&&((chat.id!==excludeConversationId&&this.active.has(chat.id))||terminals?.hasRunning(chat.id))))throw Error('Wait for this project’s chats and terminal commands or sessions to finish first.');
  }
  changedProject(project) {
    this.projectRevisions.set(project,(this.projectRevisions.get(project)||0)+1);
  }
  async persist(save) {
    try{await save();}
    catch(error){
      // A rejected write is not rollback. Refresh every view from live state,
      // including when another operation has since superseded this one.
      this.emit({type:'state.changed'});
      throw new Error('Saving was not confirmed. Folder or shared-file changes may still be active in this session; restarting may restore earlier settings. '+(error?.message||error),{cause:error});
    }
  }
  async chooseWorkspace() {
    const {store,providers,dialog}=this;
    this.assertWorkspaceIdle();
    const snapshot={folder:store.state.settings.workspace,revision:this.workspaceRevision};
    this.stopVoice();
    const result=await dialog.showOpenDialog(this.getWindow(),{title:'Choose a folder the agents may work in',properties:['openDirectory','createDirectory']});
    if(result.canceled)return store.state.settings.workspace;
    this.assertWorkspace(snapshot);
    const folder=result.filePaths[0];const confirmed=await dialog.showMessageBox(this.getWindow(),{type:'question',buttons:['Cancel','Use this folder'],defaultId:0,cancelId:0,message:'Trust this workspace?',detail:`${folder}\n\nAgent runtimes can read project instructions and files in this folder. Only choose a folder you trust.`});
    if(confirmed.response!==1)return store.state.settings.workspace;
    this.assertWorkspace(snapshot);
    if(!this.samePath(store.state.settings.workspace,folder))for(const chat of store.state.conversations){for(const id of Object.keys(chat.sessions||{}))if(this.isNativeProvider(id.split(':')[0]))delete chat.sessions[id];delete chat.codexToolFingerprint;}
    store.state.settings.workspace=folder;providers.workspace=path.resolve(folder);this.workspaceRevision++;
    await this.persist(()=>store.save());this.emit({type:'state.changed'});return folder;
  }
  async chooseProjectFolder(id) {
    const {store,workbench,dialog,workspaceTools}=this;
    const snapshot=this.captureProject(id),{project}=snapshot;
    this.assertProjectIdle(project);
    const current=()=>{this.assertProject(snapshot);this.assertProjectIdle(project);};
    const result=await dialog.showOpenDialog(this.getWindow(),{title:'Choose this project’s folder',properties:['openDirectory','createDirectory']});if(result.canceled)return project;
    current();
    const folder=await this.resolveFolder(result.filePaths[0]);current();
    await workspaceTools.excludePrivate(folder);current();
    const confirmed=await dialog.showMessageBox(this.getWindow(),{type:'question',message:'Use this folder for the project?',detail:folder+'\n\nProject chats can read instructions and files here and make changes according to their permissions.',buttons:['Cancel','Use folder'],defaultId:0,cancelId:0});if(confirmed.response!==1)return project;
    current();
    project.folder=folder;project.files=[];for(const c of store.state.conversations)if(c.projectId===project.id)c.sessions={};this.changedProject(project);
    await this.persist(()=>workbench.save());return project;
  }
  async setProjectFolder(id, targetFolder, {allowConversationId} = {}) {
    const {store,workbench,workspaceTools}=this;
    const snapshot=this.captureProject(id),{project}=snapshot;
    const idle=()=>this.assertProjectIdle(project,{excludeConversationId:allowConversationId});
    idle();
    const current=()=>{this.assertProject(snapshot);idle();};
    let folder='';
    if(targetFolder!==null&&targetFolder!==''){
      if(typeof targetFolder!=='string'||!targetFolder.trim()||targetFolder.length>4000||!path.isAbsolute(targetFolder))throw Error('Choose an absolute project folder path.');
      folder=await this.resolveFolder(targetFolder);current();
      const info=await stat(folder);current();
      if(!info.isDirectory())throw Error('Project folder is not a directory: '+targetFolder);
      await workspaceTools.excludePrivate(folder);current();
    }
    const unchanged=(!project.folder&&!folder)||(Boolean(project.folder&&folder)&&this.samePath(project.folder,folder));
    if(unchanged)return project;
    project.folder=folder;project.files=[];
    for(const c of store.state.conversations)if(c.projectId===project.id){c.sessions={};delete c.sessionWorkspaces;}
    this.changedProject(project);
    await this.persist(()=>workbench.save());
    this.emit({type:'state.changed'});
    return project;
  }
  async chooseProjectFiles(id) {
    const {workbench,dialog,workspaceTools,toolContext}=this;
    const snapshot=this.captureProject(id),{project,folder}=snapshot;
    if(!folder)throw Error('Choose the project folder first.');
    const result=await dialog.showOpenDialog(this.getWindow(),{title:'Choose shared project files',defaultPath:folder,properties:['openFile','multiSelections']});if(result.canceled)return project;
    this.assertProject(snapshot);
    const selected=[];
    for(const file of result.filePaths){
      const relative=path.relative(folder,file);
      await toolContext.run({workspace:folder},()=>workspaceTools.target(relative));
      this.assertProject(snapshot);selected.push(relative);
    }
    this.assertProject(snapshot);
    project.files=[...new Set([...snapshot.files,...selected])].slice(0,30);this.changedProject(project);
    await this.persist(()=>workbench.save());return project;
  }
  async removeProjectFile(id,file) {
    const project=this.workbench.project(id);if(!project)throw Error('Project not found.');
    project.files=(project.files||[]).filter(value=>value!==file);this.changedProject(project);
    await this.persist(()=>this.workbench.save());return project;
  }
}
