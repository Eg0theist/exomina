import {preflightPackage} from './feature-preflight.mjs';
import path from 'node:path';
import {readFile,writeFile,mkdir,rename,lstat,realpath,readdir,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {featurePanelSource} from './feature-panel.mjs';
import {captureFeatureDirectory,readFeatureDirectory} from './feature-directory-input.mjs';
import {assertDiskSpace,WRITE_RESERVE_BYTES} from './disk-guard.mjs';
import {validateLiveTheme,validateThemePackageSizes,liveThemeEntry,themeImages,SCENE_LIMIT} from './live-themes.mjs';
import {validateThemeMedia} from './theme-media.mjs';
import {normalizeNetworkHosts} from './feature-network.mjs';
import {encodePortable,decodePortable} from './feature-portable.mjs';

/** Plain lines describing what an enabled feature may reach. Shown at review and in the Library. */
export function permissionLines(manifest){
  const p=manifest.permissions||{},lines=[];
  if(manifest.worker)return ['Full access: runs as a program with your Windows account’s permissions. Only for features you built yourself.'];
  if(manifest.app){
    const reads=[p.chats&&'your chats',p.notes&&'notes you shared with AI',p.memory&&'shared memory'].filter(Boolean);
    lines.push(reads.length||p.tasks?'Walled off from your files, accounts and other features. Keeps its own saved data.':'Walled off from your files, accounts, chats and other features. Keeps its own saved data.');
    lines.push(p.network?.length?`Internet: only ${p.network.join(', ')}`:'No internet access.');
    if(p.ai)lines.push('Can ask your AI short questions without tools or chat history. Uses your usage, up to a daily limit you set (starts at 0).');
    if(p.draft)lines.push('Can put text in your message box. Nothing is sent without you.');
    if(p.notify)lines.push('Can show notifications.');
    if(p.activity)lines.push('Sees when work happens and what kind, never what was said.');
    if(p.chats)lines.push('Can read the text of your saved chats. Temporary and client chats stay hidden.');
    if(p.notes)lines.push('Can read notes you marked as readable by AI.');
    if(p.memory)lines.push('Can search shared memory while memory is on.');
    if(p.tasks)lines.push('Can start tasks in new chats that use your AI, or another AI you connected, with Exomina’s tools. Each start asks you first and names the AI, those chats ask before every change or command, and it can read their replies. Uses a daily limit you set (starts at 0).');
    if((reads.length||p.tasks)&&p.network?.length)lines.push(`Warning: it can send what it reads${p.tasks?' or what its tasks find':''} to ${p.network.join(', ')}. Only accept this from someone you trust.`);
    if(reads.length||p.tasks)lines.push('Each kind of access can be switched off on its own, and every use is logged under Tools → Features.');
    if(manifest.app.tools?.length)lines.push(`Gives your AI ${manifest.app.tools.length===1?'a tool':manifest.app.tools.length+' tools'}: ${manifest.app.tools.map(tool=>tool.name).join(', ')}.`);
    if(manifest.app.automations?.length)lines.push(`Has ${manifest.app.automations.length===1?'an automation':manifest.app.automations.length+' automations'}. Each stays off until you turn it on.`);
  }
  if(manifest.theme)lines.push('Theme: draws in a background worker with a canvas and nothing else. It is told when work happened, never what it said.');
  if(manifest.theme?.video)lines.push('Background film: plays a muted local video included in this package. It pauses while hidden and shows the included still image for reduced motion. No engine or internet is used for playback.');
  if(manifest.panel)lines.push('Static panel: no scripts, forms or network.');
  return lines;
}
/** Access an update adds compared with the installed version. */
export function widenedPermissions(next,current){
  if(!current)return [];
  const a=next.permissions||{},b=current.permissions||{},out=[];
  const hosts=(a.network||[]).filter(host=>!(b.network||[]).includes(host));if(hosts.length)out.push('Internet: '+hosts.join(', '));
  for(const [key,label]of [['ai','Asking your AI'],['draft','Writing into your message box'],['notify','Notifications'],['activity','Seeing work activity'],['chats','Reading your chats'],['notes','Reading notes shared with AI'],['memory','Searching memory'],['tasks','Starting tasks in new chats']])if(a[key]&&!b[key])out.push(label);
  const tools=(next.app?.tools||[]).map(tool=>tool.name).filter(name=>!(current.app?.tools||[]).some(tool=>tool.name===name));if(tools.length)out.push('New AI tools: '+tools.join(', '));
  const autos=(next.app?.automations||[]).map(item=>item.id).filter(id=>!(current.app?.automations||[]).some(item=>item.id===id));if(autos.length)out.push('New automations: '+autos.join(', '));
  if(next.worker&&!current.worker)out.push('Full account access');
  return out;
}
export const featureKind=manifest=>manifest.worker?'trusted':manifest.app?'sandboxed':manifest.theme?'theme':'static';
const trustNote=manifest=>permissionLines(manifest).join(' ');

const hash=value=>createHash('sha256').update(value).digest('hex');
const inside=(root,file)=>{const relative=path.relative(root,file);return relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);};
const idPattern=/^[a-z][a-z0-9_-]{0,29}$/;
// A preview is inert until approved, so it may wait for a restart or a night's sleep.
export const PREVIEW_LIFETIME_MS=24*60*60_000;
/** Whether worker changes may proceed: the asking chat's own reply and background R&D do not hold them back, any other running reply does. */
export const featureRepliesIdle=(active,conversationId)=>[...active.entries()].every(([key,run])=>key===conversationId||!!run?.rnd);
const cleanLabel=value=>typeof value==='string'&&!/[\p{Cc}\p{Cf}]/u.test(value);
const validId=value=>typeof value==='string'&&idPattern.test(value)&&!['constructor','prototype','__proto__'].includes(value)&&!/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(value);
async function json(file,fallback){try{const info=await lstat(file);if(info.isSymbolicLink()||info.size>512*1024)throw Error('Feature metadata must be a regular file smaller than 512 KiB.');return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return fallback;throw error;}}
async function atomic(file,value){await mkdir(path.dirname(file),{recursive:true});const temporary=file+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify(value,null,2),{encoding:'utf8',mode:0o600});await rename(temporary,file);}
const toolNamePattern=/^[a-z](?:[a-z0-9]|_(?!_)){0,23}$/,automationId=/^[a-z][a-z0-9_-]{0,29}$/;
const entryFile=(value,extension,label)=>{if(typeof value!=='string'||value.length>180||!value.endsWith(extension)||value.startsWith('__')||value.includes('\\'))throw Error(`${label} must be a ${extension} file inside the package.`);return value;};
function validateApp(app){
  if(!app||typeof app!=='object'||Array.isArray(app)||Object.keys(app).some(key=>!['script','page','panel','tools','automations'].includes(key)))throw Error('app may contain script, page, panel, tools and automations.');
  const view=(item,label)=>{if(item===undefined)return undefined;if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['file','title'].includes(key)))throw Error(`app.${label} needs {file, title}.`);if(item.title!==undefined&&(!cleanLabel(item.title)||!item.title.trim()||item.title.length>40))throw Error(`app.${label}.title must be a short single line.`);return {file:entryFile(item.file,'.html',`app.${label}.file`),...(item.title?{title:item.title.trim()}:{})};};
  const script=app.script===undefined?undefined:entryFile(app.script,'.js','app.script'),page=view(app.page,'page'),panel=view(app.panel,'panel');
  const tools=app.tools??[];if(!Array.isArray(tools)||tools.length>12)throw Error('A feature can give the AI at most 12 tools.');
  const cleanTools=tools.map(tool=>{
    if(!tool||typeof tool!=='object'||!toolNamePattern.test(tool.name||''))throw Error('Feature tool names use up to 24 lowercase letters, numbers or underscores, starting with a letter.');
    if(!cleanLabel(tool.description)||!tool.description.trim()||tool.description.length>500)throw Error(`Describe tool ${tool.name} in one line of up to 500 characters.`);
    const schema=tool.inputSchema??{type:'object',properties:{}};if(!schema||typeof schema!=='object'||Array.isArray(schema)||schema.type!=='object'||JSON.stringify(schema).length>8000)throw Error(`Tool ${tool.name} needs an inputSchema of type object within 8 KB.`);
    return {name:tool.name,description:tool.description.trim(),inputSchema:JSON.parse(JSON.stringify(schema))};
  });
  if(new Set(cleanTools.map(tool=>tool.name)).size!==cleanTools.length)throw Error('Feature tool names must be unique.');
  const automations=app.automations??[];if(!Array.isArray(automations)||automations.length>6)throw Error('A feature can have at most 6 automations.');
  const cleanAutomations=automations.map(item=>{
    if(!item||typeof item!=='object'||!automationId.test(item.id||'')||!cleanLabel(item.title)||!item.title.trim()||item.title.length>60)throw Error('Each automation needs an id and a short title.');
    const every=item.every,daily=item.daily;
    if((every===undefined)===(daily===undefined))throw Error(`Automation ${item.id} needs either every (minutes) or daily ("HH:MM").`);
    if(every!==undefined&&(!Number.isInteger(every)||every<15||every>1440))throw Error(`Automation ${item.id} can run every 15 to 1440 minutes.`);
    if(daily!==undefined&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(daily))throw Error(`Automation ${item.id} needs a daily time like "08:30".`);
    return {id:item.id,title:item.title.trim(),...(every!==undefined?{every}:{daily})};
  });
  if(new Set(cleanAutomations.map(item=>item.id)).size!==cleanAutomations.length)throw Error('Automation ids must be unique.');
  if((cleanTools.length||cleanAutomations.length)&&!script)throw Error('AI tools and automations need app.script, which handles them.');
  if(!script&&!page&&!panel)throw Error('app needs a page, a panel or a script.');
  return {...(script?{script}:{}),...(page?{page}:{}),...(panel?{panel}:{}),tools:cleanTools,automations:cleanAutomations};
}
const FLAG_PERMISSIONS=['ai','draft','notify','activity','chats','notes','memory','tasks'];
function validatePermissions(value){
  if(value===undefined)return {};
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['network',...FLAG_PERMISSIONS].includes(key)))throw Error('permissions may list network, ai, draft, notify, activity, chats, notes, memory and tasks.');
  for(const key of FLAG_PERMISSIONS)if(value[key]!==undefined&&typeof value[key]!=='boolean')throw Error(`permissions.${key} must be true or false.`);
  const network=value.network===undefined?[]:normalizeNetworkHosts(value.network);
  return {...(network.length?{network}:{}),...Object.fromEntries(FLAG_PERMISSIONS.filter(key=>value[key]===true).map(key=>[key,true]))};
}
export function validateFeatureManifest(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!validId(value.id))throw Error('Use a feature ID with up to 30 lowercase letters, numbers, dashes or underscores. Reserved names are excluded.');
  if(value.apiVersion!==1&&value.apiVersion!==2)throw Error('This feature needs a different Exomina feature API. Supported: 1 and 2.');
  if((value.app!==undefined||value.permissions!==undefined)&&value.apiVersion!==2)throw Error('app and permissions need apiVersion 2.');
  if(value.app!==undefined&&value.worker!==undefined)throw Error('A feature is either sandboxed (app) or a full-access program (worker), not both.');
  if(value.permissions!==undefined&&value.app===undefined)throw Error('permissions apply to sandboxed features (app).');
  // Feature tool names are ft_<id>__<tool>; without "__" inside either part they cannot collide.
  if(value.app!==undefined&&typeof value.id==='string'&&value.id.includes('__'))throw Error('A sandboxed feature ID cannot contain two underscores in a row.');
  if(!/^\d+\.\d+\.\d+$/.test(value.version||''))throw Error('Give the feature a numeric major.minor.patch version.');
  for(const key of ['name','description'])if(!cleanLabel(value[key])||!value[key].trim()||value[key].length>(key==='name'?60:500))throw Error('Give the feature a short single-line name and description without control characters.');
  if(value.worker!==undefined&&(!/\.(?:mjs|cjs|js)$/.test(value.worker)||value.worker.length>180))throw Error('A trusted worker must be a local JavaScript file.');
  if(value.panel!==undefined&&(typeof value.panel!=='string'||!value.panel.endsWith('.html')||value.panel.length>180))throw Error('A panel must be a local HTML file.');
  if(!value.worker&&!value.panel&&!value.theme&&!value.app)throw Error('A feature needs an app, worker, panel or theme.');
  const theme=value.theme===undefined?null:validateLiveTheme(value.theme);
  const app=value.app===undefined?null:validateApp(value.app),permissions=app?validatePermissions(value.permissions):null;
  if(value.worker&&value.trust!=='trusted-node')throw Error('Node workers must declare trust: trusted-node. They run with your account permissions.');
  const settings=value.settings||[];
  if(!Array.isArray(settings)||settings.length>20||settings.some(field=>!field||!validId(field.key)||!['string','boolean','number'].includes(field.type)||!cleanLabel(field.label)||field.label.length>80)||new Set(settings.map(field=>field.key)).size!==settings.length)throw Error('Use at most 20 uniquely named string, boolean or number settings.');
  if(value.dataVersion!==undefined&&(!Number.isInteger(value.dataVersion)||value.dataVersion<1))throw Error('Use a positive integer dataVersion.');
  return {id:value.id,name:value.name.trim(),description:value.description.trim(),version:value.version,apiVersion:value.apiVersion,dataVersion:value.dataVersion||1,...(value.worker?{worker:value.worker,trust:'trusted-node'}:{}),...(value.panel?{panel:value.panel}:{}),...(theme?{theme}:{}),...(app?{app,permissions}:{}),settings:settings.map(({key,label,type})=>({key,label,type}))};
}
export const FEATURE_PACKAGE_TOOL={name:'feature_package',description:'Build a feature in chat without restarting Exomina. Use prepare with self-contained UTF-8 files [{name,text}], including exomina-feature.json, to show a preview in this chat. Nothing is installed and no code runs on prepare; the preview waits for review, also across a restart, for up to a day. Prefer apiVersion 2 sandboxed features: they are walled off from files, accounts, chats and other features, and can be shared as a single file. Manifest: {id,name,description,version:"1.0.0",apiVersion:2,app:{page?:{file:"page.html",title},panel?:{file:"panel.html",title},script?:"logic.js",tools?:[{name,description,inputSchema}],automations?:[{id,title,every:minutes 15-1440}|{id,title,daily:"HH:MM"}]},permissions?:{network?:["api.example.com"],ai?:true,draft?:true,notify?:true,activity?:true,chats?:true,notes?:true,memory?:true,tasks?:true},settings?:[{key,label,type:string|number|boolean}]}. A page appears in the sidebar; a panel opens beside the chat. HTML runs scripts with inline or package CSS/JS/images only: no fetch, external resources, forms, popups or frames. Its only door is the global exomina object: await exomina.ready(); exomina.storage.get/set/remove/keys (own JSON data, 5 MiB); exomina.settings.get(); exomina.draft.insert(text) (needs draft; never sends); exomina.notify(text) (needs notify); exomina.fetch(url,{method,headers,body}) (needs network; https to the listed hosts only; returns {status,headers,body|bodyBase64}); exomina.ai.ask(prompt,{maxChars}) (needs ai; returns {text}; no tools or chat history; counts against a daily limit the user sets, starting at 0); exomina.on("activity",fn) (needs activity; work pulses without text). Exomina’s engine, each needing its own permission, logged, and switchable off by the user: exomina.chats.list({limit}), exomina.chats.read(id,{limit,skip}) and exomina.chats.open(id) (needs chats; saved chats only, conversation text without tool output; open shows that chat to the user and returns nothing); exomina.notes.list() and exomina.notes.read(id,{offset,limit}) (needs notes; only notes the user shared with AI); exomina.memory.search(query,{limit}) (needs memory); exomina.tasks.ais() → [{id,name,default}] (connected AIs) and exomina.tasks.start(prompt,{title,ai}) → {conversationId} (ai: an id from tasks.ais(), default AI when omitted) and exomina.tasks.status(conversationId) → {status:running|done|failed|missing,reply} (needs tasks; starts a new chat with full Exomina tools that asks before every change or command; the user approves each start unless they allowed it, and sets a daily limit starting at 0). Ask only for access the feature needs: combining reading or tasks with network shows the user a warning. In app.script (runs in the background, no DOM UI): exomina.tools.handle(name,async args=>result) for each declared tool, which the AI can then call, and exomina.automations.handle(id,async()=>{}) for each automation, which the user turns on and can stop. Previews run pages and panels with sample storage; fetch, ai, notify and draft are not performed in previews. Older forms remain: apiVersion 1 static panel ("panel":"panel.html", no scripts), trusted Node worker (worker:"worker.mjs", trust:"trusted-node", MCP stdio, full account permissions, never shareable), and live themes: theme:{scene:"scene.js",colors:{ground,ink,accent,leaf,danger,warn,info,lilac,warm,shadow as lowercase #rrggbb, dark ground and light ink},feed:"left"|"right",chrome:"panels"|"visor" (optional, default panels),signal:"rings"|"avenue"|"visor"|"meter" (how the Signal view draws the hour: visor uses a screen-space time rail; rings around a central form, or avenue for a scene looking down a street with its vanishing point fixed 63% across and 50% down, or 50%/36% when the window is taller than wide),words:{signature,strap,heading,working,idle,waiting}}; scene.js calls defineScene({draw(ctx,env),setup?(env),pulse?(pulse,env)}) in a canvas-only worker; env has width,height,colors,mode (idle|working|waiting),tasks (how many chats and research run at once),full,reduced,time,now,pointer and pulses [{id,at,seen,kind,source,status,live}] without text; a finished task arrives as a pulse with kind \"done\" and status done or error. Never invent activity. For revisions, source reads the approved package by id or this chat’s previewId, then prepare a complete new version with the same id/dataVersion. Do not activate merely to show a preview; let the user review and enable it. Activation requires the exact previewId and approval, which lists the access requested and any new access. Rollback restores the previous code while retaining data. preview also accepts a local package path. Never claim a preview is enabled.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: {
        enum: [
          'list', 'prepare', 'source', 'preview', 'activate', 'disable', 'enable',
          'rollback', 'remove', 'discard',
        ],
      },
      files: {
        type: 'array', maxItems: 100,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'text'],
          properties: {name: {type: 'string'}, text: {type: 'string'}},
        },
      },
      path: {type: 'string'}, previewId: {type: 'string'}, id: {type: 'string'},
      snapshot: {type: 'string', pattern: '^[a-f0-9]{64}$'},
      offset: {type: 'integer', minimum: 0},
    },
  },
};

