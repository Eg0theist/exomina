// The background terminal host must not run from Exomina's program folder.
// Windows cannot rename a folder while a program inside it is running, and the
// updater swaps the whole program folder. So the host runs from a private,
// content-addressed copy: the verified bundled Node.js runtime plus the few
// modules the host imports. Every file is hashed against its source before use.
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile,readdir,mkdir,rename,rm,lstat} from 'node:fs/promises';

export const EXECUTION_RUNTIME_MODULES=['execution-daemon.mjs','execution-host.mjs','execution-protocol.mjs','terminal-pty.mjs','terminal-resources.mjs','terminal-startup.mjs','path-policy.mjs'];
export const EXECUTION_RUNTIME_PACKAGES=['@lydell/node-pty','@lydell/node-pty-win32-x64'];
const MAX_FILE=128*1024*1024,MAX_FILES=400;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const unpacked=value=>value.replace(/app\.asar(?=[\\/])/u,'app.asar.unpacked');
const exists=async file=>{try{await lstat(file);return true;}catch{return false;}};

async function packageFiles(directory,relative=''){
  const out=[];for(const entry of await readdir(path.join(directory,relative),{withFileTypes:true})){
    const name=path.join(relative,entry.name);if(entry.isSymbolicLink())throw Error('The terminal runtime cannot include links.');
    if(entry.isDirectory())out.push(...await packageFiles(directory,name));else if(entry.isFile())out.push(name);
    if(out.length>MAX_FILES)throw Error('The terminal runtime package is unexpectedly large.');
  }return out;
}

/** Lists source → runtime-relative pairs. Native packages come from the
 * unpacked folder when present, because a plain Node.js host cannot read asar. */
export async function executionRuntimeSources({desktopDir=fileURLToPath(new URL('.',import.meta.url)),node}){
  const appRoot=path.dirname(desktopDir),entries=[{source:node,target:'node.exe'}];
  for(const name of EXECUTION_RUNTIME_MODULES)entries.push({source:path.join(desktopDir,name),target:path.join('desktop',name)});
  for(const name of EXECUTION_RUNTIME_PACKAGES){
    const packed=path.join(appRoot,'node_modules',name),directory=await exists(unpacked(packed))?unpacked(packed):packed;
    for(const file of await packageFiles(directory))entries.push({source:path.join(directory,file),target:path.join('node_modules',name,file)});
  }
  return entries;
}

async function hashed(entries){
  const files=[];for(const entry of entries){const bytes=await readFile(entry.source);if(bytes.length>MAX_FILE)throw Error('A terminal runtime file is too large.');files.push({...entry,bytes,sha256:sha(bytes)});}
  files.sort((a,b)=>a.target.localeCompare(b.target));
  const digest=sha(files.map(file=>file.target.replaceAll('\\','/')+'\0'+file.sha256).join('\n'));
  return {files,digest};
}

async function matches(directory,files){
  for(const file of files){const target=path.join(directory,file.target);try{const info=await lstat(target);if(!info.isFile()||info.isSymbolicLink()||info.size!==file.bytes.length||sha(await readFile(target))!==file.sha256)return false;}catch{return false;}}
  return true;
}

const SLOT_NAME = /^[a-f0-9]{24}$/;
const TRASH_NAME = /^\.trash-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DAEMON = 'desktop/execution-daemon.mjs';
const RUNTIME_FILES = new Set(['node.exe', ...EXECUTION_RUNTIME_MODULES.map(v => 'desktop/' + v)]);
const PACKAGE_DIRS = EXECUTION_RUNTIME_PACKAGES.map(name => 'node_modules/' + name);
const RUNTIME_DIRS = new Set([
  'desktop', 'node_modules', ...PACKAGE_DIRS, ...PACKAGE_DIRS.map(dir => path.posix.dirname(dir)),
]);
const MAX_LAYOUT_ENTRIES = 2_000;

async function ordinaryDirectory(directory) {
  const entry = await lstat(directory);
  return entry.isDirectory() && !entry.isSymbolicLink();
}

