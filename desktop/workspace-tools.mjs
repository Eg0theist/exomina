import {workspaceSqliteInput,SQLITE_SCHEMA,inspectWorkspaceSqlite,SQLITE_LIMITS} from './workspace-sqlite.mjs';
import {writeFile,readdir,realpath,stat,lstat,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {RND_FULL_SUITE_SECONDS,rndFullSuiteCommand,rndUnchangedTestScripts} from './rnd-execution.mjs';
import {workspaceZipInput,inspectWorkspaceZip,ZIP_LIMITS} from './workspace-zip.mjs';
import {normalizedPath,pathsEqual,pathWithin} from './path-policy.mjs';
import {assertDiskSpace,WRITE_RESERVE_BYTES} from './disk-guard.mjs';
import {readWorkspaceInput} from './workspace-file-input.mjs';
import {decodeLocalText, decodeStrictUtf8} from './local-text.mjs';
import {workspaceFindInput,workspaceTextFingerprint,findWorkspaceText} from './workspace-text-find.mjs';
import {workspaceTableInput,selectWorkspaceTable} from './workspace-table.mjs';
import {workspaceJsonInput,selectWorkspaceJson} from './workspace-json.mjs';
import {
  fitWorkspaceTextPage, WORKSPACE_INLINE_BYTES, WORKSPACE_SELECTION_BYTES,
  workspaceTextResult as textResult, workspaceTextResultFits,
} from './workspace-text-result.mjs';
import {captureRunWorkspace,assertRunWorkspace} from './run-workspace.mjs';
import {withWorkspaceWrite,prepareWorkspaceWrite,workspaceWriteFailure} from './workspace-file-write.mjs';
import {createShellLogStore,formatShellResult,SHELL_DEFAULT_INLINE_BYTES} from './shell-output.mjs';

const within=pathWithin;
const sameDirectory=pathsEqual;
const WORKSPACE_LIST_LIMIT = 500;
const WORKSPACE_LIST_MIN_BYTES = 4096;
const WINDOWS_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
function assertSafeLocalPath(value, platform) {
  if (platform !== 'win32') return;
  const trimmed = String(value || '').trim();
  if (/^(?:\\\\|\/\/)/.test(trimmed)) throw Error('Network and device paths are not supported.');
  const colonAt = trimmed.indexOf(':', /^[a-z]:/i.test(trimmed) ? 2 : 0);
  if (colonAt >= 0) throw Error('Alternate data streams are not supported.');
  const segments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (segments.some(seg => WINDOWS_DEVICE_RE.test(seg))) throw Error('Reserved device paths are not supported.');
}
const definitions = [
  {
    name: 'workspace_list',
    description: `List up to ${WORKSPACE_LIST_LIMIT} entries in an approved workspace folder (or an explicit absolute local folder under chat permissions). `
      + 'Continue with nextOffset as offset and keep the same filter and sort. '
      + 'Use offset:0 to start paging a partial listing that has no cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {type: 'string', description: 'Relative workspace directory (defaults to .) or explicit absolute local folder path under chat permissions.'},
        offset: {type: 'integer', minimum: 0, description: 'Zero-based entry offset.'},
        limit: {type: 'integer', minimum: 1, maximum: WORKSPACE_LIST_LIMIT},
        filter: {type: 'string', maxLength: 200, description: 'Case-insensitive name substring.'},
        sort: {type: 'string', enum: ['name', 'kind']},
        maxBytes: {
          type: 'integer', minimum: WORKSPACE_LIST_MIN_BYTES, maximum: WORKSPACE_SELECTION_BYTES,
          description: 'Maximum serialized UTF-8 response bytes. Defaults to 65536.',
        },
      },
      additionalProperties: false,
    },
  },
  {name:'workspace_read',description:'Read a file (workspace path, or an explicit absolute local path under chat permissions; 8 MiB text/SQLite max, 32 MiB ZIP32 max) in 64 KiB pages after approval. Ordinary text returns sha256 plus UTF-16 offset/nextOffset or 1-based startLine/endLine ranges. Optional single-mode selectors: find (literal search), json:{pointers} (RFC6901), table:{delimiter,...} (CSV/TSV), zip:{} or zip:{entry}, sqlite:{} or sqlite:{table}. Pass expectedSha256 to guard against file changes.',inputSchema:{type:'object',properties:{path:{type:'string'},startLine:{type:'integer',minimum:1,description:'1-based first line (inclusive); cannot combine with offset or sub-modes.'},endLine:{type:'integer',minimum:1,description:'1-based last line (inclusive).'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:64000},find:{type:'string',minLength:1,maxLength:256},json:{type:'object',properties:{pointers:{type:'array',minItems:1,maxItems:16,uniqueItems:true,items:{type:'string',maxLength:512}}},required:['pointers'],additionalProperties:false},table:{type:'object',properties:{delimiter:{type:'string',enum:[',','\t',';']},fromRow:{type:'integer',minimum:1},maxRows:{type:'integer',minimum:1,maximum:20},columns:{type:'array',minItems:1,maxItems:32,uniqueItems:true,items:{type:'integer',minimum:1,maximum:1024}},equals:{type:'object',properties:{column:{type:'integer',minimum:1,maximum:1024},value:{type:'string',maxLength:256}},required:['column','value'],additionalProperties:false}},required:['delimiter'],additionalProperties:false},zip:{type:'object',properties:{entry:{type:'integer',minimum:1,maximum:10000},fromEntry:{type:'integer',minimum:1,maximum:10001},maxEntries:{type:'integer',minimum:1,maximum:20},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:2,maximum:16000}},additionalProperties:false},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['path'],additionalProperties:false}},
  {name:'workspace_write',description:'Write a UTF-8 file inside the chosen workspace or an approved project folder after approval. An existing file is backed up first.',inputSchema:{type:'object',properties:{path:{type:'string'},text:{type:'string'}},required:['path','text'],additionalProperties:false}},
  {name:'workspace_edit',description:'Edit an existing UTF-8 text file inside the chosen workspace or an approved project folder by replacing exact matching text after approval. Fails if old_text is missing or ambiguous unless replace_all is true. Existing contents are backed up first.',inputSchema:{type:'object',properties:{path:{type:'string'},old_text:{type:'string',minLength:1},new_text:{type:'string'},replace_all:{type:'boolean'},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$',description:'Optional raw-byte fingerprint precondition.'}},required:['path','old_text','new_text'],additionalProperties:false}},
  {name:'workspace_shell',description:'Run a terminal command from the workspace after approval. It runs with your account permissions, not an OS sandbox.',inputSchema:{type:'object',properties:{command:{type:'string'},timeoutSeconds:{type:'integer',minimum:1,maximum:120}},required:['command'],additionalProperties:false}}
];
const sqliteReadDefinition=definitions.find(item=>item.name==='workspace_read');
sqliteReadDefinition.inputSchema.properties.sqlite=SQLITE_SCHEMA;

function selectWorkspaceListing(entries, {offset, limit, filter, sort, custom, maxBytes}) {
  const kinds = ['directory', 'link', 'file'];
  const rank = entry => entry.isDirectory() ? 0 : entry.isSymbolicLink() ? 1 : 2;
  const project = entry => ({name: entry.name, kind: kinds[rank(entry)]});
  const compareNames = (a, b) => a.name.localeCompare(b.name);
  const needle = filter ? filter.toLocaleLowerCase() : '';
  const matches = filter
    ? entries.filter(entry => entry.name.toLocaleLowerCase().includes(needle))
    : entries;
  const total = matches.length;
  const count = Math.min(limit, Math.max(0, total - offset));
  const page = (rows, paged) => {
    const returned = rows.length;
    const result = textResult(rows);
    const nextOffset = offset + returned < total ? offset + returned : null;
    if (paged && (nextOffset !== null || offset > 0 || filter)) {
      result.content.push({
        type: 'text',
        text: JSON.stringify({offset, returned, total, nextOffset, ...(filter ? {filter} : {})}),
      });
    } else if (!paged && nextOffset !== null) {
      result.content.push({
        type: 'text',
        text: `Folder listing is partial. Returned ${returned} of ${total} observed entries.`,
      });
    }
    return result;
  };
  const fits = result => Buffer.byteLength(JSON.stringify(result)) <= maxBytes;
  if (!custom) {
    const legacy = page(matches.slice(0, count).map(project), false);
    if (fits(legacy)) {
      return legacy;
    }
  }

  // Continue a byte-limited default page in the same name order as an offset read.
  let rows = [];
  if (count > 0 && sort === 'kind') {
    const groups = kinds.map(() => []);
    for (const entry of matches) {
      groups[rank(entry)].push(entry);
    }
    const stop = offset + count;
    let start = 0;
    for (const [kindIndex, group] of groups.entries()) {
      const end = start + group.length;
      if (offset < end && start < stop) {
        group.sort(compareNames);
        const first = Math.max(0, offset - start);
        const last = Math.min(group.length, stop - start);
        for (let index = first; index < last; index++) {
          rows.push({name: group[index].name, kind: kinds[kindIndex]});
        }
      }
      start = end;
    }
  } else if (count > 0) {
    // matches owns the fresh readdir array or the filtered copy.
    matches.sort(compareNames);
    rows = matches.slice(offset, offset + count).map(project);
  }
  // The wire cannot be smaller than the names alone. Skip prefixes that
  // cannot fit before serializing them, then check the exact escaped reply.
  let maxRows = rows.length;
  let nameBytes = 0;
  for (let index = 0; index < maxRows; index++) {
    nameBytes += Buffer.byteLength(rows[index].name);
    if (nameBytes > maxBytes) {
      maxRows = Math.max(1, index);
      break;
    }
  }
  const requested = page(maxRows === rows.length ? rows : rows.slice(0, maxRows), true);
  if (fits(requested)) {
    return requested;
  }

  // Shorter pages have numeric cursors and grow with each row.
  let left = 1, right = maxRows - 1, best;
  while (left <= right) {
    const middle = Math.floor((left + right) / 2);
    const candidate = page(rows.slice(0, middle), true);
    if (fits(candidate)) {
      best = candidate;
      left = middle + 1;
    } else {
      right = middle - 1;
    }
  }
  if (!best) {
    throw Error('A folder entry exceeds the listing byte limit.');
  }
  return best;
}

function binaryFileError(filePath, bytes) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const hasMagic = (...sig) => bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);
  if (hasMagic(0x89, 0x50, 0x4e, 0x47) || hasMagic(0xff, 0xd8, 0xff)
      || (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP')
      || ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) {
    return Error('This looks like a binary file (image). Use image_read or attach it as a chat image instead.');
  }
  if ((bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') || ext === '.wav') {
    return Error('This looks like a binary file (WAV audio). Use audio_inspect to measure it.');
  }
  if (hasMagic(0x50, 0x4b, 0x03, 0x04) || ext === '.zip') {
    return Error('This looks like a binary file (ZIP archive). Read it with workspace_read using zip:{}.');
  }
  if ((bytes.length >= 16 && bytes.subarray(0, 16).toString('ascii') === 'SQLite format 3\0') || ['.sqlite', '.sqlite3', '.db'].includes(ext)) {
    return Error('This looks like a binary file (SQLite database). Read it with workspace_read using sqlite:{}.');
  }
  if (ext === '.asar') {
    return Error('This looks like a binary file (Electron ASAR archive). Use analysis_select and analysis_read to inspect it.');
  }
  if ((hasMagic(0x4d, 0x5a) && ['.exe', '.dll', '.sys', '.ocx'].includes(ext)) || ['.exe', '.dll'].includes(ext)) {
    return Error('This looks like a binary file (Windows executable/library). Use analysis_select and ghidra_query to inspect it.');
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return Error('This looks like a binary file (PDF document). Extract text with a PDF tool or attach it directly.');
  }
  return Error('This looks like a binary file. Choose a format-specific inspector (zip:{}, sqlite:{}, image_read, audio_inspect or analysis_select) instead of plain text reading.');
}

function selectLineRange(data, {
  path: filePath, sha256, startLine, endLine = Infinity, inlineBytes,
}) {
  const ends = [];
  const maxUnits = inlineBytes ?? WORKSPACE_SELECTION_BYTES;
  let totalLines = 0, lineStart = 0, first = 0;
  // Count every line, but keep only candidate ends. A normalized CRLF
  // still occupies at least two bytes when escaped as LF.
  for (let at = 0; at <= data.length; at++) {
    const unit = data.charCodeAt(at);
    if (unit !== 10 && unit !== 13 && at !== data.length) {
      continue;
    }
    totalLines++;
    if (totalLines === startLine) {
      first = lineStart;
    }
    if (totalLines >= startLine && totalLines <= endLine
        && at - first <= maxUnits) {
      ends.push(at);
    }
    if (unit === 13 && data.charCodeAt(at + 1) === 10) {
      at++;
    }
    lineStart = at + 1;
  }

  const page = count => {
    const last = startLine + count - 1;
    return {
      path: filePath, sha256, startLine, endLine: last, totalLines,
      text: count ? data.slice(first, ends[count - 1]).replace(/\r\n?/g, '\n') : '',
      nextStartLine: last < totalLines ? last + 1 : null,
    };
  };
  const full = page(ends.length);
  if ((ends.length || startLine > totalLines) && workspaceTextResultFits(full, inlineBytes)) {
    return full;
  }
  // Only the full candidate can end at EOF. Shorter prefixes always have
  // numeric cursors, and their serialized size grows with each line.
  let low = 1, high = ends.length - 1, best;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const candidate = page(count);
    if (workspaceTextResultFits(candidate, inlineBytes)) {
      best = candidate;
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  const limitLabel = inlineBytes === undefined ? '64 KiB' : inlineBytes + '-byte inline';
  if (!best) {
    if (startLine > totalLines) {
      throw Error(`Line range metadata exceeds the ${limitLabel} response limit.`);
    }
    throw Error(`Line ${startLine} exceeds the ${limitLabel} response limit. `
      + 'Read it with offset and limit instead.');
  }
  return best;
}
export function workspaceShell(platform,command,{systemRoot=process.env.SystemRoot||'C:\\Windows'}={}){
  if(platform==='win32')return {executable:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),args:['-NoLogo','-NoProfile','-NonInteractive','-Command','[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; '+command],label:'PowerShell'};
  if(['darwin','linux'].includes(platform))return {executable:'/bin/sh',args:['-c',command],label:'POSIX shell'};
  throw Error('Workspace terminal commands are not available on this operating system.');
}
export class WorkspaceTools {
  constructor({dataDir,privateDirs=[],shellLogBaseDir,getSettings,approve,platform=process.platform,spawnImpl=spawn,killImpl=process.kill.bind(process),rndLane=()=>null,outsideReadMode=()=>'none'}){Object.assign(this,{dataDir,privateDirs,getSettings,approve,platform,spawnImpl,killImpl,rndLane,outsideReadMode});this.processes=new Map();this.zipReads=new Map();this.sqliteReads=new Map();this.shellLogStore=createShellLogStore({baseDir:shellLogBaseDir,excludePrivate:actual=>this.excludePrivate(actual)});}
  get definitions(){return definitions;}
  async excludePrivate(actual){
    const resolved=normalizedPath(actual);
    const core=normalizedPath(await realpath(this.dataDir));
    if(within(core,resolved)&&!within(path.join(core,'workspace'),resolved))throw Error('Exomina account stores and app data are outside the file tools.');
    for(const directory of this.privateDirs){
      if(sameDirectory(directory,this.dataDir))continue;
      let privateRoot;try{privateRoot=normalizedPath(await realpath(directory));}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(within(privateRoot,resolved))throw Error('Exomina account stores and app data are outside the file tools.');
    }
  }
  async target(value,writing=false){return (await this.fileTarget(value,writing)).file;}
  async approvedRoots(){
    const settings=this.getSettings()||{};
    const primary=await realpath(settings.workspace);
    const roots=[primary];
    const extras=Array.isArray(settings.additionalWorkspaces)?settings.additionalWorkspaces:[];
    for(const entry of extras){
      if(typeof entry!=='string'||!entry.trim()||!path.isAbsolute(entry))continue;
      try{
        const resolved=await realpath(entry);
        if(!(await stat(resolved)).isDirectory())continue;
        await this.excludePrivate(resolved);
        if(!roots.some(existing=>sameDirectory(existing,resolved)))roots.push(resolved);
      }catch{ /* Skip invalid, missing, or private extra roots. */ }
    }
    return {primary,roots};
  }
  async fileTarget(value,writing=false,{conversationId}={}){
    if(typeof value!=='string'||value.length>4000||value.includes('\0'))throw Error('Provide a relative workspace path.');
    assertSafeLocalPath(value,this.platform);
    const {primary,roots}=await this.approvedRoots();
    let root=primary,file=path.resolve(primary,value);
    let outsideWorkspace=false,requireConfirmation=false,shellLog=false;
    if(!within(root,file)&&path.isAbsolute(value)){
      const abs=path.resolve(value);
      const matched=roots.find(candidate=>within(candidate,abs));
      if(matched){root=matched;file=abs;}
    }
    if(!within(root,file)&&!writing&&path.isAbsolute(value)&&this.shellLogStore){
      try{
        const resolvedLog=await realpath(path.resolve(value));
        assertSafeLocalPath(resolvedLog,this.platform);
        await this.excludePrivate(resolvedLog);
        if(this.shellLogStore.isAllowed(resolvedLog,conversationId)){
          file=resolvedLog;root=path.dirname(resolvedLog);shellLog=true;
        }
      }catch{/* Fall through to standard outside-workspace handling. */}
    }
    if(!within(root,file)){
      const outsideMode=!writing&&path.isAbsolute(value)?this.outsideReadMode(conversationId):'none';
      if(outsideMode!=='allow'&&outsideMode!=='ask')throw Error('The path is outside the chosen workspace.');
      file=path.resolve(value);
      outsideWorkspace=true;
      requireConfirmation=outsideMode==='ask';
    }
    if(this.platform==='win32'&&file.includes(':',3))throw Error('Alternate data streams are not supported.');
    const protectedRoot=path.resolve(this.dataDir);const defaultWorkspace=path.join(protectedRoot,'workspace');
    if(within(protectedRoot,file)&&!within(defaultWorkspace,file))throw Error('Exomina account stores and app data are outside the file tools.');
    if(this.privateDirs.some(dir=>!sameDirectory(dir,this.dataDir)&&within(path.resolve(dir),file)))throw Error('Exomina account stores and app data are outside the file tools.');
    let ancestor=writing?path.dirname(file):file,actual;
    // Project missing write parents through the nearest existing directory.
    // An unresolved link or an ordinary file is not a creatable parent.
    while(true){
      try{
        const resolved=await realpath(ancestor);
        if(outsideWorkspace){
          assertSafeLocalPath(resolved,this.platform);
          await this.excludePrivate(resolved);
          const info=await stat(resolved);
          root=info.isDirectory()?resolved:path.dirname(resolved);
          actual=resolved;break;
        }
        if(!within(root,resolved))throw Error('This path follows a link outside the workspace.');
        await this.excludePrivate(resolved);
        if(writing&&!(await stat(resolved)).isDirectory())throw Error('The destination parent is not a directory.');
        actual=path.resolve(resolved,path.relative(ancestor,file));break;
      }catch(error){
        if(error.code!=='ENOENT'||!writing)throw error;
        const entry=await lstat(ancestor).catch(failure=>{if(failure.code!=='ENOENT')throw failure;});
        if(entry?.isSymbolicLink())throw Error('This path follows a link that cannot be resolved safely.');
        const parent=path.dirname(ancestor);if(parent===ancestor)throw error;ancestor=parent;
      }
    }
    // Existing destinations must also resolve within the workspace.
    if(writing){
      try{
        actual=await realpath(file);
        if(!within(root,actual))throw Error('This file links outside the workspace.');
      }catch(error){
        if(error.code!=='ENOENT')throw error;
        const entry=await lstat(file).catch(failure=>{if(failure.code!=='ENOENT')throw failure;});
        if(entry?.isSymbolicLink())throw Error('This file follows a link that cannot be resolved safely.');
      }
    }
    if(!outsideWorkspace&&!within(root,actual))throw Error('The path is outside the chosen workspace.');
    await this.excludePrivate(actual);
    if(shellLog){
      if(!this.shellLogStore?.isAllowed(actual,conversationId))throw Error('The shell log is no longer available.');
    }else if(outsideWorkspace){
      const currentMode=this.outsideReadMode(conversationId);
      if(currentMode!=='allow'&&currentMode!=='ask')throw Error('The path is outside the chosen workspace.');
      if(!requireConfirmation&&currentMode==='ask')throw Error('The workspace or file target changed. Retry in the selected folder.');
    }else{
      const currentRoots=(await this.approvedRoots()).roots;
      if(!currentRoots.some(candidate=>sameDirectory(root,candidate)))throw Error('The workspace or file target changed. Retry in the selected folder.');
    }
    return {root,file,actual,outsideWorkspace,requireConfirmation,shellLog};
  }
  async assertFileTarget(value,writing,expected,options){
    const current=await this.fileTarget(value,writing,options);
    if(Boolean(current.outsideWorkspace)!==Boolean(expected.outsideWorkspace)||Boolean(current.shellLog)!==Boolean(expected.shellLog)||(!expected.requireConfirmation&&current.requireConfirmation)||!sameDirectory(current.root,expected.root)||!sameDirectory(current.actual,expected.actual))throw Error('The workspace or file target changed. Retry in the selected folder.');
  }
  async call(name,args={},conversationId){
    if(!definitions.some(item=>item.name===name))throw Error('Unknown workspace tool.');
    if(name==='workspace_shell')return this.shell(args,conversationId,{inlineBytes:args[WORKSPACE_INLINE_BYTES],compactOutput:true});
    if(name==='workspace_edit')return this.editFile(args,conversationId);
    const inlineBytes = args[WORKSPACE_INLINE_BYTES];
    const sqliteOptions=name==='workspace_read'?workspaceSqliteInput(args):null;
    if (sqliteOptions) {
      return this.readSqlite(args.path, sqliteOptions, conversationId, inlineBytes);
    }
    const jsonOptions=name==='workspace_read'?workspaceJsonInput(args):null;
    const zipOptions=name==='workspace_read'?workspaceZipInput(args):null;
    if (zipOptions) {
      return this.readZip(args.path, zipOptions, conversationId, inlineBytes);
    }
    const findOptions=name==='workspace_read'?workspaceFindInput(args):null;
    const tableOptions=name==='workspace_read'?workspaceTableInput(args):null;
    let lineRange=null;
    if(name==='workspace_read'&&(args.startLine!==undefined||args.endLine!==undefined)){
      if(args.offset!==undefined||args.limit!==undefined||findOptions?.find!==undefined||jsonOptions||tableOptions||zipOptions||sqliteOptions){
        throw Error('Line range selection (startLine/endLine) cannot be combined with offset, limit, find, json, table, zip or sqlite.');
      }
      const startLine=args.startLine===undefined?1:args.startLine;
      const endLine=args.endLine;
      if(!Number.isSafeInteger(startLine)||startLine<1)throw Error('startLine must be a positive 1-based integer.');
      if(endLine!==undefined&&(!Number.isSafeInteger(endLine)||endLine<startLine))throw Error('endLine must be an integer greater than or equal to startLine.');
      lineRange={startLine,endLine};
    }
    let listOptions=null;
    if (name === 'workspace_list') {
      const {
        offset = 0, limit = WORKSPACE_LIST_LIMIT, filter = '', sort = null,
        maxBytes = WORKSPACE_SELECTION_BYTES,
      } = args;
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw Error('Provide a nonnegative integer offset.');
      }
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > WORKSPACE_LIST_LIMIT) {
        throw Error(`Provide a limit between 1 and ${WORKSPACE_LIST_LIMIT}.`);
      }
      if (typeof filter !== 'string' || filter.length > 200) {
        throw Error('Provide a filter substring of up to 200 characters.');
      }
      if (sort !== null && !['name', 'kind'].includes(sort)) {
        throw Error('Sort must be "name" or "kind".');
      }
      if (!Number.isSafeInteger(maxBytes)
          || maxBytes < WORKSPACE_LIST_MIN_BYTES || maxBytes > WORKSPACE_SELECTION_BYTES) {
        throw Error(`Use a listing byte limit from ${WORKSPACE_LIST_MIN_BYTES}`
          + ` to ${WORKSPACE_SELECTION_BYTES}.`);
      }
      const custom = args.offset !== undefined || args.limit !== undefined
        || filter !== '' || sort !== null;
      listOptions = {offset, limit, filter, sort, custom, maxBytes};
    }
    // Keep request values and the approved destination through every wait. A
    // second valid path is not necessarily the path this action was approved for.
    const writing=name==='workspace_write',value=args.path||(name==='workspace_list'?'.':''),inputText=args.text;
    const offset=Math.max(0,Math.floor(Number(args.offset)||0)),limit=Math.min(64000,Math.max(1,Math.floor(Number(args.limit)||16000)));
    const listingWorkspace=name==='workspace_list'?this.getSettings().workspace:null;
    const target=await this.fileTarget(value,writing,{conversationId}),file=target.actual;
    const current=()=>this.assertFileTarget(value,writing,target,{conversationId});
    // A canonical pathname can name a replacement directory after approval.
    // Keep both the selected root and the actual listing directory identities;
    // ordinary edits to their children do not invalidate these bindings.
    let listingRoot,listingTarget;
    if(name==='workspace_list'){
      const isPrimary=sameDirectory(await realpath(listingWorkspace),target.root);
      listingRoot=await captureRunWorkspace({
        workspace:isPrimary?listingWorkspace:target.root,
        getWorkspace:()=>isPrimary?this.getSettings().workspace:((this.getSettings()?.additionalWorkspaces||[]).find(entry=>{try{return sameDirectory(entry,target.root);}catch{return false;}})||target.root),
      });
      if(!sameDirectory(listingRoot.workspace,target.root))throw Error('The workspace or folder target changed. Retry in the selected folder.');
      listingTarget=await captureRunWorkspace({workspace:file});
      await current();await assertRunWorkspace(listingRoot);await assertRunWorkspace(listingTarget);
    }
    let content;
    if(writing){if(typeof inputText!=='string'||Buffer.byteLength(inputText,'utf8')>1024*1024)throw Error('Write at most 1 MiB of UTF-8 text per call.');content=inputText;}
    const detail=writing?`${target.file}\n\nWrite ${Buffer.byteLength(content,'utf8')} bytes. Existing contents will be backed up.\n\n${content}`:target.file;
    const title=writing?'Allow file write?'
      :name==='workspace_read'?(target.outsideWorkspace?'Allow reading file outside workspace?':'Allow file read?')
      :(target.outsideWorkspace?'Allow listing folder outside workspace?':'Allow folder listing?');
    if(!await this.approve({
      title,detail,conversationId,
      ...(target.outsideWorkspace?{action:{kind:'read',tool:name,target:target.file},input:{path:target.file}}:{}),
      ...(target.requireConfirmation?{requireConfirmation:true}:{}),
    }))throw Error('You declined this workspace action.');
    // Detect link/root changes, then use the captured canonical destination for
    // IO. This does not freeze file contents or prevent concurrent replacement
    // of components in that canonical path after a check.
    await current();
    if(name==='workspace_list'){
      await assertRunWorkspace(listingRoot);await assertRunWorkspace(listingTarget);
      const entries=await readdir(file,{withFileTypes:true});
      // Do not publish a listing from a directory replaced during IO. Check the
      // captured canonical target, preserving final-IO lexical-alias behavior.
      await this.excludePrivate(file);await assertRunWorkspace(listingTarget);await assertRunWorkspace(listingRoot);
      return selectWorkspaceListing(entries, listOptions);
    }
    if(name==='workspace_read'){
      const {bytes}=await readWorkspaceInput(value,{maxBytes:8*1024*1024,limitMessage:'This text file exceeds the 8 MiB reading limit.',
        resolveTarget:async()=>{await current();return target;}});
      const sha256=workspaceTextFingerprint(bytes,findOptions.expectedSha256);
      const data=decodeLocalText(bytes,{utf8:jsonOptions?'strict':'replace'});if(data.includes('\0'))throw binaryFileError(value,bytes);
      const source = {path: value, sha256, inlineBytes};
      if (jsonOptions) {
        const allowUtf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
        return textResult(selectWorkspaceJson(data, jsonOptions, {...source, allowUtf8Bom}));
      }
      if (tableOptions) {
        return textResult(selectWorkspaceTable(data, tableOptions, source));
      }
      if (findOptions.find !== undefined) {
        return textResult(findWorkspaceText(data, findOptions, source));
      }
      if (lineRange) {
        return textResult(selectLineRange(data, {...source, ...lineRange}));
      }
      return textResult(fitWorkspaceTextPage(data, Math.min(offset, data.length), limit, {
        path: value, sha256, text: '', totalCharacters: data.length, nextOffset: null,
      }, {inlineBytes}));
    }
    return withWorkspaceWrite(file,async()=>{
      await current();
      await assertDiskSpace(path.dirname(file),Buffer.byteLength(content,'utf8'),{label:'Writing this file',reserve:WRITE_RESERVE_BYTES});
      await current();
      const {backup,check}=await prepareWorkspaceWrite(file,{backupDirectory:path.join(this.dataDir,'file-backups'),checkTarget:current});
      await mkdir(path.dirname(file),{recursive:true});await check();
      try{await writeFile(file,content,'utf8');}
      catch(error){throw workspaceWriteFailure(error,{backup,file});}
      return textResult({written:value,bytes:Buffer.byteLength(content,'utf8'),backup});
    });
  }


  async editFile(args, conversationId) {
    const {
      path: value, old_text: oldText, new_text: newText,
      replace_all: replaceAll, expectedSha256,
    } = args || {};
    if (typeof oldText !== 'string' || !oldText.length) {
      throw Error('Provide non-empty old_text to replace.');
    }
    if (typeof newText !== 'string') {
      throw Error('Provide new_text string.');
    }
    if (!oldText.isWellFormed() || !newText.isWellFormed()) {
      throw Error('Use well-formed Unicode for old_text and new_text.');
    }
    if (expectedSha256 !== undefined
        && (typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256))) {
      throw Error('Provide a 64-character lowercase SHA-256 hex fingerprint.');
    }
    const target = await this.fileTarget(value, true), file = target.actual;
    const current = () => this.assertFileTarget(value, true, target);
    const {bytes} = await readWorkspaceInput(value, {
      maxBytes: 1024 * 1024,
      limitMessage: 'Edit files up to 1 MiB of UTF-8 text per call.',
      resolveTarget: async () => {
        await current();
        return target;
      },
    });
    const expectedOriginal = {
      size: bytes.length, sha256: workspaceTextFingerprint(bytes, expectedSha256),
    };
    const data = decodeStrictUtf8(bytes);
    if (data.includes('\0')) {
      throw Error('This looks like a binary file.');
    }
    let count = 0, pos = -1, searchFrom = 0;
    while ((searchFrom = data.indexOf(oldText, searchFrom)) !== -1) {
      if (pos === -1) {
        pos = searchFrom;
      }
      count++;
      searchFrom += oldText.length;
    }
    if (count === 0) {
      if (data.replace(/\r\n/g, '\n').includes(oldText.replace(/\r\n/g, '\n'))) {
        throw Error('old_text was not found due to a line-ending mismatch (CRLF vs LF). '
          + 'Match the file’s exact line endings and retry.');
      }
      throw Error('old_text was not found in the file. '
        + 'Read the current file and retry with exact matching text.');
    }
    if (count > 1 && replaceAll !== true) {
      throw Error('old_text matched ' + count + ' places in the file. '
        + 'Include more surrounding context or pass replace_all: true.');
    }
    const updated = replaceAll === true ? data.split(oldText).join(newText)
      : data.slice(0, pos) + newText + data.slice(pos + oldText.length);
    const outBytes = Buffer.from(updated, 'utf8');
    if (outBytes.length > 1024 * 1024) {
      throw Error('Edited file exceeds the 1 MiB UTF-8 write limit.');
    }
    const detail = target.file + '\n\nReplace ' + count + ' occurrence' + (count === 1 ? '' : 's')
      + '. Existing contents will be backed up.\n\n--- old_text\n'
      + oldText.slice(0, 2000) + '\n+++ new_text\n' + newText.slice(0, 2000);
    if (!await this.approve({title: 'Allow file edit?', detail, conversationId})) {
      throw Error('You declined this workspace action.');
    }
    return withWorkspaceWrite(file, async () => {
      await current();
      await assertDiskSpace(path.dirname(file), outBytes.length, {
        label: 'Editing this file', reserve: WRITE_RESERVE_BYTES,
      });
      await current();
      const {backup, check} = await prepareWorkspaceWrite(file, {
        backupDirectory: path.join(this.dataDir, 'file-backups'),
        checkTarget: current, expectedOriginal,
      });
      await check();
      try {
        await writeFile(file, outBytes);
      } catch (error) {
        throw workspaceWriteFailure(error, {backup, file});
      }
      return textResult({
        edited: value, replacements: count, bytes: outBytes.length,
        sha256: workspaceTextFingerprint(outBytes), backup,
      });
    });
  }

  async readSqlite(value, options, conversationId, inlineBytes) {
    const key=conversationId??Symbol('sqlite-read');
    if(this.sqliteReads.has(key)||this.sqliteReads.size>=2)throw Error('SQLite reading is busy. Wait for the current read.');
    const controller=new AbortController(),signal=controller.signal;this.sqliteReads.set(key,controller);
    const check=()=>{if(signal.aborted)throw Error('SQLite inspection was stopped.');};
    const sameFile=(a,b)=>a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
    try{
      check();const configuredWorkspace=this.getSettings().workspace,target=await this.fileTarget(value,false,{conversationId}),file=target.actual;
      const binding=await captureRunWorkspace({workspace:configuredWorkspace,getWorkspace:()=>this.getSettings().workspace});
      const current=async()=>{
        check();await this.assertFileTarget(value,false,target,{conversationId});await assertRunWorkspace(binding);
        for(const suffix of ['-wal','-shm','-journal']){const sidecar=await lstat(file+suffix).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});if(sidecar)throw Error('SQLite sidecars are present. Export a standalone snapshot before reading.');}
        check();
      };
      await current();
      const approval=this.approve({title:target.outsideWorkspace?'Allow reading file outside workspace?':'Allow file read?',detail:target.file+'\n\nInspect a standalone SQLite snapshot with fixed read-only queries and a temporary copy. No SQL or source database changes.',conversationId,signal,...(target.outsideWorkspace?{action:{kind:'read',tool:'workspace_read',target:target.file},input:{path:target.file}}:{}),...(target.requireConfirmation?{requireConfirmation:true}:{})});
      let onAbort;
      const approved=await Promise.race([approval,new Promise((_resolve,reject)=>{onAbort=()=>reject(Error('SQLite inspection was stopped.'));signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();})]).finally(()=>signal.removeEventListener('abort',onAbort));
      check();if(!approved)throw Error('You declined this workspace action.');
      await current();const before=await stat(file,{bigint:true});if(before.nlink!==1n)throw Error('SQLite snapshots must not have hard links.');
      const {bytes}=await readWorkspaceInput(value,{maxBytes:SQLITE_LIMITS.fileBytes,limitMessage:'SQLite inspection is limited to 8 MiB.',resolveTarget:async()=>{await current();return target;}});
      const result = await inspectWorkspaceSqlite(bytes, options, {
        signal, delivery: {responsePath: value, inlineBytes},
      });
      if(!sameFile(before,await stat(file,{bigint:true}))||(await stat(file,{bigint:true})).nlink!==1n)throw Error('The SQLite source changed while reading. Review its current catalog.');
      await current();const response=textResult({path:value,...result});
      if(Buffer.byteLength(JSON.stringify(response))>SQLITE_LIMITS.resultBytes)throw Error('SQLite response exceeds 64 KiB; select fewer rows or columns.');
      return response;
    }finally{this.sqliteReads.delete(key);}
  }

  async readZip(value, options, conversationId, inlineBytes) {
    const key=conversationId??Symbol('zip-read');
    if(this.zipReads.has(key)||this.zipReads.size>=2)throw Error('ZIP reading is busy. Wait for the current read.');
    const controller=new AbortController(),signal=controller.signal;this.zipReads.set(key,controller);
    const check=()=>{if(signal.aborted)throw Object.assign(Error('ZIP reading was stopped.'),{code:'WORKSPACE_ZIP_STOPPED'});};
    const sameFile=(a,b)=>a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
    try{
      check();const configuredWorkspace=this.getSettings().workspace,target=await this.fileTarget(value,false,{conversationId}),file=target.actual;
      const binding=await captureRunWorkspace({workspace:configuredWorkspace,getWorkspace:()=>this.getSettings().workspace});
      const current=async()=>{check();await this.assertFileTarget(value,false,target,{conversationId});await assertRunWorkspace(binding);check();};
      await current();
      const approval=this.approve({title:target.outsideWorkspace?'Allow reading file outside workspace?':'Allow file read?',detail:target.file+'\n\n'+(options.entry===undefined?'Inspect ZIP catalog':'Read ZIP entry '+options.entry)+' without extracting files.',conversationId,signal,...(target.outsideWorkspace?{action:{kind:'read',tool:'workspace_read',target:target.file},input:{path:target.file}}:{}),...(target.requireConfirmation?{requireConfirmation:true}:{})});
      let onAbort;
      const approved=await Promise.race([approval,new Promise((_resolve,reject)=>{onAbort=()=>reject(Object.assign(Error('ZIP reading was stopped.'),{code:'WORKSPACE_ZIP_STOPPED'}));signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();})]).finally(()=>signal.removeEventListener('abort',onAbort));
      check();if(!approved)throw Error('You declined this workspace action.');
      await current();const before=await stat(file,{bigint:true});
      const {bytes}=await readWorkspaceInput(value,{maxBytes:ZIP_LIMITS.archiveBytes,limitMessage:'ZIP inspection is limited to 32 MiB per archive.',resolveTarget:async()=>{await current();return target;}});
      const result = await inspectWorkspaceZip(bytes, options, {
        path: value, signal, inlineBytes,
      });
      if(!sameFile(before,await stat(file,{bigint:true})))throw Error('The ZIP file changed while reading. Review its current catalog.');
      await current();return textResult(result);
    }finally{this.zipReads.delete(key);}
  }

  async shell(args,conversationId,{processKey=conversationId,signal,onEvent,expectedWorkspace,inlineBytes,compactOutput=false}={}){
    const checkCancelled=()=>{if(signal?.aborted)throw Object.assign(Error('This terminal command was stopped.'),{code:'TERMINAL_CANCELLED'});};
    const observe=event=>{try{onEvent?.(event);}catch{}};
    checkCancelled();
    // Bind approval, execution and deadline to the submitted values before any wait.
    const command=args.command;
    if(typeof command!=='string'||!command.trim()||command.length>16000)throw Error('Provide a command of up to 16,000 characters.');
    const ordinarySeconds=Math.min(120,Math.max(1,Number(args.timeoutSeconds)||60));
    const configuredWorkspace=this.getSettings().workspace,cwd=await realpath(configuredWorkspace);
    // An R&D step runs inside Exomina's own process tree. Its lane narrows the
    // environment and widens only the exact, unchanged full test suite.
    const lane=this.rndLane()||null;
    let fullSuite=lane?.fullSuite===true&&rndFullSuiteCommand(command)&&await rndUnchangedTestScripts(cwd,lane.sourceFolder);
    const shell=workspaceShell(this.platform,command);
    if(expectedWorkspace&&!sameDirectory(cwd,expectedWorkspace))throw Error('The workspace changed after this terminal command was submitted. Retry in the selected folder.');
    await this.excludePrivate(cwd);
    const workspaceBinding=await captureRunWorkspace({workspace:configuredWorkspace,getWorkspace:()=>this.getSettings().workspace});
    if(!sameDirectory(workspaceBinding.workspace,cwd))throw Error('The workspace changed while preparing this terminal command. Retry in the selected folder.');
    checkCancelled();
    const approval=this.approve({title:'Allow terminal command?',detail:`Runs in ${shell.label} with your account permissions and can access beyond this folder.\n\nWorking folder: ${cwd}\n\n${command}`,conversationId,action:{kind:'execute',tool:'workspace_shell',target:command},input:{command,cwd},...(signal?{signal}:{})});
    let abortApproval;
    const approved=await(signal?Promise.race([approval,new Promise((_resolve,reject)=>{abortApproval=()=>reject(Object.assign(Error('This terminal command was stopped.'),{code:'TERMINAL_CANCELLED'}));signal.addEventListener('abort',abortApproval,{once:true});if(signal.aborted)abortApproval();})]).finally(()=>signal.removeEventListener('abort',abortApproval)):approval);
    checkCancelled();
    if(!approved)throw Object.assign(Error('This terminal command was declined or blocked by the current permissions.'),{code:'TERMINAL_DENIED'});
    // The workspace may have changed while the approval was open. Never execute
    // a command in a newly linked or private directory under the earlier grant.
    const current=await realpath(this.getSettings().workspace);if(!sameDirectory(current,cwd))throw Error('The workspace changed while this command awaited approval. Retry in the selected folder.');await this.excludePrivate(current);checkCancelled();
    const env={...process.env};for(const key of Object.keys(env))if(/(?:TOKEN|API_?KEY|AUTHORIZATION|SECRET|PASSWORD|^META_|^MUSE_|^OPENAI_|^ANTHROPIC_|^CODEX_|^CLAUDE_|^GEMINI_|^GOOGLE_|^AWS_|^AZURE_|^KIMI_|^MOONSHOT_|^GITHUB_|^GH_|^COPILOT_|^GROK_|^XAI_|^EXOMINA_|^NODE_OPTIONS$|^BUN_OPTIONS$|^NODE_EXTRA_CA_CERTS$|^NODE_TLS_REJECT_UNAUTHORIZED$|^NODE_DEBUG|^SSLKEYLOGFILE$|^PSModulePath$)/i.test(key))delete env[key];
    if(lane)env.EXOMINA_RND_STEP='1';
    // The test scripts may have changed while approval was open.
    if(fullSuite)fullSuite=await rndUnchangedTestScripts(current,lane.sourceFolder);
    const timeoutSeconds=fullSuite?RND_FULL_SUITE_SECONDS:ordinarySeconds;
    await assertRunWorkspace(workspaceBinding);checkCancelled();
    const child=this.spawnImpl(shell.executable,shell.args,{cwd,env,windowsHide:true,shell:false,detached:this.platform!=='win32',stdio:['ignore','pipe','pipe']});
    this.processes.set(processKey,child);let output='',truncated=false,timedOut=false,cancelled=false;
    // A stopped command can leave descendants (or an orphan the tree kill could
    // not reach) holding its output pipes, so 'close' never arrives. After a
    // short grace period, stop waiting for them instead of hanging the call.
    let settle,grace=null;const finished=new Promise((resolve,reject)=>{settle={resolve,reject};});
    const finishResult=async payload=>{
      if(!compactOutput)return textResult(payload);
      const limit=Number.isSafeInteger(inlineBytes)&&inlineBytes>512?inlineBytes:SHELL_DEFAULT_INLINE_BYTES;
      if(Buffer.byteLength(JSON.stringify(payload),'utf8')<=limit)return textResult(payload);
      const outputLogPath=await this.shellLogStore?.save(payload.output,conversationId);
      return textResult(formatShellResult(payload,{inlineBytes:limit,outputLogPath}));
    };
    const halt=()=>{this.stop(child);if(grace)return;grace=setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();settle.resolve(finishResult({exitCode:child.exitCode,signal:child.signalCode,output,timedOut,truncated,cancelled,abandoned:'Background processes still held the output open after the command was stopped; stopped waiting for them.'}));},this.stopGraceMs??5000);grace.unref?.();};
    const stop=()=>{cancelled=true;halt();};signal?.addEventListener('abort',stop,{once:true});
    if(signal?.aborted)stop();
    observe({type:'start',cwd,timeoutSeconds});
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    const read=chunk=>{const text=String(chunk),remaining=2*1024*1024-output.length;if(remaining>0){const accepted=text.slice(0,remaining);output+=accepted;observe({type:'output',text:accepted});}if(text.length>remaining&&!truncated){truncated=true;halt();}};
    child.stdout.on('data',read);child.stderr.on('data',read);
    const timer=setTimeout(()=>{timedOut=true;halt()},timeoutSeconds*1000);
    const fail=error=>{this.stop(child);settle.reject(error);};child.on('error',fail);child.stdout.on('error',fail);child.stderr.on('error',fail);child.on('close',(exitCode,exitSignal)=>settle.resolve(finishResult({exitCode,signal:exitSignal,output,timedOut,truncated,cancelled})));
    try{return await finished;}
    finally{clearTimeout(timer);clearTimeout(grace);signal?.removeEventListener('abort',stop);if(this.processes.get(processKey)===child)this.processes.delete(processKey);}
  }
  stop(child){
    if(!child)return;
    if(this.platform==='win32'){
      if(child.exitCode!=null||child.signalCode)return;
      if(child.pid){const killer=this.spawnImpl(path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{windowsHide:true,shell:false,stdio:'ignore'});killer.on('error',()=>child.kill());}
      else child.kill();
      return;
    }
    // The shell may have exited while background descendants still own its
    // pipes. Keep targeting the run's detached group until shell() closes.
    // Like Windows taskkill /f, Stop/deadline must also terminate commands that
    // ignore graceful signals; no delayed signal can hit a reused process ID.
    if(Number.isInteger(child.pid)&&child.pid>0){try{this.killImpl(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}}
    else child.kill('SIGKILL');
  }
  cancel(id){this.stop(this.processes.get(id));this.zipReads.get(id)?.abort();this.sqliteReads.get(id)?.abort();}
  close(){for(const child of this.processes.values())this.stop(child);for(const read of this.zipReads.values())read.abort();for(const read of this.sqliteReads.values())read.abort();this.shellLogStore?.close();}
}