FEATURE_PACKAGE_TOOL.description+=' Live themes may include theme.video:{file:"street.mp4",poster:"still.webp",position?:{x,y}}. Position aligns the cover crop on each axis from 0 to 1. A positioned video may add wide:{file,poster}: the same shot continued left and right at the same height (for example 32:9 beside a 16:9 film, same loop length), shown on windows much wider than the film so ultrawide screens are filled without cropping; rectangles stay fractions of the standard film. Meter requires video and theme.meter:{glass:{x,y,width,height},keys?:{x,y,width,height,count?:1..8}}. Rectangles are fractions of the video frame. Keys default to six evenly spaced lamps. The meridian Signal may instead add keyboard:{input,lens?,locks?:{NumLock?,CapsLock?,ScrollLock?},sprite:"keys.webp",spriteSize:[w,h],frameSize:[w,h],keys:[[code,sx,sy,w,h,fx,fy]]} for a keyboard rendered into the film: input is the readout window that carries the message box, and while a key is held (matched by KeyboardEvent.code) the app shows its pressed sprite, cut from the film renders at sprite pixels sx,sy,w,h, at standard-frame pixels fx,fy. Other Signal styles omit meter. These must be local package files: MP4 or WebM plus PNG/JPEG/WebP poster. The muted loop plays beneath the canvas, pauses while hidden and uses the poster for reduced motion. Prepare binary media through preview with a local path, within 112 MiB total with declared video (96 MiB video, 8 MiB poster/other files), otherwise 32 MiB total; the drawing worker gains no access. Binary-media themes cannot currently be exported through the text-only single-file sharing format.';