// Recognize historical copies without reading their executables or adding a marker.
// Package contents may vary by release. Their declared package roots stay fixed.
async function runtimeLayout(directory) {
  const folders = [''];
  let count = 0, hasNode = false, hasDaemon = false;
  for (const relative of folders) {
    const folder = path.join(directory, relative);
    if (!await ordinaryDirectory(folder)) {
      return null;
    }
    const entries = await readdir(folder, {withFileTypes: true});
    for (const entry of entries) {
      if (++count > MAX_LAYOUT_ENTRIES || entry.isSymbolicLink()) {
        return null;
      }
      const name = relative ? relative + '/' + entry.name : entry.name;
      const insidePackage = PACKAGE_DIRS.some(dir => name.startsWith(dir + '/'));
      if (entry.isDirectory() && (RUNTIME_DIRS.has(name) || insidePackage)) {
        folders.push(name);
        continue;
      }
      if (!entry.isFile() || (!RUNTIME_FILES.has(name) && !insidePackage)) {
        return null;
      }
      hasNode ||= name === 'node.exe';
      hasDaemon ||= name === DAEMON;
    }
  }
  return {complete: hasNode && hasDaemon};
}

/** Prune recognizable retired copies. Rename first so a shared or locked
 * runtime remains at its original path if Windows refuses to move it. */
export async function pruneExecutionRuntimes(base, keep = []) {
  let entries;
  try {
    if (!await ordinaryDirectory(path.dirname(base)) || !await ordinaryDirectory(base)) {
      return [];
    }
    entries = await readdir(base, {withFileTypes: true});
  } catch {
    return [];
  }
  const kept = new Set(keep);
  const removed = [];
  for (const entry of entries) {
    const name = entry.name;
    const alreadyRetired = TRASH_NAME.test(name);
    // Staging folders have a separate owner. Leave unclaimed staging entries alone.
    if (!entry.isDirectory() || kept.has(name) || (!alreadyRetired && !SLOT_NAME.test(name))) {
      continue;
    }
    const from = path.join(base, name);
    try {
      if (!(await runtimeLayout(from))?.complete) {
        continue;
      }
      const trash = alreadyRetired ? from : path.join(base, '.trash-' + randomUUID());
      if (!alreadyRetired) {
        await rename(from, trash);
        if (!(await runtimeLayout(trash))?.complete) {
          continue;
        }
      }
      await rm(trash, {recursive: true, force: true});
      removed.push(name);
    } catch {
      // A disappeared, unreadable or locked entry is left for a later check.
      continue;
    }
  }
  return removed;
}

/** Returns {command,daemon,runtime} for a verified private copy. */
export async function stageExecutionRuntime({root, entries, keep = []}) {
  const base = path.join(root, 'runtime');
  for (const directory of [root, base]) {
    await mkdir(directory, {recursive: true, mode: 0o700});
    if (!await ordinaryDirectory(directory)) {
      throw Error('Expected an ordinary terminal runtime directory.');
    }
  }
  const {files, digest} = await hashed(entries);
  const name = digest.slice(0, 24);
  const directory = path.join(base, name);
  const present = await lstat(directory).catch(error => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (present && !await runtimeLayout(directory)) {
    throw Error('Unsafe terminal runtime layout. The existing files were kept.');
  }
  if (!present || !await matches(directory, files)) {
    const staging = path.join(base, '.staging-' + randomUUID());
    await mkdir(staging, {mode: 0o700});
    try {
      for (const file of files) {
        const target = path.join(staging, file.target);
        await mkdir(path.dirname(target), {recursive: true, mode: 0o700});
        await writeFile(target, file.bytes, {mode: 0o600, flag: 'wx'});
      }
      if (!await matches(staging, files)) {
        throw Error('The terminal runtime copy did not verify.');
      }
      if (present) {
        if (!await runtimeLayout(directory)) {
          throw Error('Unsafe terminal runtime layout. The existing files were kept.');
        }
        await rename(directory, path.join(base, '.trash-' + randomUUID()));
      }
      await rename(staging, directory);
    } finally {
      await rm(staging, {recursive: true, force: true}).catch(() => {});
    }
    if (!await matches(directory, files)) {
      throw Error('The terminal runtime copy changed after staging.');
    }
  }
  await pruneExecutionRuntimes(base, [name, ...keep]);
  const command = path.join(directory, 'node.exe');
  if (!(await lstat(command)).isFile()) {
    throw Error('The terminal runtime is incomplete.');
  }
  const daemon = path.join(directory, DAEMON);
  return {command, daemon, runtime: name};
}
