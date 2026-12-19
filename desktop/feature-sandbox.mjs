import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,rename,lstat,rm} from 'node:fs/promises';
import {guardedFetch} from './feature-network.mjs';
import {BOOTSTRAP_SOURCE} from './feature-bootstrap.mjs';
import {readFeatureHost,FEATURE_HOST_UNAVAILABLE,FEATURE_TASK_LIMIT as TASK_LIMIT} from './feature-host-state.mjs';
import {themeMediaResponse} from './theme-media.mjs';

// Sandboxed features: interactive pages, panels beside the chat, AI tools and
// automations, safe enough to share between people. A feature's documents are
// served from exomina-feature://m<token>/ with an opaque origin and a strict
// content policy, so they reach nothing by themselves. Their one door is a
// message port; every request through it lands in FeatureSandbox.call, which
// checks the mount is still current and the permission was declared and approved.
export const FEATURE_SCHEME='exomina-feature';
const MIME={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.txt':'text/plain; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.woff2':'font/woff2','.woff':'font/woff','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav'};
const PLACEMENTS=new Set(['page','panel','card','logic']);
const STORE_LIMIT=5*1024*1024,VALUE_LIMIT=1024*1024,KEY_LIMIT=2000,MAX_INFLIGHT=32,CALLS_PER_MINUTE=1200;
// Bytes one stored item adds to store.json: quoted key, colon, value and a comma.
const entryBytes=(key,value)=>Buffer.byteLength(JSON.stringify(key),'utf8')+Buffer.byteLength(value,'utf8')+2;
const storeBytes=map=>{let total=2;for(const [key,value]of map)total+=entryBytes(key,value);return total;};
const LABELS={network:'internet',ai:'AI',draft:'message box',notify:'notification',activity:'activity',chats:'chat reading',notes:'notes',memory:'memory',tasks:'task'};
// Access to Exomina's own data and engine. Each is declared by the feature, approved at
// install, can be switched off on its own under Tools → Features, and is logged.
export const ENGINE_ACCESS=['chats','notes','memory','tasks'];
const LOG_LIMIT=60;
const INTERRUPTED_AUTOMATION = 'The last automation result could not be confirmed.';
const clip=(value,max)=>{const text=String(value??'');return text.length>max?text.slice(0,max-1)+'…':text;};
/** What a feature can reach, in one clause, for tool descriptions and approvals. */
export function reachSummary(permissions={}){
  const can=[['chats','read your chats'],['notes','read notes you shared with AI'],['memory','search memory'],['tasks','start tasks in new chats']].filter(([key])=>permissions[key]).map(([,text])=>text);
  return `Sandboxed feature: no access to files or accounts${can.length?`; can ${can.join(', ')}`:'; no access to chats'}${permissions.network?.length?`; can contact ${permissions.network.join(', ')}`:'; no internet'}.`;
}
const cleanKey=key=>typeof key==='string'&&key.length>0&&key.length<=200&&!/[\p{Cc}]/u.test(key);
const day=(now=Date.now())=>{const d=new Date(now);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};

export function sandboxPolicy(origin,{header=true}={}){
  const self=`${origin}`;
  return [`default-src 'none'`,`script-src ${self} 'unsafe-inline'`,`style-src ${self} 'unsafe-inline'`,`img-src ${self} data: blob:`,`font-src ${self} data:`,`media-src ${self} data: blob:`,`connect-src 'none'`,`worker-src 'none'`,`frame-src 'none'`,`child-src 'none'`,`object-src 'none'`,`form-action 'none'`,`base-uri 'none'`,`manifest-src 'none'`,...(header?['sandbox allow-scripts']:[])].join('; ');
}
export const PERMISSIONS_POLICY='accelerometer=(), ambient-light-sensor=(), autoplay=(), bluetooth=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), window-management=(), xr-spatial-tracking=()';
const escapeAttribute=value=>value.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
export function injectBootstrap(html,origin){
  const head=`<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(sandboxPolicy(origin,{header:false}))}"><meta http-equiv="x-dns-prefetch-control" content="off"><script>${BOOTSTRAP_SOURCE}</script>`;
  const match=/^\s*<!doctype[^>]*>/i.exec(html);
  return match?match[0]+head+html.slice(match[0].length):'<!doctype html>'+head+html;
}
export const logicDocument=script=>`<!doctype html><meta charset="utf-8"><title>feature logic</title><script src="/${script.split('/').map(encodeURIComponent).join('/')}"></script>`;
export const featureToolName=(id,tool)=>`ft_${id}__${tool}`;
/** Whether an automation is due. every: minutes since the last run; daily: once after HH:MM local time. */
export function automationDue(automation,last,now=Date.now()){
  if(automation.every)return !last||now-last>=automation.every*60_000;
  const [hours,minutes]=automation.daily.split(':').map(Number),at=new Date(now);at.setHours(hours,minutes,0,0);
  return now>=at.getTime()&&(!last||last<at.getTime());
}

export class FeatureSandbox{
  /**
   * engine: Exomina's side of chats, notes, memory and tasks. Every function receives only
   * bounded arguments and returns data the owner already allows AI to see:
   * allowed(key) → false when a deny rule, a switched-off tool or a global setting blocks it;
   * listChats() → saved, non-temporary, non-client chats; readChat(id) → one of those or null;
   * notes({id,offset,limit}) → AI-shared notes; searchMemory({query,limit});
   * startTask({manifest,prompt,title}) → {conversationId}; taskStatus(id) → {status,reply}.
   */
  constructor({packages,emit=()=>{},notify=()=>{},askAI=async()=>{throw Error('No AI is connected.');},fetch=guardedFetch,approve=async()=>false,now=()=>Date.now(),engine={}}){
    Object.assign(this,{packages,emit,notify,askAI,fetch,approve,now,engine});
    this.mounts=new Map();this.previewStores=new Map();this.stores=new Map();this.hosts=new Map();this.unavailableHosts=new WeakSet();this.saves=new Map();this.rates=new Map();this.running=new Map();this.toolIndex=new Map();this.inflight=new Map();this.logic=null;this.stoppingAutomations=new Map();this.automationStops=new WeakMap();
  }
  // ----- mounts --------------------------------------------------------------
  async mount({id,previewId,owner,placement}){
    if(!PLACEMENTS.has(placement))throw Error('Choose where the feature appears.');
    const ref=previewId?{previewId,owner}:{id};
    const pkg=await this.packages.packageFiles(ref),app=pkg.manifest.app;
    if(!app)throw Error('This feature has no interactive view.');
    if(placement==='logic'&&!app.script)throw Error('This feature has no logic script.');
    if(placement==='page'&&!app.page||placement==='panel'&&!app.panel||placement==='card'&&!app.page&&!app.panel)throw Error(`This feature does not offer a ${placement==='card'?'view':placement}.`);
    if(previewId&&placement==='logic')throw Error('Previews do not run logic in the background.');
    const entry=placement==='logic'?'__logic__.html':placement==='panel'||placement==='card'&&!app.page?app.panel.file:app.page.file;
    const token=randomBytes(16).toString('hex');
    if(this.mounts.size>=96){const oldest=[...this.mounts.entries()].find(([,item])=>item.placement!=='logic');if(oldest)this.revokeTokens([oldest[0]]);}
    const mount={token,id:pkg.manifest.id,previewId:previewId||null,owner:owner??null,generation:pkg.generation||null,manifest:pkg.manifest,placement,entry,created:this.now(),controller:new AbortController()};
    this.mounts.set(token,mount);
    return {token,url:`${FEATURE_SCHEME}://m${token}/${entry.split('/').map(encodeURIComponent).join('/')}`,info:{id:mount.id,name:pkg.manifest.name,placement,preview:!!previewId,permissions:{...(pkg.manifest.permissions||{})}}};
  }
  unmount(token){const mount=typeof token==='string'?this.mounts.get(token):null;if(!mount)return false;this.mounts.delete(token);mount.controller.abort();return true;}
  revokeTokens(tokens){if(!tokens.length)return;for(const token of tokens){this.mounts.get(token)?.controller.abort();this.mounts.delete(token);}this.emit({type:'feature.revoked',tokens});this.logic?.revoked(tokens);}
  /** Still mounted and still the same enabled generation (or live preview). Checked again before every effect. */
  live(mount){return this.mounts.get(mount.token)===mount&&!mount.controller.signal.aborted&&this.current(mount);}
  assertLive(mount){if(!this.live(mount))throw Error('This feature was turned off, removed or updated. Nothing further was done.');}
  current(mount){
    if(mount.previewId){try{this.packages.candidate(mount.previewId,mount.owner??undefined);return true;}catch{return false;}}
    const record=this.packages.record(mount.id);return !!record&&record.enabled&&record.generation===mount.generation;
  }
  /** Drops every mount whose feature was turned off, removed or replaced. Called whenever packages change. */
  sync(){
    this.revokeTokens([...this.mounts.values()].filter(mount=>!this.current(mount)).map(mount=>mount.token));
    for(const key of this.previewStores.keys())if(!this.packages.previews.has(key))this.previewStores.delete(key);
    this.toolIndex=new Map();
  }
  // ----- protocol ------------------------------------------------------------
  headers(origin,type){return {'Content-Type':type,'Content-Security-Policy':sandboxPolicy(origin),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-DNS-Prefetch-Control':'off','Permissions-Policy':PERMISSIONS_POLICY,'Cross-Origin-Resource-Policy':'same-origin'};}
  async serve(request){
    let url;try{url=new URL(request.url);}catch{return new Response('Not found',{status:404});}
    if(url.hostname.startsWith('t'))return themeMediaResponse(this.packages,request);
    const origin=`${FEATURE_SCHEME}://${url.hostname}`,missing=()=>new Response('Not found',{status:404,headers:this.headers(origin,'text/plain; charset=utf-8')});
    const mount=/^m[a-f0-9]{32}$/.test(url.hostname)?this.mounts.get(url.hostname.slice(1)):null;
    if(!mount||!['GET','HEAD'].includes(request.method)||!this.current(mount))return missing();
    let name;try{name=decodeURIComponent(url.pathname.replace(/^\/+/,''));}catch{return missing();}
    try{
      if(mount.placement==='logic'&&name==='__logic__.html')return new Response(injectBootstrap(logicDocument(mount.manifest.app.script),origin),{headers:this.headers(origin,MIME['.html'])});
      const pkg=await this.packages.packageFiles(mount.previewId?{previewId:mount.previewId,owner:mount.owner??undefined}:{id:mount.id});
      if(pkg.manifest!==mount.manifest&&pkg.generation!==mount.generation)return missing();
      const data=pkg.files.get(name);if(!data||name==='exomina-feature.json')return missing();
      const type=MIME[path.extname(name).toLowerCase()]||'application/octet-stream';
      const body=type.startsWith('text/html')?injectBootstrap(data.toString('utf8'),origin):data;
      return new Response(request.method==='HEAD'?null:body,{headers:this.headers(origin,type)});
    }catch{return missing();}
  }
  // ----- per-feature host state (placements, limits, automations, usage) ------
  hostFile(id){return path.join(this.packages.dataDirectory(id),'host.json');}
  // One state object per feature, even when several requests arrive before it has loaded.
  hostState(id){
    if(!this.hosts.has(id)){
      // Recovery belongs to the shared load, not to each concurrent reader.
      // A weak record identity retires the marker with its package lifetime.
      const record=this.packages.record(id);
      const pending=this.loadHost(id).then(state=>{
        if(this.hosts.get(id)===pending&&record&&this.packages.record(id)===record&&this.unavailableHosts.delete(record)){
          // A notification failure must not invalidate successfully read controls.
          try{this.emit({type:'state.changed'});}catch{}
        }
        return state;
      },error=>{
        // A retired read cannot evict a newer load or mark a new package failed.
        if(this.hosts.get(id)===pending){
          this.hosts.delete(id);
          if(error.code===FEATURE_HOST_UNAVAILABLE&&record&&this.packages.record(id)===record)this.unavailableHosts.add(record);
        }
        throw error;
      });
      this.hosts.set(id,pending);
    }
    return this.hosts.get(id);
  }
  async loadHost(id){
    const saved=await readFeatureHost(this.hostFile(id));
    const count=value=>Number.isInteger(value)&&value>=0?value:0;
    const state={placements:{page:saved.placements?.page!==false,panel:saved.placements?.panel!==false},limits:{aiPerDay:Number.isInteger(saved.limits?.aiPerDay)&&saved.limits.aiPerDay>=0&&saved.limits.aiPerDay<=500?saved.limits.aiPerDay:0,tasksPerDay:Number.isInteger(saved.limits?.tasksPerDay)&&saved.limits.tasksPerDay>=0&&saved.limits.tasksPerDay<=TASK_LIMIT?saved.limits.tasksPerDay:0},automations:{},usage:{day:typeof saved.usage?.day==='string'?saved.usage.day:day(this.now()),ai:count(saved.usage?.ai),runs:count(saved.usage?.runs),tasks:count(saved.usage?.tasks)},
      // Declared engine access is on after the install approval; the owner can switch each off.
      off:Object.fromEntries(ENGINE_ACCESS.filter(key=>saved.off?.[key]===true).map(key=>[key,true])),
      autoTasks:saved.autoTasks===true,
      log:(Array.isArray(saved.log)?saved.log:[]).filter(item=>item&&Number.isFinite(item.at)&&ENGINE_ACCESS.includes(item.kind)&&typeof item.what==='string').slice(-LOG_LIMIT).map(({at,kind,what,refused})=>({at,kind,what:clip(what,160),...(refused?{refused:true}:{})})),
      tasks:(Array.isArray(saved.tasks)?saved.tasks:[]).filter(item=>item&&typeof item.id==='string'&&item.id.length<=64&&Number.isFinite(item.at)).slice(-TASK_LIMIT).map(({id,at,title})=>({id,at,title:clip(title||'',80)}))};
    for (const [key, value] of Object.entries(saved.automations || {})) {
      if (!/^[a-z][a-z0-9_-]{0,29}$/.test(key)) {
        continue;
      }
      const interrupted = value.lastStatus === 'running';
      const status = interrupted ? 'interrupted' : value.lastStatus;
      state.automations[key] = {
        enabled: value.enabled === true,
        lastRun: Number.isFinite(value.lastRun) ? value.lastRun : null,
        lastStatus: ['ok', 'failed', 'stopped', 'interrupted'].includes(status) ? status : null,
        lastError: interrupted ? INTERRUPTED_AUTOMATION
          : typeof value.lastError === 'string' ? value.lastError.slice(0, 300) : null,
      };
    }
    return state;
  }
  rollDay(state, at = this.now()) {
    const today = day(at);
    if (state.usage.day !== today) {
      state.usage = {day: today, ai: 0, runs: 0, tasks: 0};
    }
  }
  saveHost(id){return this.serialSave('host:'+id,async()=>{const state=await this.hosts.get(id);if(!state||!this.packages.record(id))return;await this.atomic(this.hostFile(id),JSON.stringify(state));});}
  // Control drafts share the host writer queue but never its operational object.
  // Usage, logs and running automations retain that object across awaits; publish
  // only the requested control fields, synchronously after confirmed replacement.
  changeHostControls(id,record,apply){
    const loaded=this.hostState(id),generation=record.generation;
    loaded.catch(()=>{}); // A queued draft may wait longer than a failed cold read.
    return this.serialSave('host:'+id,async()=>{
      const state=await loaded;
      const current=()=>{
        if(this.packages.record(id)!==record||record.generation!==generation||this.hosts.get(id)!==loaded)throw Error('This feature changed while its controls were being saved. Try again.');
      };
      current();
      const draft=JSON.parse(JSON.stringify(state));apply(draft);
      await this.atomic(this.hostFile(id),JSON.stringify(draft),current);
      // Rename is the commit boundary. A retired cache must not receive this
      // publication, but a confirmed replacement must not be reported as failed.
      if(this.hosts.get(id)===loaded)apply(state);
    });
  }
  controlsChanged(){try{this.emit({type:'state.changed'});}catch{/* A committed save remains successful. */}}
  serialSave(key,work){const next=(this.saves.get(key)||Promise.resolve()).then(work);this.saves.set(key,next.catch(()=>{}));return next;}
  async atomic(file,text,beforeCommit=()=>{}){
    await mkdir(path.dirname(file),{recursive:true});const temporary=file+'.'+randomUUID()+'.tmp';
    try{
      await writeFile(temporary,text,{encoding:'utf8',mode:0o600,flag:'wx'});
      // This synchronous check is the last cancellable boundary. Once rename is
      // invoked, its confirmed replacement must be reported as a committed save.
      beforeCommit();
      for(let attempt=0;;attempt++){
        try{await rename(temporary,file);break;}
        catch(error){
          if(attempt>=5||!['EPERM','EBUSY','EACCES'].includes(error.code))throw error;
          await new Promise(resolve=>setTimeout(resolve,30*(attempt+1)));
        }
      }
    }finally{await rm(temporary,{force:true}).catch(()=>{});}
  }
  async hostView(id){
    const record=this.packages.record(id),declared=record?.manifest.permissions||{};
    let state;
    try{state=await this.hostState(id);}catch(error){
      if(error.code!==FEATURE_HOST_UNAVAILABLE)throw error;
      // A view descriptor, never operational state. One unreadable feature must
      // neither enable its default placements/access nor hide healthy controls.
      return {error:error.message,placements:{page:false,panel:false},limits:{aiPerDay:0,tasksPerDay:0},usage:null,automations:{},access:Object.fromEntries(ENGINE_ACCESS.filter(key=>declared[key]).map(key=>[key,false])),autoTasks:false,log:[],tasks:[]};
    }
    this.rollDay(state);
    const automations = Object.fromEntries((record?.manifest.app?.automations || []).map(item => {
      const entry = state.automations[item.id];
      return [item.id, {
        enabled: entry?.enabled ?? false,
        lastRun: entry?.lastRun ?? null,
        lastStatus: entry?.lastStatus === 'running' ? null : entry?.lastStatus ?? null,
        lastError: entry?.lastError ?? null,
        running: this.running.get(id + '\n' + item.id)?.started === true,
      }];
    }));
    const access=Object.fromEntries(ENGINE_ACCESS.filter(key=>declared[key]).map(key=>[key,!state.off[key]]));
    return {placements:state.placements,limits:state.limits,usage:state.usage,automations,access,autoTasks:state.autoTasks,log:[...state.log].reverse(),tasks:[...state.tasks].reverse()};
  }
  async setPlacement(id,{page,panel}){
    const record=this.packages.record(id);if(!record)throw Error('Choose an installed feature.');
    await this.changeHostControls(id,record,state=>{if(typeof page==='boolean')state.placements.page=page;if(typeof panel==='boolean')state.placements.panel=panel;});
    this.controlsChanged();return this.hostView(id);
  }
  async setLimits(id,{aiPerDay,tasksPerDay}){
    const record=this.packages.record(id);if(!record)throw Error('Choose an installed feature.');
    if(aiPerDay!==undefined&&(!Number.isInteger(aiPerDay)||aiPerDay<0||aiPerDay>500))throw Error('Choose a daily AI limit from 0 to 500 requests.');
    if(tasksPerDay!==undefined&&(!Number.isInteger(tasksPerDay)||tasksPerDay<0||tasksPerDay>TASK_LIMIT))throw Error(`Choose a daily task limit from 0 to ${TASK_LIMIT}.`);
    await this.changeHostControls(id,record,state=>{if(aiPerDay!==undefined)state.limits.aiPerDay=aiPerDay;if(tasksPerDay!==undefined)state.limits.tasksPerDay=tasksPerDay;});
    this.controlsChanged();return this.hostView(id);
  }
  /** Switches one declared kind of engine access on or off without removing the feature. */
  async setAccess(id,{key,on,autoTasks}){
    const record=this.packages.record(id);if(!record)throw Error('Choose an installed feature.');
    // Validate the entire request before any field can become operational.
    if(key!==undefined){if(!ENGINE_ACCESS.includes(key)||!record.manifest.permissions?.[key])throw Error('This feature did not ask for that access.');if(typeof on!=='boolean')throw Error('Choose on or off.');}
    if(autoTasks!==undefined){if(typeof autoTasks!=='boolean')throw Error('Choose on or off.');if(autoTasks&&!record.manifest.permissions?.tasks)throw Error('This feature cannot start tasks.');}
    await this.changeHostControls(id,record,state=>{if(key!==undefined){if(on)delete state.off[key];else state.off[key]=true;}if(autoTasks!==undefined)state.autoTasks=autoTasks;});
    this.controlsChanged();return this.hostView(id);
  }
  /** Appends to the feature's access log, kept with its other host state. */
  async logAccess(id,kind,what,{refused=false}={}){const state=await this.hostState(id);state.log.push({at:this.now(),kind,what:clip(what,160),...(refused?{refused:true}:{})});if(state.log.length>LOG_LIMIT)state.log.splice(0,state.log.length-LOG_LIMIT);await this.saveHost(id);this.emit({type:'state.changed'});}
  /**
   * The gate for chats, notes, memory and tasks: declared in the approved manifest, still switched on
   * by the owner, and not blocked by Exomina's own permission rules or settings right now.
   */
  async engineGate(mount,key,what){
    const manifest=mount.manifest;
    if(!manifest.permissions?.[key])throw Error(`${manifest.name} did not ask for ${LABELS[key]} access, so this was refused.`);
    const state=await this.hostState(mount.id);this.assertLive(mount);
    if(state.off[key])throw Error(`${LABELS[key][0].toUpperCase()+LABELS[key].slice(1)} access for ${manifest.name} is switched off under Tools → Features.`);
    const verdict=this.engine.allowed?await this.engine.allowed(key):false;
    if(verdict!==true){const reason=typeof verdict==='string'?verdict:'Exomina’s permission rules or settings block this right now.';await this.logAccess(mount.id,key,what,{refused:true});throw Error(reason);}
    return state;
  }
  /**
   * The same checks again at the last moment before data leaves or a task starts, so a switch,
   * rule or update that landed while the request was waiting still wins. Nothing awaits between
   * this check and the caller's return.
   */
  async recheck(mount,key){
    const state=await this.hostState(mount.id);
    const verdict=this.engine.allowed?await this.engine.allowed(key):false;
    if(!this.live(mount)||state.off[key]||verdict!==true)throw Error('Access changed while this request was waiting. Nothing was returned or started.');
  }
  // ----- storage -------------------------------------------------------------
  // Values are kept as JSON text and written into one JSON object without
  // re-encoding, so the quota counts the UTF-8 bytes that reach the disk.
  storeFile(id){return path.join(this.packages.dataDirectory(id),'store.json');}
  store(mount){
    if(mount.previewId){if(!this.previewStores.has(mount.previewId))this.previewStores.set(mount.previewId,{map:new Map(),bytes:2});return Promise.resolve(this.previewStores.get(mount.previewId));}
    if(!this.stores.has(mount.id))this.stores.set(mount.id,this.loadStore(mount.id).catch(error=>{this.stores.delete(mount.id);throw error;}));
    return this.stores.get(mount.id);
  }
  async loadStore(id){
    let text=null;
    try{const info=await lstat(this.storeFile(id));if(!info.isFile())throw Error('Not a file.');if(info.size>STORE_LIMIT+1024*1024)throw Object.assign(Error('This feature’s saved data is larger than its limit, so it was left untouched and is unavailable.'),{keep:true});text=await readFile(this.storeFile(id),'utf8');}
    catch(error){if(error.keep)throw error;if(error.code!=='ENOENT')throw Error('This feature’s saved data could not be read. It was left untouched.');}
    const map=new Map();
    if(text!==null){let saved;try{saved=JSON.parse(text);}catch{throw Error('This feature’s saved data is damaged. It was left untouched.');}if(!saved||typeof saved!=='object'||Array.isArray(saved))throw Error('This feature’s saved data is damaged. It was left untouched.');for(const [key,value]of Object.entries(saved))map.set(key,JSON.stringify(value));}
    const entry={map,bytes:2};entry.bytes=storeBytes(map);return entry;
  }
  // Each batch stages mutations against the last committed state. Requests
  // arriving during I/O form the next batch; failures never alter the live map.
  async mutateStore(mount,key,text){
    const entry=await this.store(mount);this.assertLive(mount);
    return new Promise((resolve,reject)=>{
      (entry.writes||=[]).push({mount,key,text,resolve,reject});
      this.flushStore(mount,entry);
    });
  }
  flushStore(mount,entry){
    if(entry.pending)return;entry.pending=true;
    const queue=mount.previewId?'preview-store:'+mount.previewId:'store:'+mount.id;
    this.serialSave(queue,async()=>{
      entry.pending=false;const requests=entry.writes.splice(0),accepted=[];
      try{
        const map=new Map(entry.map);let bytes=entry.bytes,changed=false;
        for(const request of requests){
          const {mount,key,text}=request;
          try{
            this.assertLive(mount);
            const old=map.get(key);
            if(text===undefined&&old===undefined){accepted.push({...request,result:false});continue;}
            let nextBytes=bytes-(old===undefined?0:entryBytes(key,old));
            if(text!==undefined){
              if(old===undefined&&map.size>=KEY_LIMIT)throw Error(`This feature can keep at most ${KEY_LIMIT} stored items.`);
              nextBytes+=entryBytes(key,text);
              if(nextBytes>STORE_LIMIT)throw Error('This feature has used its 5 MiB of storage.');
              map.set(key,text);
            }else map.delete(key);
            bytes=nextBytes;changed=true;accepted.push({...request,result:true});
          }catch(error){request.reject(error);}
        }
        const beforeCommit=()=>{for(const request of accepted)this.assertLive(request.mount);};
        if(changed&&!mount.previewId){
          const output='{'+[...map].map(([key,value])=>JSON.stringify(key)+':'+value).join(',')+'}';
          await this.atomic(this.storeFile(mount.id),output,beforeCommit);
        }else beforeCommit();
        // The shared entry stays authoritative across mounts and generations.
        // Publish before acknowledging any operation, including ones superseded
        // later in this same batch. No liveness check follows an admitted rename.
        entry.map=map;entry.bytes=bytes;
        for(const request of accepted)request.resolve(request.result);
      }catch(error){for(const request of accepted)request.reject(error);}
    });
  }
  // ----- rate limits ---------------------------------------------------------
  allow(key,limit,windowMs){const now=this.now(),list=(this.rates.get(key)||[]).filter(time=>now-time<windowMs);if(list.length>=limit){this.rates.set(key,list);return false;}list.push(now);this.rates.set(key,list);return true;}
  // ----- the bridge ----------------------------------------------------------
  /** Every request a feature makes. source is 'ui' (renderer frames) or 'logic' (background host). */
  async call(token,method,args,{source='ui',signal}={}){
    const mount=typeof token==='string'?this.mounts.get(token):null;
    if(!mount)throw Error('This feature view was closed or replaced. Reload it.');
    if((source==='logic')!==(mount.placement==='logic'))throw Error('This request came from the wrong place.');
    if(!this.current(mount)){this.revokeTokens([mount.token]);throw Error('This feature was turned off, removed or updated. Reload it.');}
    // Bounded work per feature: requests in flight, and requests per minute.
    const busyKey=(mount.previewId?'preview:'+mount.previewId:'feature:'+mount.id),busy=this.inflight.get(busyKey)||0;
    if(busy>=MAX_INFLIGHT)throw Error('This feature has too many requests waiting. Wait for them to finish.');
    if(!this.allow('calls:'+busyKey,CALLS_PER_MINUTE,60_000))throw Error('This feature is making too many requests. Wait a moment.');
    this.inflight.set(busyKey,busy+1);
    try{return await this.dispatch(mount,method,args,signal);}
    finally{const left=(this.inflight.get(busyKey)||1)-1;if(left)this.inflight.set(busyKey,left);else this.inflight.delete(busyKey);}
  }
  async dispatch(mount,method,args,signal){
    const manifest=mount.manifest,permissions=manifest.permissions||{},preview=!!mount.previewId,stop=signal?AbortSignal.any([signal,mount.controller.signal]):mount.controller.signal;
    const need=key=>{if(key==='network'?!permissions.network?.length:!permissions[key])throw Error(`${manifest.name} did not ask for ${LABELS[key]} access, so this was refused.`);};
    args=args&&typeof args==='object'&&!Array.isArray(args)?args:{};
    const featureKey=mount.previewId?'preview:'+mount.previewId:mount.id;
    switch(method){
      case 'storage.get':{if(!cleanKey(args.key))throw Error('Use a storage key of 1 to 200 characters.');const {map}=await this.store(mount);this.assertLive(mount);return map.has(args.key)?JSON.parse(map.get(args.key)):null;}
      case 'storage.keys':{const {map}=await this.store(mount);this.assertLive(mount);return [...map.keys()];}
      case 'storage.set':{
        const key=args.key;if(!cleanKey(key))throw Error('Use a storage key of 1 to 200 characters.');
        const text=JSON.stringify(args.value===undefined?null:args.value);if(Buffer.byteLength(text,'utf8')>VALUE_LIMIT)throw Error('A stored value can be at most 1 MiB.');
        return this.mutateStore(mount,key,text);
      }
      case 'storage.remove':{const key=args.key;if(!cleanKey(key))throw Error('Use a storage key of 1 to 200 characters.');return this.mutateStore(mount,key);}
      case 'settings.get':{
        if(preview)return {};
        let saved={};try{saved=JSON.parse(await readFile(path.join(this.packages.dataDirectory(mount.id),'settings.json'),'utf8'));}catch{/* No saved settings. */}
        this.assertLive(mount);
        return Object.fromEntries(manifest.settings.filter(field=>typeof saved?.[field.key]===field.type).map(field=>[field.key,saved[field.key]]));
      }
      case 'draft.insert':{
        need('draft');if(mount.placement==='logic')throw Error('Only a page or panel can write into the message box.');
        if(typeof args.text!=='string'||!args.text.trim()||args.text.length>20000)throw Error('Insert between 1 and 20,000 characters.');
        if(!this.allow('draft:'+featureKey,10,60_000))throw Error('Too many message-box insertions. Wait a moment.');
        return {text:args.text,preview};
      }
      case 'notify':{
        need('notify');if(typeof args.text!=='string'||!args.text.trim())throw Error('Give the notification some text.');
        if(preview)return {preview:true};
        if(!this.allow('notify:'+mount.id,6,3600_000))throw Error('This feature has shown 6 notifications this hour.');
        this.assertLive(mount);this.notify({title:manifest.name,body:args.text.slice(0,200)});return {shown:true};
      }
      case 'net.fetch':{
        need('network');
        if(preview)return {preview:true,status:0,statusText:'Not sent in preview',url:String(args.url||''),headers:{},body:''};
        if(!this.allow('net:'+mount.id,120,3600_000))throw Error('This feature has made 120 internet requests this hour.');
        const result=await this.fetch({url:args.url,method:args.method,headers:args.headers,body:args.body},{allowed:permissions.network,signal:stop});
        this.assertLive(mount);return result;
      }
      case 'ai.ask':{
        need('ai');
        if(typeof args.prompt!=='string'||!args.prompt.trim()||args.prompt.length>16000)throw Error('Ask with 1 to 16,000 characters.');
        const maxChars=Number.isInteger(args.maxChars)?Math.min(8000,Math.max(200,args.maxChars)):4000;
        if(preview)return {preview:true,text:'Preview: your AI is not asked until this feature is enabled.'};
        const state=await this.hostState(mount.id);this.assertLive(mount);this.rollDay(state);
        if(!state.limits.aiPerDay)throw Error(`Set a daily AI limit for ${manifest.name} under Tools → Features before it can ask your AI.`);
        if(state.usage.ai>=state.limits.aiPerDay)throw Error(`${manifest.name} has used its ${state.limits.aiPerDay} AI requests for today. You can change the limit under Tools → Features.`);
        // Reserved synchronously with the check (one shared state object), and counted before
        // asking, so concurrent calls, failures and loops all spend from the same limit.
        state.usage.ai++;this.emit({type:'state.changed'});await this.saveHost(mount.id);this.assertLive(mount);
        const text=String(await this.askAI({manifest,prompt:args.prompt,maxChars,signal:stop})||'');
        this.assertLive(mount);return {text:text.slice(0,maxChars)};
      }
      // ----- Exomina's engine: previews never see real data or start anything -----
      case 'chats.list':{
        need('chats');if(preview)return [];
        const limit=Number.isInteger(args.limit)?Math.min(100,Math.max(1,args.limit)):30;
        await this.engineGate(mount,'chats','Listed chats');
        const rows=(await this.engine.listChats()||[]).map(chat=>({id:chat.id,title:clip(chat.title,120),updatedAt:chat.updatedAt||null,messages:Array.isArray(chat.messages)?chat.messages.length:0}));
        rows.sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
        await this.logAccess(mount.id,'chats',`Listed ${Math.min(limit,rows.length)} chats`);await this.recheck(mount,'chats');return rows.slice(0,limit);
      }
      case 'chats.read':{
        need('chats');if(typeof args.id!=='string'||!args.id||args.id.length>64)throw Error('Choose a chat by its id.');
        if(preview)return {preview:true,id:args.id,title:'Sample chat',messages:[{role:'user',at:null,text:'Preview: real chats are not read until this feature is enabled.'}]};
        const limit=Number.isInteger(args.limit)?Math.min(100,Math.max(1,args.limit)):30,skip=Number.isInteger(args.skip)?Math.max(0,args.skip):0;
        await this.engineGate(mount,'chats','Read a chat');
        const chat=await this.engine.readChat(args.id);if(!chat){await this.logAccess(mount.id,'chats','Asked for a chat it cannot read',{refused:true});throw Error('This chat does not exist or is not available to features.');}
        // Conversation text only: no tool output, attachments or hidden context. Newest last.
        const spoken=(chat.messages||[]).filter(message=>(message.role==='user'||message.role==='assistant')&&!message.error&&typeof message.content==='string'&&message.content.trim());
        const end=Math.max(0,spoken.length-skip),slice=spoken.slice(Math.max(0,end-limit),end),messages=[];let budget=64000;
        for(const message of slice.reverse()){if(budget<=0)break;const text=message.content.length>Math.min(8000,budget)?message.content.slice(0,Math.min(8000,budget))+'\n[Shortened.]':message.content;budget-=text.length;messages.unshift({role:message.role,at:message.createdAt||null,text});}
        await this.logAccess(mount.id,'chats',`Read ${messages.length} messages of “${clip(chat.title,60)}”`);await this.recheck(mount,'chats');
        return {id:chat.id,title:clip(chat.title,120),total:spoken.length,more:end-messages.length>0,messages};
      }
      case 'chats.open':{
        // Navigation only: brings a saved chat this feature may read to the front. Returns no data.
        // With chat access, any chat it may read; with task access only, the chats its own tasks started.
        if(!permissions.chats&&!permissions.tasks)need('chats');
        if(typeof args.id!=='string'||!args.id||args.id.length>64)throw Error('Choose a chat by its id.');
        if(preview)return {preview:true,opened:false};
        if(!this.allow('open:'+mount.id,12,60_000))throw Error('This feature has opened 12 chats this minute.');
        const own=permissions.tasks?(await this.hostState(mount.id)).tasks.some(item=>item.id===args.id):false;
        const via=own?'tasks':'chats';
        if(via==='chats'&&!permissions.chats)throw Error('This feature can only open chats its own tasks started.');
        await this.engineGate(mount,via,'Opened a chat');
        if(!this.engine.openChat||!await this.engine.openChat(args.id)){await this.logAccess(mount.id,via,'Asked to open a chat it cannot read',{refused:true});throw Error('This chat does not exist or is not available to features.');}
        await this.logAccess(mount.id,via,'Opened a chat');return {opened:true};
      }
      case 'notes.list':case 'notes.read':{
        need('notes');
        if(method==='notes.read'&&(typeof args.id!=='string'||!args.id))throw Error('Choose a note by its id.');
        if(preview)return method==='notes.list'?[]:{preview:true,id:args.id,title:'Sample note',text:'Preview: real notes are not read until this feature is enabled.'};
        await this.engineGate(mount,'notes',method==='notes.list'?'Listed notes':'Read a note');
        const result=await this.engine.notes(method==='notes.list'?{}:{id:args.id,offset:Number.isInteger(args.offset)?Math.max(0,args.offset):0,limit:Number.isInteger(args.limit)?Math.min(16000,Math.max(1,args.limit)):8000});
        await this.logAccess(mount.id,'notes',method==='notes.list'?'Listed notes shared with AI':`Read note “${clip(result?.title,60)}”`);await this.recheck(mount,'notes');return result;
      }
      case 'memory.search':{
        need('memory');
        if(typeof args.query!=='string'||!args.query.trim()||args.query.length>500)throw Error('Search with 1 to 500 characters.');
        if(preview)return {preview:true,results:[]};
        const limit=Number.isInteger(args.limit)?Math.min(20,Math.max(1,args.limit)):8;
        await this.engineGate(mount,'memory',`Searched memory for “${clip(args.query,60)}”`);
        const result=await this.engine.searchMemory({query:args.query,limit});
        await this.logAccess(mount.id,'memory',`Searched memory for “${clip(args.query,60)}”`);await this.recheck(mount,'memory');return result;
      }
      case 'tasks.ais':{
        need('tasks');
        if(preview)return [{id:'codex',name:'ChatGPT',default:true},{id:'claude',name:'Claude',default:false}];
        await this.engineGate(mount,'tasks','Listed connected AIs');
        return (await this.engine.taskAIs?.()||[]).map(item=>({id:String(item.id),name:clip(item.name,40),default:item.default===true}));
      }
      case 'tasks.start':{
        need('tasks');
        if(args.ai!==undefined&&args.ai!==null&&(typeof args.ai!=='string'||!/^[a-z0-9][a-z0-9-]{0,39}$/.test(args.ai)))throw Error('Choose an AI by the id tasks.ais() returns.');
        if(typeof args.prompt!=='string'||!args.prompt.trim()||args.prompt.length>20000)throw Error('Describe the task in 1 to 20,000 characters.');
        if(args.title!==undefined&&(typeof args.title!=='string'||args.title.length>80||/[\p{Cc}]/u.test(args.title)))throw Error('A task title is one line of up to 80 characters.');
        if(preview)return {preview:true,conversationId:null};
        // A named AI must be connected now; it is resolved before any limit is spent.
        let ai=null;if(args.ai){ai=(await this.engine.taskAIs?.()||[]).find(item=>item.id===args.ai)||null;if(!ai)throw Error('That AI is not connected. Use one tasks.ais() lists.');}
        if(!this.allow('tasks:'+mount.id,20,3600_000))throw Error('This feature has tried to start 20 tasks this hour.');
        const title=args.title?.trim()||'';
        const state=await this.engineGate(mount,'tasks',`Start task “${clip(title||args.prompt,60)}”`);this.rollDay(state);
        if(!state.limits.tasksPerDay)throw Error(`Set a daily task limit for ${manifest.name} under Tools → Features before it can start tasks.`);
        if(state.usage.tasks>=state.limits.tasksPerDay)throw Error(`${manifest.name} has started its ${state.limits.tasksPerDay} tasks for today. You can change the limit under Tools → Features.`);
        // Reserved with the check so parallel requests share one limit; a declined task gives it back.
        state.usage.tasks++;const reservedDay=state.usage.day;this.emit({type:'state.changed'});await this.saveHost(mount.id);
        // A refund only returns the slot to the day it was taken from, never to a day that began while waiting.
        const refund=async()=>{if(state.usage.day!==reservedDay)return;state.usage.tasks=Math.max(0,state.usage.tasks-1);await this.saveHost(mount.id);this.emit({type:'state.changed'});};
        // Only an explicit rule the owner saved ("Always allow" on an earlier card) skips the card; a permission level never does.
        const rule=this.engine.taskRule?await this.engine.taskRule(mount.id):null;
        if(rule==='deny'){await refund();await this.logAccess(mount.id,'tasks',`Task blocked by your rule: “${clip(title||args.prompt,60)}”`,{refused:true});throw Error('Your permission rules block tasks from this feature.');}
        if(!state.autoTasks&&rule!=='allow'){
          const approved=await this.approve({title:`${manifest.name} wants to start a task`,detail:`${manifest.name} asks ${ai?clip(ai.name,40):'your AI'} to work on this in a new chat${title?` called “${title}”`:''}:\n\n${args.prompt}\n\nThe chat asks before every change, command or browser action, even in Full access.${permissions.network?.length?` ${manifest.name} can read the reply and can contact ${permissions.network.join(', ')}.`:` ${manifest.name} can read the reply.`}`,action:{kind:'external',tool:'feature_task',target:mount.id}});
          if(!approved){await refund();await this.logAccess(mount.id,'tasks',`Task declined: “${clip(title||args.prompt,60)}”`,{refused:true});throw Error('The task was declined.');}
        }
        // The approval covered this exact version; an update or switch-off in the meantime voids it.
        if(!this.live(mount)||state.off.tasks){await refund();throw Error('This feature changed while you were deciding. Nothing was started.');}
        try{await this.recheck(mount,'tasks');if(this.engine.taskRule&&await this.engine.taskRule(mount.id)==='deny')throw Error('Your permission rules now block tasks from this feature. Nothing was started.');}catch(error){await refund();throw error;}
        let started;try{started=await this.engine.startTask({manifest,prompt:args.prompt,title,ai:ai?.id||null});}catch(error){await refund();throw error;}
        state.tasks.push({id:started.conversationId,at:this.now(),title:clip(title||args.prompt,80)});if(state.tasks.length>TASK_LIMIT)state.tasks.splice(0,state.tasks.length-TASK_LIMIT);
        await this.logAccess(mount.id,'tasks',`Started task “${clip(title||args.prompt,60)}”${ai?` with ${clip(ai.name,40)}`:''}`);
        return {conversationId:started.conversationId};
      }
      case 'tasks.status':{
        need('tasks');if(typeof args.id!=='string'||!args.id)throw Error('Choose a task by its id.');
        if(preview)return {preview:true,status:'missing',reply:null};
        // Following a task's reply needs current task access, just like starting one.
        const state=await this.engineGate(mount,'tasks','Checked a task');
        if(this.engine.taskRule&&await this.engine.taskRule(mount.id)==='deny')throw Error('Your permission rules block tasks from this feature.');
        // A feature can only follow the tasks it started itself.
        if(!state.tasks.some(item=>item.id===args.id))throw Error('This feature did not start that task.');
        const result=await this.engine.taskStatus(args.id);await this.recheck(mount,'tasks');
        const reply=typeof result?.reply==='string'?result.reply:null;
        return {status:['running','done','failed','missing'].includes(result?.status)?result.status:'missing',reply:reply&&reply.length>16000?reply.slice(0,16000)+'\n[Shortened.]':reply};
      }
      default:throw Error('Unknown feature request.');
    }
  }
  // ----- AI tools ------------------------------------------------------------
  toolDefinitions(){
    const list=[],index=new Map();
    for(const record of this.packages.enabledApps())for(const tool of record.manifest.app.tools||[]){
      // Names cannot collide (ids and tool names never contain "__"); a duplicate is still refused, never routed elsewhere.
      const name=featureToolName(record.manifest.id,tool.name);if(index.has(name))continue;index.set(name,{id:record.manifest.id,tool:tool.name,generation:record.generation});
      list.push({name,description:`[Feature: ${record.manifest.name}] ${tool.description} (${reachSummary(record.manifest.permissions)})`,inputSchema:tool.inputSchema,category:'Features'});
    }
    this.toolIndex=index;return list;
  }
  async callTool(name,args,conversationId,{signal}={}){
    if(!this.toolIndex.has(name))this.toolDefinitions();
    const target=this.toolIndex.get(name);if(!target)throw Error('This feature tool is no longer available.');
    const record=this.packages.record(target.id);if(!record?.enabled)throw Error('This feature was turned off.');
    if(record.generation!==target.generation){this.toolDefinitions();throw Error('This feature was updated. Ask again so the new version is used.');}
    if(!this.logic)throw Error('Feature tools are unavailable in this window.');
    const text=JSON.stringify(args??{});if(text.length>64000)throw Error('Feature tool arguments are limited to 64 KB.');
    if(!await this.approve({title:`${record.manifest.name}: ${target.tool}`,detail:`Run this sandboxed feature tool:\n${target.tool}\nArguments:\n${text.slice(0,4000)}\n\n${reachSummary(record.manifest.permissions)}`,conversationId,action:{kind:'external',tool:name,target:target.id}}))throw Error('The feature tool was declined.');
    // The approval covered this exact version; an update during the dialog voids it.
    const now=this.packages.record(target.id);if(!now?.enabled||now.generation!==record.generation)throw Error('This feature changed while you were deciding. Nothing was run.');
    const value=await this.logic.invoke(target.id,'tool',target.tool,JSON.parse(text),{timeoutMs:60_000,signal,generation:record.generation});
    const output=typeof value==='string'?value:JSON.stringify(value);
    return {content:[{type:'text',text:output.length>65536?output.slice(0,65536)+'\n[Truncated at 64 KB.]':output}]};
  }
  // ----- automations ---------------------------------------------------------
  stopAutomationRun(id,record,run){
    if (!run?.started) {
      run?.controller.abort();
      return Promise.resolve();
    }
    if(this.automationStops.has(run))return this.automationStops.get(run);
    const logic=this.logic,generation=record.generation;
    let resolve,reject;const stopping=new Promise((yes,no)=>{resolve=yes;reject=no;});
    this.automationStops.set(run,stopping);
    const retire=()=>{if(this.automationStops.get(run)===stopping)this.automationStops.delete(run);};
    stopping.then(retire,retire);
    run.controller.abort();
    // The production restart drops the current frame synchronously. Dispatch it
    // before yielding, never by ID after a delayed save can replace that frame.
    if(this.packages.record(id)!==record||record.generation!==generation||this.logic!==logic){reject(Error('This feature changed while its automation was stopping.'));return stopping;}
    try{Promise.resolve(logic?.restart(id)).then(resolve,reject);}catch(error){reject(error);}
    return stopping;
  }
  async setAutomation(id,automation,action){
    const record=this.packages.record(id),item=record?.manifest.app?.automations?.find(entry=>entry.id===automation);
    if(!item)throw Error('Choose an automation of an installed feature.');
    if(!['on','off','run','stop'].includes(action))throw Error('Choose on, off, run or stop.');
    if((action==='on'||action==='run')&&!record.enabled)throw Error('Turn the feature on first.');
    if (action === 'run') {
      await this.runAutomation(record, item);
      return this.hostView(id);
    }
    const apply=state=>{
      const entry=state.automations[automation]||(state.automations[automation]={enabled:false,lastRun:null,lastStatus:null,lastError:null});
      entry.enabled=action==='on';
    };
    if(action!=='stop'){
      await this.changeHostControls(id,record,apply);this.controlsChanged();return this.hostView(id);
    }
    // Stop is an immediate cancellation request as well as a saved Off choice.
    // Keep scheduling fenced while persistence and worker restart settle; never
    // await restart inside the writer queue needed by invocation cleanup.
    const key=id+'\n'+automation,token=Symbol('stop'),stops=this.stoppingAutomations.get(key)||new Set();
    stops.add(token);this.stoppingAutomations.set(key,stops);
    const run=this.running.get(key);
    let saveError,stopError;
    try{
      const saving=this.changeHostControls(id,record,apply),stopping=this.stopAutomationRun(id,record,run);
      try{await saving;this.controlsChanged();}catch(error){saveError=error;}
      try{await stopping;}catch(error){stopError=error;}
    }finally{stops.delete(token);if(!stops.size)this.stoppingAutomations.delete(key);}
    if(saveError&&stopError)throw new AggregateError([saveError,stopError],'The automation setting was not saved, and stopping its running script could not be confirmed.');
    if(saveError)throw saveError;
    if(stopError)throw Error("The automation's Off setting was saved, but stopping its running script could not be confirmed.",{cause:stopError});
    return this.hostView(id);
  }
  async runAutomation(record, item, {dueOnly = false} = {}) {
    const id = record.manifest.id;
    const key = id + '\n' + item.id;
    if (this.stoppingAutomations.has(key)) {
      throw Error('This automation is stopping.');
    }
    if (this.running.has(key)) {
      throw Error('This automation is already running.');
    }
    const logic = this.logic;
    if (!logic) {
      throw Error('Automations are unavailable in this window.');
    }
    const controller = new AbortController();
    const {signal} = controller;
    const run = {controller, started: false};
    const generation = record.generation;
    const loaded = this.hostState(id);
    this.running.set(key, run);

    const current = () => {
      if (signal.aborted) {
        throw Error('This automation was stopped before it could start.');
      }
      if (this.packages.record(id) !== record || !record.enabled
          || record.generation !== generation || this.logic !== logic
          || this.hosts.get(id) !== loaded) {
        throw Error('This feature changed before its automation could start.');
      }
    };
    let entry;
    const settle = async (status, error) => {
      this.running.delete(key);
      if (!entry || this.hosts.get(id) !== loaded) {
        return;
      }
      entry.lastStatus = signal.aborted ? 'stopped' : status;
      entry.lastError = signal.aborted || status === 'ok'
        ? null
        : String(error?.message || error).slice(0, 300);
      // The saved claim still suppresses replay if saving the result fails.
      await this.saveHost(id).catch(() => {});
      this.controlsChanged();
    };
    try {
      const state = await loaded;
      entry = await this.serialSave('host:' + id, async () => {
        current();
        const at = this.now();
        const previous = state.automations[item.id];
        if (dueOnly && (!previous?.enabled || !automationDue(item, previous.lastRun, at))) {
          return;
        }
        this.rollDay(state, at);
        if (state.usage.runs >= 96) {
          throw Error('This feature has run its automations 96 times today.');
        }
        const claim = {
          enabled: previous?.enabled ?? false,
          lastRun: at, lastStatus: 'running', lastError: null,
        };
        const usage = {...state.usage, runs: state.usage.runs + 1};
        const draft = {
          ...state, usage,
          automations: {...state.automations, [item.id]: claim},
        };
        await this.atomic(this.hostFile(id), JSON.stringify(draft), current);
        // Apply only the claim. AI or task usage may have changed during the save.
        if (state.usage.day === usage.day) {
          state.usage.runs = usage.runs;
        }
        const committed = Object.assign(previous || {}, claim);
        state.automations[item.id] = committed;
        return committed;
      });
      if (!entry) {
        this.running.delete(key);
        return;
      }
      current();
    } catch (error) {
      await settle('failed', error);
      throw error;
    }

    run.started = true;
    const invoke = async () => {
      let status = 'ok', error;
      try {
        await logic.invoke(id, 'automation', item.id, {
          scheduled: true, at: new Date(entry.lastRun).toISOString(),
        }, {timeoutMs: 120_000, signal, generation});
      } catch (failure) {
        status = 'failed';
        error = failure;
      }
      await settle(status, error);
    };
    void invoke();
    this.controlsChanged();
  }
  async tick() {
    const starts = [];
    for (const record of this.packages.enabledApps()) {
      const id = record.manifest.id;
      const automations = record.manifest.app.automations || [];
      if (!automations.length) {
        continue;
      }
      let state;
      try {
        state = await this.hostState(id);
      } catch (error) {
        if (error.code === FEATURE_HOST_UNAVAILABLE) {
          continue;
        }
        throw error;
      }
      for (const item of automations) {
        const entry = state.automations[item.id];
        if (entry?.enabled && !this.running.has(id + '\n' + item.id)
            && automationDue(item, entry.lastRun, this.now())) {
          // A failed admission leaves the eligible run for a later tick.
          starts.push(this.runAutomation(record, item, {dueOnly: true}).catch(() => {}));
        }
      }
    }
    await Promise.all(starts);
  }
}