FEATURE_PACKAGE_TOOL.description += ' A large list returns text pages. Continue with the '
  + 'returned snapshot and nextOffset as offset. Join text in order through nextOffset null, '
  + 'then parse the joined JSON array. If the list changes, start again.';

const FEATURE_LIST_BYTES = 8192;
const textResult = text => ({content: [{type: 'text', text}]});

function featureListResult(source, {snapshot, offset = 0}, conversationId) {
  const unpaged = textResult(source);
  if (!snapshot && source.length <= FEATURE_LIST_BYTES
      && Buffer.byteLength(JSON.stringify(unpaged)) <= FEATURE_LIST_BYTES) {
    return unpaged;
  }

  const digest = hash(JSON.stringify(conversationId ?? null) + '\0' + source);
  if (snapshot && snapshot !== digest) {
    throw Error('Feature list snapshot changed or belongs to another chat. Start again.');
  }
  // The serialized JSON contains no lone surrogate, so a low one splits a pair.
  const splitsPair = index => /[\uDC00-\uDFFF]/.test(source[index] ?? '');
  if (offset >= source.length || splitsPair(offset)) {
    throw Error('Use the nextOffset from the preceding feature list page.');
  }

  const maxEnd = Math.min(source.length, offset + FEATURE_LIST_BYTES);
  // Reserve room for either the largest possible next offset or the final null.
  const page = {snapshot: digest, offset, nextOffset: Math.max(maxEnd, 1000), text: ''};
  let low = offset + 1, high = maxEnd, end = offset;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const boundary = splitsPair(middle) ? middle - 1 : middle;
    page.text = source.slice(offset, boundary);
    const result = textResult(JSON.stringify(page));
    if (Buffer.byteLength(JSON.stringify(result)) <= FEATURE_LIST_BYTES) {
      end = boundary;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  page.text = source.slice(offset, end);
  page.nextOffset = end < source.length ? end : null;
  return textResult(JSON.stringify(page));
}

function describeFiles(files,root){
  files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const manifestFile=files.find(file=>file.name==='exomina-feature.json');
  if(!manifestFile||manifestFile.data.length>32000)throw Error('Include a bounded exomina-feature.json manifest.');
  const manifest=validateFeatureManifest(JSON.parse(manifestFile.data.toString('utf8')));
  const appEntries=[manifest.app?.script,manifest.app?.page?.file,manifest.app?.panel?.file].filter(Boolean);
  for(const file of [manifest.worker,manifest.panel,manifest.theme?.scene,manifest.theme?.video?.file,manifest.theme?.video?.poster,manifest.theme?.video?.wide?.file,manifest.theme?.video?.wide?.poster,...appEntries].filter(Boolean))if(!files.some(item=>item.name===file))throw Error('Manifest entry files must be inside the package, with forward slash paths.');
  for(const name of appEntries){const data=files.find(file=>file.name===name).data;if(data.length>512*1024||!data.equals(Buffer.from(data.toString('utf8'),'utf8')))throw Error(`${name} must be UTF-8 text within 512 KiB.`);}
  if(manifest.panel&&files.find(file=>file.name===manifest.panel).data.length>128*1024)throw Error('Feature panels must fit within 128 KiB.');
  if(manifest.theme){const scene=files.find(file=>file.name===manifest.theme.scene).data;if(scene.length>SCENE_LIMIT||!scene.equals(Buffer.from(scene.toString('utf8'),'utf8')))throw Error('A theme scene must be UTF-8 text within 256 KiB.');}
  validateThemePackageSizes(files,manifest.theme?.video);
  if(manifest.theme?.video)validateThemeMedia(manifest.theme.video,new Map(files.map(file=>[file.name,file.data])),themeImages(manifest.theme));
  if(files.map(file=>file.name+' '+file.sha256).join('\n').length+JSON.stringify(root).length>19000)throw Error('The complete package inventory must fit in its approval preview. Use fewer files or shorter paths.');
  return {root,manifest,files,digest:hash(JSON.stringify(files.map(({name,sha256})=>({name,sha256})))),bytes:files.reduce((sum,file)=>sum+file.data.length,0)};
}
function preparedFiles(input){
  if(!Array.isArray(input)||!input.length||input.length>100||Buffer.byteLength(JSON.stringify(input),'utf8')>512*1024)throw Error('Prepare at most 100 UTF-8 files and 512 KiB of encoded text.');
  const names=new Set(),directories=new Set(),files=input.map(file=>{
    if(!file||typeof file.name!=='string'||typeof file.text!=='string'||file.name.length>180||!file.name.split('/').every(part=>/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part)&&!/[. ]$/.test(part)&&!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))throw Error('Use relative package file names with forward slashes, without hidden files, links or reserved names.');
    const parts=file.name.split('/');if(parts.length>12||parts.some(part=>part.toLowerCase()==='node_modules'))throw Error('Use a self-contained package with at most 12 nested levels.');
    const key=file.name.toLowerCase();if(names.has(key))throw Error('Package file names must be unique, including letter case.');names.add(key);
    for(let i=1;i<parts.length;i++)directories.add(parts.slice(0,i).join('/').toLowerCase());
    const data=Buffer.from(file.text,'utf8');return {name:file.name,data,sha256:hash(data)};
  });
  if(directories.size>100||[...names].some(name=>directories.has(name)))throw Error('Package files and directories overlap or exceed their limit.');return files;
}

