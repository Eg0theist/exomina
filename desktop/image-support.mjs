import {randomUUID} from 'node:crypto';
import {lstat,mkdir,open,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {normalizeLocalImageBytes,MAX_ASSET_BYTES} from './assets.mjs';
import {inspectImageBytes} from './image-inspection.mjs';
import {assertDiskSpace,WRITE_RESERVE_BYTES} from './disk-guard.mjs';
import {withWorkspaceWrite,prepareWorkspaceWrite,workspaceWriteFailure} from './workspace-file-write.mjs';

const EXPORT_EXTENSIONS = Object.freeze({
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
});

export const imageInstructions = 'Use native image_gen in a ChatGPT/Codex chat when available. In Grok chats, use the native Imagine image, edit or video tools when the current user requests media. Other connections can use image_generate with the connected ChatGPT subscription after approval of the exact prompt. Its receipt identifies the exact saved images. Inspect the pixels with image_read before evaluating how a saved image looks or fits the brief. A receipt or local file reference does not establish visual access. Use approved visual review when this connection cannot deliver pixels and distinguish that review from what you saw directly. Never silently switch connections, use an API fallback, or invent a media URL.\n';

const SAVE_FAILURE = 'The media was generated, but Exomina could not safely save it.';
function safeMediaFailure(error) {
  if (typeof error?.publicMessage === 'string' && error.publicMessage.trim()) return error.publicMessage.trim();
  if (error?.expose === true && typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  return SAVE_FAILURE;
}
async function drain(pending) {
  // Work is registered synchronously on receipt; include events accepted while waiting.
  while (pending.size) await Promise.all([...pending]);
}

/** Bridges provider image events into the private asset store. Only metadata is
 * sent to the renderer. Delegated image jobs receive the approved prompt only. */
export class ImageSupport {
  constructor({assets,getProviders,getFlushIds=null,getDelegateScope=null,getRun,getWorkspace,getWorkspaceTools=()=>null,getCurrentAttachments=()=>[],getChatImages=()=>[],isConnected,canReadAsset=()=>false,checkUsage=async()=>true,approve,publish,emit=()=>{},fitLocalImage=null}) {
    Object.assign(this,{assets,getProviders,getFlushIds,getDelegateScope,getRun,getWorkspace,getWorkspaceTools,getCurrentAttachments,getChatImages,isConnected,canReadAsset,checkUsage,approve,publish,emit,fitLocalImage});
    this.routes = new Map();
    this.parents = new Map();
  }
  get definitions(){
    return [
      {name:'image_generate',description:'Create an image through the connected ChatGPT subscription after the user approves the exact prompt sent to OpenAI. Returns the IDs of the images saved in the current reply. ChatGPT/Codex chats should use native image_gen directly. Never uses an API key.',inputSchema:{type:'object',properties:{prompt:{type:'string',minLength:1,maxLength:20000}},required:['prompt'],additionalProperties:false}},
      {name:'image_read',description:'See a saved chat image (by id from image_generate or conversation_read) or a local image file (by path: PNG, JPEG, or WebP up to 20 MiB, inside the workspace or at an explicit absolute local path under chat permissions). Shared memory is required for cross-chat ID reads. Returns pixels on connections that support inline image results.',inputSchema:{type:'object',properties:{id:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Saved chat image ID.'},path:{type:'string',minLength:1,maxLength:4000,description:'Path to a local PNG, JPEG, or WebP image file.'}},additionalProperties:false}},
      {name:'image_inspect',description:'Inspect a saved chat image (by id, or latest:true for images generated in the current reply) or a local image file (by path, inside the workspace or at an explicit absolute local path under chat permissions): format, dimensions, color type, alpha transparency statistics, DPI and bounded metadata chunks. Flushes newly generated images from the active reply and returns their asset IDs for image_read.',inputSchema:{type:'object',properties:{id:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Saved chat image ID.'},path:{type:'string',description:'Path to a local PNG, JPEG, or WebP image file.'},latest:{type:'boolean',description:'Inspect the newest image generated in the current reply (or most recent chat image). Default when neither id nor path is provided.'},index:{type:'integer',minimum:0,maximum:255,description:'Optional 0-based index among images when using latest.'}},additionalProperties:false}},
      {name:'image_export',description:'Export a saved chat image (by id, or latest:true for images generated in the current reply) to a PNG, JPEG, or WebP file inside the approved workspace after approval. Flushes newly generated images from the active reply first. Destination extension must match the image format, Private folders and symlinks are blocked, and existing files are only replaced when overwrite:true (with an automatic backup).',inputSchema:{type:'object',properties:{id:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Saved chat image ID to export.'},path:{type:'string',minLength:1,maxLength:4000,description:'Destination workspace path with matching image extension (.png, .jpg, .jpeg, or .webp).'},latest:{type:'boolean',description:'Export the newest image generated in the current reply (or most recent chat image) when id is omitted.'},index:{type:'integer',minimum:0,maximum:255,description:'Optional 0-based index among images when using latest.'},overwrite:{type:'boolean',description:'Allow replacing an existing workspace file (backed up automatically). Default false.'}},required:['path'],additionalProperties:false}},
    ];
  }
  parent(id, ownerRun) {
    let state = this.parents.get(id);
    if (!state || state.ownerRun !== ownerRun) {
      state = {id, ownerRun, pending:new Set(), requests:new Set(), delegateFailures:new Map(), delegateLastFailure:new Map(), tail:Promise.resolve(), failure:null, flushing:null, finished:false, cancelled:false};
      this.parents.set(id, state);
    }
    return state;
  }
  live(state) { return !state.cancelled && this.getRun(state.id) === state.ownerRun; }
  assertLive(state) { if (!this.live(state)) throw Error('This chat has stopped.'); }
  release(state) {
    if (!state.finished || state.pending.size || state.requests.size) return;
    if (this.parents.get(state.id) === state) this.parents.delete(state.id);
  }
  delegateLastFailure(id, delegateId) {
    if (!delegateId) return null;
    const state = this.parents.get(id);
    if (!state || !this.live(state)) return null;
    return state.delegateLastFailure.get(delegateId) || null;
  }
  handle(event, options = {}) {
    const request = this.routes.get(event.conversationId), id = request?.parent.id || event.conversationId;
    if (event.type === 'chat.image.generated' || event.type === 'chat.media.generated') {
      const ownerRun = this.getRun(id);
      if (!ownerRun) return true;
      const state = request?.parent || this.parent(id, ownerRun);
      if (!this.live(state)) return true;
      const delegateId = !request && typeof options.delegateId === 'string' && options.delegateId ? options.delegateId : null;
      state.finished = false;
      // Publication order belongs to the chat. Its completion result belongs only
      // to this request (or its delegated worker / native parent), never a sibling's drain.
      const job = state.tail.then(async () => {
        if (!this.live(state)) return;
        const asset = await this.assets.put(event.dataBase64, {mimeType:event.mimeType});
        const attachment = {...asset,kind:asset.mimeType === 'video/mp4' ? 'video' : 'image'};
        if (!this.live(state)) return;
        const published = await this.publish(id, attachment);
        if (!this.live(state) || published === false) return;
        if (request && published && typeof published === 'object' && published.shelfFull) {
          request.shelfFull = true;
          if (Number.isInteger(published.limit)) request.shelfLimit = published.limit;
        }
        if (request && attachment.kind === 'image' && this.live(state)) request.imageIds.add(attachment.id);
        if (delegateId) {
          state.delegateFailures.delete(delegateId);
          state.delegateLastFailure.delete(delegateId);
        }
        if (typeof options.onSaved === 'function' && this.live(state)) {
          try { options.onSaved(attachment); } catch {}
        }
      }).catch(error => {
        const message = safeMediaFailure(error);
        if (request) request.failure = message;
        else if (delegateId) {
          state.delegateFailures.set(delegateId, message);
          state.delegateLastFailure.set(delegateId, message);
        } else {
          state.failure = message;
        }
      });
      state.tail = job;
      state.pending.add(job);
      request?.pending.add(job);
      job.then(() => {
        state.pending.delete(job);
        request?.pending.delete(job);
        this.release(state);
      });
      return true;
    }
    // A delegated model's incidental text never replaces the current assistant's reply.
    if (request) {
      if (event.type === 'chat.tool' && this.live(request.parent)) this.emit({...event,conversationId:id});
      return true;
    }
    return false;
  }
  flushState(state, {delegateId = null} = {}) {
    if (!state) return Promise.resolve();
    if (delegateId) {
      return (async () => {
        await drain(state.pending);
        const failure = state.delegateFailures.get(delegateId);
        if (failure) {
          state.delegateFailures.delete(delegateId);
          throw Error(failure);
        }
      })();
    }
    if (state.flushing) return state.flushing;
    const work = (async () => {
      await drain(state.pending);
      const failure = state.failure;
      state.failure = null;
      if (failure) throw Error(failure);
    })();
    state.flushing = work;
    const clear = () => { if (state.flushing === work) state.flushing = null; };
    work.then(clear, clear);
    return work;
  }
  flush(id, options) { return this.flushState(this.parents.get(id), options); }
  async call(name,args,id) {
    const ownerRun = this.getRun(id);
    if (!ownerRun) throw Error('This chat is no longer running.');
    if(name==='image_read'){
      const input=args&&typeof args==='object'?args:{};
      if(Object.keys(input).some(key=>!['id','path'].includes(key)))throw Error('Supply only id or path to image_read.');
      const hasId=typeof input.id==='string'&&input.id.trim().length>0;
      const hasPath=typeof input.path==='string'&&input.path.trim().length>0;
      if(hasId&&hasPath)throw Error('Provide either id or path to image_read, not both.');
      if(!hasId&&!hasPath)throw Error('Provide a saved image id or a local image path to image_read.');
      if(hasPath){
        const workspaceTools=this.getWorkspaceTools?.();
        if(!workspaceTools)throw Error('Local image reading is unavailable.');
        const target=await workspaceTools.fileTarget(input.path,false,{conversationId:id});
        const info=await lstat(target.actual);
        if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw Error('Select a regular image file without symbolic or hard links.');
        if(info.size<1||info.size>MAX_ASSET_BYTES)throw Error('Image reading is limited to non-empty files up to 20 MiB.');
        if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
        const approved=await this.approve({
          title:target.outsideWorkspace?'Allow viewing image outside workspace?':'Allow viewing local image?',
          detail:`View ${target.file}\n\nReads the local image so the AI can see its pixels under this chat's permissions.`,
          conversationId:id,
          action:{kind:'read',tool:'image_read',target:target.file},
          input:{path:target.file},
          ...(target.requireConfirmation?{requireConfirmation:true}:{}),
        });
        if(!approved)throw Error('Image viewing was declined.');
        if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
        await workspaceTools.assertFileTarget(input.path,false,target,{conversationId:id});
        const handle=await open(target.actual,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
        try{
          const check=await handle.stat();
          if(!check.isFile()||check.ino!==info.ino||check.size!==info.size||check.nlink!==1)throw Error('The image file changed during reading.');
          const bytes=Buffer.alloc(check.size);let offset=0;
          while(offset<bytes.length){const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)throw Error('Truncated image file.');offset+=bytesRead;}
          const {mimeType,bytes:cleanBytes}=normalizeLocalImageBytes(bytes);
          if(!mimeType.startsWith('image/'))throw Error('image_read supports PNG, JPEG and WebP images only.');
          let outBytes=cleanBytes,outMime=mimeType;
          if(cleanBytes.length>3.5*1024*1024&&typeof this.fitLocalImage==='function'){
            const fitted=await this.fitLocalImage(cleanBytes,mimeType);
            if(fitted?.bytes?.length&&fitted.bytes.length<cleanBytes.length&&typeof fitted.mimeType==='string'&&fitted.mimeType.startsWith('image/')){
              outBytes=fitted.bytes;outMime=fitted.mimeType;
            }
          }
          return {content:[{type:'image',data:outBytes.toString('base64'),mimeType:outMime}]};
        }finally{await handle.close();}
      }
      const assetId=input.id;
      if(!this.canReadAsset(id,assetId))throw Error('This image is not available to the current chat.');
      const asset=await this.assets.get(assetId);
      if(this.getRun(id)!==ownerRun||!this.canReadAsset(id,assetId))throw Error('This image is no longer available to the current chat.');
      if(!asset)throw Error('This image has not arrived on this device yet. Sync and try again.');
      if(!asset.mimeType.startsWith('image/'))throw Error('image_read supports images only.');
      return {content:[{type:'image',data:asset.dataBase64,mimeType:asset.mimeType}]};
    }
    if(name==='image_inspect'){
      const input=args&&typeof args==='object'?args:{};
      if(Object.keys(input).some(key=>!['id','path','latest','index'].includes(key)))throw Error('Supply only id, path, latest, or index to image_inspect.');
      if(input.id&&input.path)throw Error('Provide either id or path to image_inspect, not both.');
      if(typeof input.path==='string'&&input.path.trim()){
        const workspaceTools=this.getWorkspaceTools?.();
        if(!workspaceTools)throw Error('Workspace image inspection is unavailable.');
        const target=await workspaceTools.fileTarget(input.path,false,{conversationId:id});
        const info=await lstat(target.actual);
        if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw Error('Select a regular image file without symbolic or hard links.');
        if(info.size<1||info.size>MAX_ASSET_BYTES)throw Error('Image inspection is limited to non-empty files up to 20 MiB.');
        if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
        const approved=await this.approve({title:target.outsideWorkspace?'Inspect image outside workspace?':'Inspect local image?',detail:`Inspect ${target.file}\n\nReads the image locally to check format, dimensions, alpha transparency, DPI and metadata. No upload or model is used.`,conversationId:id,action:{kind:'read',tool:'image_inspect',target:target.file},input:{path:target.file},...(target.requireConfirmation?{requireConfirmation:true}:{})});
        if(!approved)throw Error('Image inspection was declined.');
        if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
        await workspaceTools.assertFileTarget(input.path,false,target,{conversationId:id});
        const handle=await open(target.actual,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
        try{
          const check=await handle.stat();
          if(!check.isFile()||check.ino!==info.ino||check.size!==info.size||check.nlink!==1)throw Error('The image file changed during inspection.');
          const bytes=Buffer.alloc(check.size);let offset=0;
          while(offset<bytes.length){const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)throw Error('Truncated image file.');offset+=bytesRead;}
          const inspected=inspectImageBytes(bytes,{allowTrailingPngBytes:true});
          return {content:[{type:'text',text:JSON.stringify({source:'workspace',path:input.path,...inspected})}]};
        }finally{await handle.close();}
      }
      const delegateScope = typeof this.getDelegateScope === 'function' ? this.getDelegateScope(id) : null;
      const flushIds = typeof this.getFlushIds === 'function' ? this.getFlushIds(id) : [id];
      for (const targetId of flushIds) await this.getProviders()?.flushGeneratedMedia?.(targetId,{force:true});
      await this.flush(id, delegateScope ? {delegateId: delegateScope.delegateId} : undefined);
      if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
      if(typeof input.id==='string'&&input.id){
        if(!/^[a-f0-9]{64}$/.test(input.id))throw Error('Provide a valid 64-character image ID.');
        if(!this.canReadAsset(id,input.id))throw Error('This image is not available to the current chat.');
        const asset=await this.assets.get(input.id);
        if(this.getRun(id)!==ownerRun||!this.canReadAsset(id,input.id))throw Error('This image is no longer available to the current chat.');
        if(!asset)throw Error('This image has not arrived on this device yet. Sync and try again.');
        if(!asset.mimeType.startsWith('image/'))throw Error('image_inspect supports images only.');
        const inspected=inspectImageBytes(Buffer.from(asset.dataBase64,'base64'));
        return {content:[{type:'text',text:JSON.stringify({source:'chat',id:input.id,...inspected})}]};
      }
      const current = (delegateScope ? (delegateScope.attachments || []) : (this.getCurrentAttachments(id) || []))
        .filter(item => item?.kind === 'image' && typeof item.id === 'string');
      if (delegateScope && !current.length) {
        const lastFailure = this.delegateLastFailure(id, delegateScope.delegateId);
        if (lastFailure) {
          throw Error(`This delegated worker’s generated image could not be saved: ${lastFailure}`);
        }
        throw Error('This delegated worker has not generated any captured image yet. Wait for image generation to finish (or call image_generate), then retry image_inspect or image_export.');
      }
      const pool = current.length ? current : (this.getChatImages(id) || []).filter(item => item?.kind === 'image' && typeof item.id === 'string');
      if (!pool.length) throw Error('No generated or attached image is available in this chat yet.');
      const chosen=Number.isInteger(input.index)?pool[input.index]:pool.at(-1);
      if(!chosen)throw Error(`Image index ${input.index} is out of range (available: ${pool.length}).`);
      if(!this.canReadAsset(id,chosen.id))throw Error('This image is not available to the current chat.');
      const asset=await this.assets.get(chosen.id);
      if(this.getRun(id)!==ownerRun||!this.canReadAsset(id,chosen.id))throw Error('This image is no longer available to the current chat.');
      if(!asset)throw Error('This image has not arrived on this device yet. Sync and try again.');
      if(!asset.mimeType.startsWith('image/'))throw Error('image_inspect supports images only.');
      const inspected=inspectImageBytes(Buffer.from(asset.dataBase64,'base64'));
      return {content:[{type:'text',text:JSON.stringify({source:current.length?'generated':'chat',id:chosen.id,generatedIds:current.map(item=>item.id),...inspected})}]};
    }
    if(name==='image_export'){
      const input=args&&typeof args==='object'?args:{};
      if(Object.keys(input).some(key=>!['id','path','latest','index','overwrite'].includes(key)))throw Error('Supply only id, path, latest, index, or overwrite to image_export.');
      if(typeof input.path!=='string'||!input.path.trim())throw Error('Provide a destination workspace path to image_export.');
      if(input.overwrite!==undefined&&typeof input.overwrite!=='boolean')throw Error('overwrite must be a boolean.');
      const overwrite=input.overwrite===true;
      const workspaceTools=this.getWorkspaceTools?.();
      if(!workspaceTools)throw Error('Workspace image export is unavailable.');
      const delegateScope = typeof this.getDelegateScope === 'function' ? this.getDelegateScope(id) : null;
      const flushIds = typeof this.getFlushIds === 'function' ? this.getFlushIds(id) : [id];
      for (const targetId of flushIds) await this.getProviders()?.flushGeneratedMedia?.(targetId,{force:true});
      await this.flush(id, delegateScope ? {delegateId: delegateScope.delegateId} : undefined);
      if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
      let chosenId,sourceKind='chat',generatedIds;
      if(typeof input.id==='string'&&input.id){
        if(!/^[a-f0-9]{64}$/.test(input.id))throw Error('Provide a valid 64-character image ID.');
        chosenId=input.id;
      }else{
        const current = (delegateScope ? (delegateScope.attachments || []) : (this.getCurrentAttachments(id) || []))
          .filter(item => item?.kind === 'image' && typeof item.id === 'string');
        if (delegateScope && !current.length) {
          const lastFailure = this.delegateLastFailure(id, delegateScope.delegateId);
          if (lastFailure) {
            throw Error(`This delegated worker’s generated image could not be saved: ${lastFailure}`);
          }
          throw Error('This delegated worker has not generated any captured image yet. Wait for image generation to finish (or call image_generate), then retry image_inspect or image_export.');
        }
        const pool = current.length ? current : (this.getChatImages(id) || []).filter(item => item?.kind === 'image' && typeof item.id === 'string');
        if (!pool.length) throw Error('No generated or attached image is available in this chat yet.');
        const chosen=Number.isInteger(input.index)?pool[input.index]:pool.at(-1);
        if(!chosen)throw Error(`Image index ${input.index} is out of range (available: ${pool.length}).`);
        chosenId=chosen.id;
        sourceKind=current.length?'generated':'chat';
        generatedIds=current.map(item=>item.id);
      }
      if(!this.canReadAsset(id,chosenId))throw Error('This image is not available to the current chat.');
      const asset=await this.assets.get(chosenId);
      if(this.getRun(id)!==ownerRun||!this.canReadAsset(id,chosenId))throw Error('This image is no longer available to the current chat.');
      if(!asset)throw Error('This image has not arrived on this device yet. Sync and try again.');
      const allowedExts=EXPORT_EXTENSIONS[asset.mimeType];
      if(!allowedExts)throw Error(`image_export supports PNG, JPEG, and WebP images only (got ${asset.mimeType}).`);
      const bytes=Buffer.from(asset.dataBase64,'base64');
      if(bytes.length<1||bytes.length>MAX_ASSET_BYTES)throw Error('Exported image must be between 1 byte and 20 MiB.');
      const inspected=inspectImageBytes(bytes);
      const target=await workspaceTools.fileTarget(input.path,true);
      const ext=path.extname(target.actual).toLowerCase();
      if(!allowedExts.includes(ext))throw Error(`Destination extension "${ext||'(none)'}" does not match ${asset.mimeType}. Use ${allowedExts.join(' or ')}.`);
      const checkDestination=async()=>{
        let info=null;
        try{info=await lstat(target.actual);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(info){
          if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw Error('Select a regular file destination without symbolic or hard links.');
          if(!overwrite)throw Error(`${input.path} already exists. Pass overwrite: true to replace it (a backup will be saved first).`);
        }
        return Boolean(info);
      };
      const willReplace=await checkDestination();
      if(this.getRun(id)!==ownerRun)throw Error('This chat has stopped.');
      const approved=await this.approve({
        title:'Export chat image to workspace?',
        detail:`${target.file}\n\nExport chat image ${chosenId.slice(0,12)} (${inspected.width}x${inspected.height}, ${asset.mimeType}, ${bytes.length} bytes).${willReplace?' Existing file will be backed up before replacing.':' Creates a new file in your workspace.'}`,
        conversationId:id,
        action:{kind:'write',tool:'image_export',target:target.file},
        input,
      });
      if(!approved)throw Error('Image export was declined.');
      if(this.getRun(id)!==ownerRun||!this.canReadAsset(id,chosenId))throw Error('This chat has stopped or the image is no longer available.');
      const currentTarget=()=>workspaceTools.assertFileTarget(input.path,true,target);
      return withWorkspaceWrite(target.actual,async()=>{
        await currentTarget();
        await checkDestination();
        await assertDiskSpace(path.dirname(target.actual),bytes.length,{label:'Exporting this image',reserve:WRITE_RESERVE_BYTES});
        await currentTarget();
        const {backup,check}=await prepareWorkspaceWrite(target.actual,{backupDirectory:path.join(workspaceTools.dataDir,'file-backups'),checkTarget:currentTarget});
        await mkdir(path.dirname(target.actual),{recursive:true});
        await check();
        try{await writeFile(target.actual,bytes);}
        catch(error){throw workspaceWriteFailure(error,{backup,file:target.actual});}
        return {content:[{type:'text',text:JSON.stringify({
          exported:input.path,
          source:sourceKind,
          id:chosenId,
          ...(generatedIds?{generatedIds}:{}),
          mimeType:asset.mimeType,
          bytes:bytes.length,
          sha256:inspected.sha256,
          width:inspected.width,
          height:inspected.height,
          hasAlpha:inspected.hasAlpha,
          backup,
        })}]};
      });
    }
    if(name!=='image_generate')throw Error('Unknown image tool.');
    if(typeof args?.prompt!=='string'||!args.prompt.trim()||args.prompt.length>20000)throw Error('Describe the image in 1–20,000 characters.');
    if(!this.isConnected())throw Error('Connect ChatGPT in Connections to generate images with its subscription.');
    const state = this.parent(id, ownerRun);
    const request = {parent:state,pending:new Set(),imageIds:new Set(),failure:null};
    state.requests.add(request);
    let child;
    try {
      this.assertLive(state);
      const available = await this.checkUsage();
      this.assertLive(state);
      if (!available) throw Error('ChatGPT image generation needs verified available subscription usage. Refresh usage or try again after its reset.');
      const approved = await this.approve({title:'Create this image with ChatGPT?',detail:'This image prompt will be sent to OpenAI using your ChatGPT subscription:\n\n'+args.prompt,conversationId:id});
      this.assertLive(state);
      if (!approved) throw Error('Image generation was declined.');
      const stillAvailable = await this.checkUsage();
      this.assertLive(state);
      if (!stillAvailable) throw Error('ChatGPT no longer has verified available usage.');
      child = 'image-'+randomUUID();
      this.routes.set(child, request);
      try {
        await this.getProviders().run({provider:'codex',conversationId:child,toolDefinitions:[],workspace:ownerRun.workspaceBinding?.workspace||this.getWorkspace(),workspaceBinding:ownerRun.workspaceBinding,prompt:'Create the image described below using your native image_gen tool. Only generate the requested image; do not run shell commands, inspect files, use other tools, or access memory. Return the generated image. If the image tool is unavailable, say so and stop.\n\nImage request:\n'+args.prompt.trim()});
      } finally {
        // Provider completion accepts its final media callbacks synchronously.
        // Wait for their persistence even if the provider subsequently fails.
        await drain(request.pending);
      }
      this.assertLive(state);
      if (request.failure) throw Error(request.failure);
      if (!request.imageIds.size) throw Error('ChatGPT did not return an image. The subscription or selected model may not expose image generation.');
      const imageIds = [...request.imageIds];
      const message = request.shelfFull
        ? `Image saved for inspection and export in this reply (the reply inline image shelf reached its ${request.shelfLimit || 'attachment'} image limit). Use the IDs with image_read, image_inspect, or image_export.`
        : 'Image saved in this chat. The user can see it inline or choose Save image. Use the IDs for a visual check.';
      return {content:[{type:'text',text:JSON.stringify({imageIds,...(request.shelfFull?{attached:false,shelfFull:true}:{}),message})}]};
    } finally {
      this.routes.delete(child);
      state.requests.delete(request);
      this.release(state);
    }
  }
  cancel(id) {
    const state = this.parents.get(id);
    if (state) state.cancelled = true;
    for (const [child,request] of this.routes) if (request.parent.id === id) this.getProviders()?.cancel(child);
  }
  async finish(id) {
    const state = this.parents.get(id);
    if (!state) return;
    try { await this.flushState(state); }
    finally { state.finished = true; this.release(state); }
  }
}
