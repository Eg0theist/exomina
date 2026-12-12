// Feature actions shared by desktop main and isolated rendered qualification.
// Native dialogs/themes and the app's outer IPC/lifecycle guards remain in main.
const methods=new Set(['features.view','features.activate','features.discard','features.change','features.settings','features.hosts','features.mount','features.unmount','features.bridge','features.placement','features.limits','features.access','features.automation']);
export function isFeatureAction(method){return methods.has(method);}

export function featurePreviewOwner(id,{getConversations,isPrivate}){
  if(id===undefined||id===null)return undefined;
  if(typeof id!=='string'||!getConversations().some(chat=>chat.id===id)||isPrivate(id))throw Error('Open a saved chat to review its feature previews.');
  return id;
}

export async function invokeFeatureAction(method,payload={},context){
  const {packages,sandbox}=context;
  const owner=()=>featurePreviewOwner(payload.conversationId,context);
  switch(method){
    case 'features.view':return {packages:await packages.view({content:payload.content!==false}),previews:packages.previewsFor(owner(),{content:payload.content!==false}),warning:packages.warning||null,currentTheme:context.getCurrentTheme?.()||null};
    case 'features.activate':return packages.activate(payload.previewId,owner());
    case 'features.discard':return packages.discard(payload.previewId,owner());
    case 'features.change':return packages.change(payload.id,payload.action,owner());
    case 'features.settings':return packages.settings(payload.id,payload.values);
    case 'features.hosts':{const rows=await packages.view({content:false});return Object.fromEntries(await Promise.all(rows.filter(row=>row.kind==='sandboxed').map(async row=>[row.id,await sandbox.hostView(row.id)])));}
    // Only main-window renderer code reaches these routes. Feature frames use a
    // renderer-bound port/token; the sandbox rechecks each bridge request.
    case 'features.mount':{
      if(!['page','panel','card'].includes(payload.placement))throw Error('Choose where the feature appears.');
      if(payload.previewId){const checkedOwner=owner();return sandbox.mount({previewId:String(payload.previewId),owner:checkedOwner,placement:payload.placement});}
      if(typeof payload.id!=='string')throw Error('Choose an installed feature.');
      if(payload.placement==='card')throw Error('Installed features appear as a page or panel.');
      return sandbox.mount({id:payload.id,placement:payload.placement});
    }
    case 'features.unmount':return sandbox.unmount(payload.token);
    case 'features.bridge':return sandbox.call(payload.token,String(payload.method||''),payload.args,{source:'ui'});
    case 'features.placement':{if(!packages.record(payload.id))throw Error('Choose an installed feature.');return sandbox.setPlacement(payload.id,{page:payload.page,panel:payload.panel});}
    case 'features.limits':return sandbox.setLimits(payload.id,{aiPerDay:payload.aiPerDay,tasksPerDay:payload.tasksPerDay});
    case 'features.access':return sandbox.setAccess(payload.id,{key:payload.key,on:payload.on,autoTasks:payload.autoTasks});
    case 'features.automation':return sandbox.setAutomation(payload.id,String(payload.automation||''),payload.action);
    default:throw Error('Unknown feature action: '+method);
  }
}