/** Immutable generations and a separate stable data directory. No npm hooks,
 * dependency installation, arbitrary entry command or automatic file watching. */
export class FeaturePackages{
  constructor({root,approve,exclude=async()=>{},getServers,saveServers,external,idle=()=>true,changed=()=>{},check=()=>{},command=process.execPath}){Object.assign(this,{root,approve,exclude,getServers,saveServers,external,idle,changed,check,command});this.records=Object.create(null);this.previews=new Map();this.revisions=new Map();this.queue=Promise.resolve();this.persistence=Promise.resolve();this.previewSaves=Promise.resolve();}
  async init(){
    try{
      await mkdir(this.root,{recursive:true});
      const registry=await json(path.join(this.root,'registry.json'),{});
      if(!registry||typeof registry!=='object'||Array.isArray(registry))throw Error('Invalid feature registry.');
      this.unreadRecords=Object.create(null);
      for(const[id,record]of Object.entries(registry)){try{const manifest=validateFeatureManifest(record.manifest);if(manifest.id!==id||!validId(id)||!/^[-a-f0-9]{36}$/.test(record.generation)||!/^[a-f0-9]{64}$/.test(record.digest)||typeof record.enabled!=='boolean')throw Error('Invalid record.');this.records[id]={...record,manifest};}catch{this.unreadRecords[id]=record;this.warning='An invalid feature registration was kept for recovery and was not started. Reinstall it from a reviewed package.';}}
      const servers=this.getServers().filter(server=>!server.featurePackage);for(const record of Object.values(this.records))if(record.manifest.worker)servers.push(this.config(record));
      if(JSON.stringify(servers)!==JSON.stringify(this.getServers()))await this.saveServers(servers);
      await this.restorePreviews().catch(()=>{});
    }catch(error){this.warning='Feature packages are unavailable: '+error.message;this.records=Object.create(null);this.loadError=error;await this.saveServers(this.getServers().filter(server=>!server.featurePackage)).catch(()=>{});}
    return this;
  }
  run(operation){const work=this.queue.then(operation);this.queue=work.catch(()=>{});return work;}
  writable(){if(this.loadError)throw Error('The feature registry could not be read. Its original contents were kept; repair it before changing features.');}
  persist(){const saving=this.persistence.then(async()=>{this.writable();await atomic(path.join(this.root,'registry.json'),{...this.unreadRecords,...this.records});this.changed();});this.persistence=saving.catch(()=>{});return saving;}
  async snapshot(directory,{managed=false,source}={}){
    const snapshot=await readFeatureDirectory(directory,{source,exclude:this.exclude,managedRoot:managed?this.root:undefined});
    return describeFiles(snapshot.files,snapshot.root);
  }
  // Previews wait on disk beside the registry so a restart keeps them. The
  // folder name cannot be a feature ID. Restored previews are validated again
  // and must still match the digest that was shown; activation still asks.
  previewFile(previewId){if(!/^[-a-f0-9]{36}$/.test(previewId))throw Error('Invalid preview.');return path.join(this.root,'.previews',previewId+'.json');}
  previewStore(work){const saving=this.previewSaves.then(work).catch(error=>{this.previewWarning='A preview could not be kept for a restart: '+error.message;});this.previewSaves=saving;return saving;}
  dropPreview(previewId){const had=Map.prototype.delete.call(this.previews,previewId);if(had)this.previewStore(()=>rm(this.previewFile(previewId),{force:true}));return had;}
  savePreview(candidate){const {previewId,owner,inline,imported,expires,baseGeneration,root,digest}=candidate;return this.previewStore(async()=>{if(this.previews.get(previewId)!==candidate)return;await atomic(this.previewFile(previewId),{previewId,owner:owner??null,inline:!!inline,imported:!!imported,expires,baseGeneration,root,digest,files:inline?candidate.files.map(file=>({name:file.name,text:file.data.toString('utf8')})):null});});}
  async restorePreviews(){
    const folder=path.join(this.root,'.previews');let names=[];try{names=await readdir(folder);}catch(error){if(error.code!=='ENOENT')throw error;}
    const found=[];
    for(const name of names){
      const file=path.join(folder,name);let kept=false;
      try{
        const info=await lstat(file);if(!info.isFile()||info.size>2*1024*1024||!/^[-a-f0-9]{36}.json$/.test(name))throw Error('Not a saved preview.');
        const saved=JSON.parse(await readFile(file,'utf8'));
        if(!saved||saved.previewId+'.json'!==name||!(saved.expires>Date.now())||saved.owner!==null&&typeof saved.owner!=='string')throw Error('Expired or invalid preview.');
        const snapshot=saved.inline?describeFiles(preparedFiles(saved.files),saved.imported?'Imported file':'Prepared in chat'):await this.snapshot(saved.root);
        if(snapshot.digest!==saved.digest)throw Error('The package changed since its preview.');
        if(saved.imported&&snapshot.manifest.worker)throw Error('Imported full-access programs are refused.');
        found.push({...snapshot,previewId:saved.previewId,owner:saved.owner??undefined,inline:!!saved.inline,imported:!!saved.imported,expires:Math.min(saved.expires,Date.now()+PREVIEW_LIFETIME_MS),baseGeneration:typeof saved.baseGeneration==='string'?saved.baseGeneration:null});kept=true;
      }catch{/* An unreadable, expired or changed preview is not offered again. */}
      if(!kept)await rm(file,{force:true}).catch(()=>{});
    }
    found.sort((a,b)=>a.expires-b.expires);
    for(const candidate of found.slice(-20))this.previews.set(candidate.previewId,candidate);
    for(const candidate of found.slice(0,-20))await rm(this.previewFile(candidate.previewId),{force:true}).catch(()=>{});
  }
  // Only a package with a worker touches tools that a running reply may be
  // using. Themes and panels change nothing a reply depends on.
  blocked(conversationId,...records){return records.some(record=>record?.manifest?.worker)&&!this.idle(conversationId);}
  cleanPreviews(){for(const [id,item]of this.previews)if(item.expires<=Date.now())this.dropPreview(id);}
  describePreview(candidate){const current=this.records[candidate.manifest.id];return {preflight:candidate.preflight||preflightPackage(candidate),previewId:candidate.previewId,manifest:candidate.manifest,kind:featureKind(candidate.manifest),imported:!!candidate.imported,sha256:candidate.digest,bytes:candidate.bytes,files:candidate.files.map(({name,sha256})=>({name,sha256})),expiresAt:candidate.expires,currentVersion:current?.manifest.version||null,stale:(current?.generation||null)!==candidate.baseGeneration,warning:trustNote(candidate.manifest),permissionLines:permissionLines(candidate.manifest),widened:widenedPermissions(candidate.manifest,current?.manifest)};}
  rememberPreview(snapshot,owner,inline=false,{imported=false}={}){
    this.check('prepare',owner);
    const preflight=preflightPackage(snapshot);
    if(!preflight.ok){const error=Error('Feature PREVIEW refused: '+JSON.stringify(preflight.diagnostics));error.diagnostics=preflight.diagnostics;throw error;}
    snapshot={...snapshot,preflight};this.cleanPreviews();
    for(const [id,item]of this.previews)if(item.owner===owner&&item.manifest.id===snapshot.manifest.id)this.dropPreview(id);
    if(this.previews.size>=20)this.dropPreview(this.previews.keys().next().value);
    const previewId=randomUUID(),candidate={...snapshot,previewId,owner,inline,imported,expires:Date.now()+PREVIEW_LIFETIME_MS,baseGeneration:this.records[snapshot.manifest.id]?.generation||null};
    this.previews.set(previewId,candidate);this.savePreview(candidate);this.changed({type:'feature.preview',conversationId:owner,previewId});
    return {...this.describePreview(candidate),status:'ready',notice:'Preview only. Review it in Features in this chat, then choose Enable. No worker has been started.'};
  }
  async preview(directory,owner,{source}={}){return this.rememberPreview(await this.snapshot(directory,{source}),owner);}
  prepare(input,owner){
    return this.rememberPreview(describeFiles(preparedFiles(input),'Prepared in chat'),owner,true);
  }
  /** A shared single-file feature becomes an ordinary preview. Shared features
   * may only be sandboxed, themes or static panels: full-access programs stay
   * with the person who built them. */
  importPortable(text,owner){
    const snapshot=describeFiles(preparedFiles(decodePortable(text)),'Imported file');
    if(snapshot.manifest.worker)throw Error('This file contains a full-access program. Exomina only opens shared features that run walled off from your files and accounts.');
    return this.rememberPreview(snapshot,owner,true,{imported:true});
  }
  async exportPortable(id){
    const record=this.records[id];if(!record)throw Error('Choose an installed feature to share.');
    if(record.manifest.theme?.video)throw Error('Video themes need their original package folder. Single-file sharing currently supports text-only features.');
    if(record.manifest.worker)throw Error('Full-access programs stay on this computer and cannot be shared. Rebuild it as a sandboxed feature to share it.');
    const snapshot=await this.snapshot(this.directory(id,record.generation),{managed:true});
    if(snapshot.digest!==record.digest)throw Error('Installed feature contents changed. Reinstall a reviewed copy before sharing it.');
    return {name:`${id}-${record.manifest.version}.exomina-feature`,text:encodePortable(snapshot),sha256:snapshot.digest};
  }
  /** Verified files of an installed generation or a preview, for the sandbox protocol. */
  async packageFiles({id,previewId,owner}){
    if(previewId){const candidate=this.candidate(previewId,owner);return {manifest:candidate.manifest,key:'preview:'+previewId,files:new Map(candidate.files.map(file=>[file.name,file.data]))};}
    const record=this.records[id];if(!record||!record.enabled)throw Error('This feature is off or was removed.');
    const cache=this.verifiedFiles||(this.verifiedFiles=new Map());let files=cache.get(record.generation);
    if(!files){const snapshot=await this.snapshot(this.directory(id,record.generation),{managed:true});if(snapshot.digest!==record.digest)throw Error('Installed feature contents changed. Preview and enable a reviewed copy.');files=new Map(snapshot.files.map(file=>[file.name,file.data]));cache.set(record.generation,files);for(const key of cache.keys())if(!Object.values(this.records).some(item=>item.generation===key))cache.delete(key);}
    return {manifest:record.manifest,key:'generation:'+record.generation,generation:record.generation,files};
  }
  dataDirectory(id){if(!validId(id))throw Error('Invalid feature.');return path.join(this.root,id,'data');}
  record(id){return this.records[id]||null;}
  enabledApps(){return Object.values(this.records).filter(record=>record.enabled&&record.manifest.app);}
  candidate(previewId,owner){const value=this.previews.get(previewId);if(!value||value.expires<=Date.now()||value.owner!==owner)throw Error('This preview expired or belongs to another chat. Preview the package again.');return value;}
  previewsFor(owner,{content=true}={}){this.cleanPreviews();return [...this.previews.values()].filter(item=>item.owner===owner).map(item=>{
    const textFiles=content&&item.bytes<=512*1024?item.files.filter(file=>file.data.equals(Buffer.from(file.data.toString('utf8'),'utf8'))).map(file=>({name:file.name,text:file.data.toString('utf8')})):[];
    return {...this.describePreview(item),sourceFiles:textFiles,sourceNotice:content&&textFiles.length!==item.files.length?'Some files cannot be shown as text here. Inspect the original package before enabling it.':null,panel:content&&item.manifest.panel?featurePanelSource(item.files.find(file=>file.name===item.manifest.panel).data.toString('utf8')):null};
  });}
  discard(previewId,owner){this.candidate(previewId,owner);this.dropPreview(previewId);this.changed();return {discarded:true};}
  async source({id,previewId},owner){
    const snapshot=previewId?this.candidate(previewId,owner):this.records[id]?await this.snapshot(this.directory(id,this.records[id].generation),{managed:true}):null;
    if(!snapshot)throw Error('Choose an installed feature or a preview from this chat.');
    if(!previewId&&snapshot.digest!==this.records[id]?.digest)throw Error('Package contents changed.');
    if(snapshot.bytes>512*1024||snapshot.files.some(file=>!file.data.equals(Buffer.from(file.data.toString('utf8'),'utf8'))))throw Error('This source exceeds the 512 KiB text limit or contains binary files. Use the original project files for revisions.');
    const files=snapshot.files.map(file=>({name:file.name,text:file.data.toString('utf8')}));try{preparedFiles(files);}catch(error){throw Error('This package needs its original project files for revisions: '+error.message);}
    this.check('source',owner);return {manifest:snapshot.manifest,sha256:snapshot.digest,files,notice:'Package source only; saved feature data is excluded.'};
  }
  directory(id,generation){if(!idPattern.test(id)||!/^[-a-f0-9]{36}$/.test(generation))throw Error('Invalid feature generation.');return path.join(this.root,id,'generations',generation);}
  async prune(record){const parent=path.dirname(this.directory(record.manifest.id,record.generation)),keep=new Set([record.generation,record.previous?.generation]);for(const name of await readdir(parent)){if(keep.has(name)||!/^[-a-f0-9]{36}$/.test(name))continue;const target=this.directory(record.manifest.id,name),actual=await realpath(target);if(actual!==target||(await lstat(target)).isSymbolicLink()||!inside(await realpath(this.root),actual))throw Error('Feature cleanup refused a changed path.');await rm(actual,{recursive:true});}}
  config(record){return {id:'pkg_'+record.manifest.id,name:record.manifest.name,command:this.command,args:[path.join(this.directory(record.manifest.id,record.generation),record.manifest.worker)],env:{ELECTRON_RUN_AS_NODE:'1',EXOMINA_FEATURE_DATA:path.join(this.root,record.manifest.id,'data'),EXOMINA_FEATURE_SETTINGS_FILE:path.join(this.root,record.manifest.id,'data','settings.json')},featurePackage:record.manifest.id,featureGeneration:record.generation,enabled:record.enabled};}
  async verify(config){const record=this.records[config.featurePackage];if(!record||!record.enabled||!record.manifest.worker||JSON.stringify(config)!==JSON.stringify(this.config(record)))throw Error('This feature generation was disabled or replaced.');const snapshot=await this.snapshot(this.directory(record.manifest.id,record.generation),{managed:true});if(snapshot.digest!==record.digest)throw Error('Installed feature contents changed. Preview and activate a reviewed copy.');return true;}
  async sync(record,conversationId){const id='pkg_'+record.manifest.id;const servers=this.getServers().filter(server=>server.id!==id);if(record.manifest.worker)servers.push(this.config(record));await this.saveServers(servers);await this.external.disconnect(id);if(record.enabled&&record.manifest.worker){await this.external.refresh(conversationId,{serverIds:[id],requestApproval:false});if(!this.external.status.some(item=>item.id===id&&item.connected))throw Error(this.external.status.find(item=>item.id===id)?.error||'The feature worker did not connect.');}}
  async activate(previewId,conversationId){return this.run(async()=>{
    this.writable();
    const candidate=this.candidate(previewId,conversationId),revision=this.revisions.get(candidate.manifest.id)||0;
    const current=()=>{this.check('activate',conversationId);if((this.revisions.get(candidate.manifest.id)||0)!==revision)throw Error('This feature was turned off or removed during review. Prepare a new preview.');if((this.records[candidate.manifest.id]?.generation||null)!==candidate.baseGeneration)throw Error('The feature changed since this preview. Prepare a new version before enabling it.');this.candidate(previewId,conversationId);};
    current();if(this.blocked(conversationId,candidate,this.records[candidate.manifest.id]))throw Error('Wait for current replies to finish before changing feature workers.');
    const old=this.records[candidate.manifest.id];if(!old&&this.getServers().some(server=>server.id==='pkg_'+candidate.manifest.id))throw Error('An existing connection already uses this feature ID.');if(Object.keys(this.records).length>=20&&!old)throw Error('At most 20 feature packages can be installed.');
    if(old&&old.manifest.dataVersion!==candidate.manifest.dataVersion)throw Error('This package changes the stored data format. A reviewed migration is required.');
    const format=await json(path.join(this.root,candidate.manifest.id,'data-version.json'),null);if(format&&format.dataVersion!==candidate.manifest.dataVersion)throw Error('Retained feature data requires a reviewed migration before changing dataVersion.');
    if(candidate.imported&&candidate.manifest.worker)throw Error('Imported full-access programs are refused.');
    const widened=widenedPermissions(candidate.manifest,old?.manifest);
    const approved=await this.approve({title:(old?'Update':'Activate')+' feature “'+candidate.manifest.name+'”?',conversationId,requireConfirmation:true,action:{kind:'execute',tool:'feature_package',target:candidate.root},detail:`${candidate.manifest.description}\nVersion ${candidate.manifest.version} · API ${candidate.manifest.apiVersion}${candidate.imported?' · Imported from a shared file. Its checksum shows it is intact, not who made it.':''}\nSource: ${candidate.root}\nSHA-256: ${candidate.digest}\n\nAccess when enabled:\n${permissionLines(candidate.manifest).map(line=>'• '+line).join('\n')}${widened.length?`\n\nNEW ACCESS compared with ${old.manifest.version}:\n${widened.map(line=>'• '+line).join('\n')}`:''}${candidate.manifest.worker?'\nOnly approve reviewed code.':''}\n\nFiles:\n${candidate.files.map(file=>file.name+' '+file.sha256).join('\n')}\nPersistent feature data is kept separately. Existing chats stay open.`});
    if(!approved)throw Error('Feature activation declined.');current();if(this.blocked(conversationId,candidate,this.records[candidate.manifest.id]))throw Error('A reply started during review. Activate the feature after it finishes.');
    const fresh=candidate.inline?candidate:await this.snapshot(candidate.root);if(fresh.digest!==candidate.digest)throw Error('The source changed during review. Preview it again.');
    await assertDiskSpace(this.root,fresh.bytes,{label:'Installing this feature',reserve:WRITE_RESERVE_BYTES});current();
    const generation=randomUUID(),directory=this.directory(candidate.manifest.id,generation);
    await mkdir(directory,{recursive:true});for(const file of fresh.files){const destination=path.join(directory,file.name);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,file.data,{flag:'wx',mode:0o600});}
    await mkdir(path.join(this.root,candidate.manifest.id,'data'),{recursive:true});
    await atomic(path.join(this.root,candidate.manifest.id,'data-version.json'),{dataVersion:candidate.manifest.dataVersion});
    current();const record={manifest:candidate.manifest,generation,digest:candidate.digest,enabled:true,origin:candidate.imported?'imported':'local',previous:old?{manifest:old.manifest,generation:old.generation,digest:old.digest,origin:old.origin||'local'}:null};
    this.records[record.manifest.id]=record;
    try{await this.sync(record,conversationId);this.check('activate',conversationId);if((this.revisions.get(record.manifest.id)||0)!==revision)throw Error('The feature was turned off during activation.');await this.persist();this.dropPreview(previewId);this.changed();let cleanupWarning;try{await this.prune(record);}catch(error){cleanupWarning=error.message;}return {activated:true,id:record.manifest.id,version:record.manifest.version,generation,...(cleanupWarning?{cleanupWarning}:{})};}
    catch(error){let restoreError=null;try{if(old){const restored={...old,enabled:old.enabled&&(this.revisions.get(old.manifest.id)||0)===revision};this.records[old.manifest.id]=restored;await this.sync(restored,conversationId);}else{delete this.records[record.manifest.id];await this.external.disconnect('pkg_'+record.manifest.id);await this.saveServers(this.getServers().filter(server=>server.id!=='pkg_'+record.manifest.id));}await this.persist();}catch(problem){restoreError=problem.message;}this.changed();throw Error('Feature activation failed. '+(restoreError?'Previous feature restart is unverified: '+restoreError:old?'The previous generation was restored.':'No feature was activated.')+' '+error.message);}
  });}
  change(id,action,conversationId){
    // Revocation cannot sit behind an activation approval or an in-flight call.
    // Invalidate first and stop the worker before entering the lifecycle queue.
    this.writable();let stopping=Promise.resolve();
    if(['disable','remove'].includes(action)&&this.records[id]){
      this.check(action,conversationId);this.revisions.set(id,(this.revisions.get(id)||0)+1);const disabled=this.records[id]={...this.records[id],enabled:false};
      const servers=this.getServers().filter(server=>server.id!=='pkg_'+id);if(disabled.manifest.worker)servers.push(this.config(disabled));
      stopping=Promise.allSettled([this.external.disconnect('pkg_'+id),this.saveServers(servers),this.persist()]).then(results=>{const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;});
      // The lifecycle queue may be waiting for a different approval. Capture
      // stop failures now and rethrow when that queue reaches this operation.
      stopping.catch(()=>{});this.changed();
    }
    return this.run(async()=>{
    await stopping;this.check(action,conversationId);const revision=this.revisions.get(id)||0;
    const current=()=>{this.check(action,conversationId);if((this.revisions.get(id)||0)!==revision)throw Error('This feature was turned off or removed while the change was pending.');};
    const record=this.records[id];if(!record||!['enable','disable','remove','rollback'].includes(action))throw Error('Choose an installed feature and action.');
    if(!['disable','remove'].includes(action)&&this.blocked(conversationId,record,action==='rollback'?record.previous:null))throw Error('Wait for replies to finish before changing feature workers.');
    let next={...record,enabled:action==='enable'};
    if(action==='rollback'){
      if(!record.previous)throw Error('No previous generation is available.');
      if(!await this.approve({title:'Restore previous feature version?',detail:`${record.manifest.name}: ${record.manifest.version} → ${record.previous.manifest.version}\nSHA-256: ${record.previous.digest}\n${(()=>{const widened=widenedPermissions(record.previous.manifest,record.manifest);return widened.length?`NEW ACCESS compared with ${record.manifest.version}:\n${widened.map(line=>'• '+line).join('\n')}\n`:'';})()}Saved feature data is retained.`,conversationId,requireConfirmation:true,action:{kind:'execute',tool:'feature_package',target:id}}))throw Error('Rollback declined.');
      current();if(this.blocked(conversationId,record,record.previous))throw Error('Wait for replies to finish.');
      next={...record.previous,enabled:true,previous:{manifest:record.manifest,generation:record.generation,digest:record.digest,origin:record.origin||'local'}};
    }
    if(next.enabled){const snapshot=await this.snapshot(this.directory(id,next.generation),{managed:true});if(snapshot.digest!==next.digest)throw Error('The installed package was modified. Preview a reviewed copy.');}
    current();this.records[id]=next;
    if(!next.enabled)await this.external.disconnect('pkg_'+id);
    try{await this.sync(next,conversationId);current();if(action==='remove'){await this.saveServers(this.getServers().filter(server=>server.id!=='pkg_'+id));delete this.records[id];}await this.persist();}
    catch(error){let restoreError=null;if(next.enabled){const restored={...record,enabled:record.enabled&&(this.revisions.get(id)||0)===revision};this.records[id]=restored;try{await this.sync(restored,conversationId);await this.persist();}catch(problem){restoreError=problem.message;}}else await this.persist().catch(()=>{});this.changed();throw Error(error.message+(restoreError?' Previous feature restart is unverified: '+restoreError:''));}
    return this.view();
  });}
  async view({content=true}={}){return Promise.all(Object.values(this.records).map(async record=>{
    let panel=null,error=null,values={};
    if(content&&record.enabled&&record.manifest.panel)try{const snapshot=await this.snapshot(this.directory(record.manifest.id,record.generation),{managed:true});if(snapshot.digest!==record.digest)throw Error('Package contents changed.');panel=snapshot.files.find(file=>file.name===record.manifest.panel).data.toString('utf8');}catch(problem){error=problem.message;}
    if(content)try{const saved=await json(path.join(this.root,record.manifest.id,'data','settings.json'),{});values=Object.fromEntries(record.manifest.settings.filter(field=>typeof saved?.[field.key]===field.type).map(field=>[field.key,saved[field.key]]));}catch(problem){error='Saved feature settings could not be read: '+problem.message;}
    const app=record.manifest.app;
    return {id:record.manifest.id,name:record.manifest.name,description:record.manifest.description,version:record.manifest.version,generation:record.generation,enabled:record.enabled,trustedWorker:!!record.manifest.worker,kind:featureKind(record.manifest),origin:record.origin||'local',shareable:!record.manifest.worker&&!record.manifest.theme?.video,permissions:record.manifest.permissions||{},permissionLines:permissionLines(record.manifest),app:app?{page:app.page?{title:app.page.title||record.manifest.name}:null,panel:app.panel?{title:app.panel.title||record.manifest.name}:null,tools:app.tools.map(({name,description})=>({name,description})),automations:app.automations,script:!!app.script}:null,theme:record.manifest.theme?'live-'+record.manifest.id:null,canRollback:!!record.previous,previousVersion:record.previous?.manifest.version||null,settings:record.manifest.settings,values,panel,error};
  }));}
  /** Enabled theme packages as catalog entries, each with its verified scene text. */
  async themes(){
    const list=[],cache=this.scenes||(this.scenes=new Map()),used=new Set();
    for(const record of Object.values(this.records)){
      if(!record.enabled||!record.manifest.theme)continue;
      try{
        let sceneSource=cache.get(record.generation);
        if(sceneSource===undefined){const snapshot=await this.snapshot(this.directory(record.manifest.id,record.generation),{managed:true});if(snapshot.digest!==record.digest)throw Error('Package contents changed.');sceneSource=snapshot.files.find(file=>file.name===record.manifest.theme.scene).data.toString('utf8');cache.set(record.generation,sceneSource);}
        used.add(record.generation);list.push(liveThemeEntry({id:record.manifest.id,name:record.manifest.name,description:record.manifest.description,generation:record.generation,theme:record.manifest.theme,sceneSource}));
      }catch{/* A changed or unreadable theme is simply not offered. */}
    }
    for(const key of cache.keys())if(!used.has(key))cache.delete(key);
    return list;
  }
  async settings(id,values){return this.run(async()=>{const record=this.records[id];if(!record||!values||typeof values!=='object'||Array.isArray(values)||JSON.stringify(values).length>16000)throw Error('Invalid feature settings.');for(const[key,value]of Object.entries(values)){const field=record.manifest.settings.find(item=>item.key===key);if(!field||typeof value!==field.type||typeof value==='number'&&!Number.isFinite(value))throw Error('Setting does not match this feature’s schema.');}let saved={};try{saved=await json(path.join(this.root,id,'data','settings.json'),{});}catch{/* A valid save can repair corrupt settings. */}await atomic(path.join(this.root,id,'data','settings.json'),{...saved,...values});return this.view();});}
  async call(args,conversationId,{resolveTarget}={}){
    args={...args};
    const {action, snapshot, offset} = args;
    if (!FEATURE_PACKAGE_TOOL.inputSchema.properties.action.enum.includes(action)) {
      throw Error('Unknown feature package action.');
    }
    if (snapshot !== undefined || offset !== undefined) {
      if (action !== 'list') {
        throw Error('Pagination arguments are only supported for feature_package list.');
      }
      if (typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot)
          || !Number.isSafeInteger(offset) || offset < 0) {
        throw Error('Continue feature_package list with the returned snapshot and offset.');
      }
    }
    this.check(action,conversationId);
    const previewSource=action==='preview'?await captureFeatureDirectory(args.path||'.',{resolveTarget}):null;
    if(previewSource)args.path=previewSource.root;
    if(!['prepare','discard','activate','rollback'].includes(action)&&!await this.approve({title:'Use a feature package?',conversationId,requireConfirmation:action==='enable',action:{kind:['list','preview','source'].includes(action)?'read':'execute',tool:'feature_package',target:String(args.path||args.id||args.previewId||'installed packages')},detail:JSON.stringify(args)}))throw Error('Feature package access declined.');
    this.check(action,conversationId);
    let value = action === 'list' ? await this.view({content: false})
      : action === 'prepare' ? this.prepare(args.files, conversationId)
      : action === 'source' ? await this.source(args, conversationId)
      : action === 'discard' ? this.discard(args.previewId, conversationId)
      : action === 'preview' ? await this.preview(args.path, conversationId, {source: previewSource})
      : action === 'activate' ? await this.activate(args.previewId, conversationId)
      : await this.change(args.id, action, conversationId);
    if (Array.isArray(value)) {
      value = value.map(({panel, values, ...metadata}) => metadata);
    }
    const text = JSON.stringify(value);
    return action === 'list' ? featureListResult(text, args, conversationId) : textResult(text);
  }
}
