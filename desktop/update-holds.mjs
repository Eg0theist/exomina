import path from 'node:path';
import {lstat,readFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {plainPath} from './update-source.mjs';

// A withdrawal is release metadata outside the package. Changing a version or
// build stamp cannot release the same withdrawn program image.
export const holdFile='withheld-updates.json';
export const validBuildId=id=>typeof id==='string'&&/^[\w-]{8,64}$/.test(id);
export const validImageHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

export async function readUpdateHolds(release){
  const file=path.join(release,holdFile);
  await plainPath(file);
  let info;
  try{info=await lstat(file);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  if(!info.isFile()||info.nlink!==1||info.size>1024*1024)throw Error('Cannot verify the Windows update withdrawal record.');
  const record=JSON.parse(await readFile(file,'utf8'));
  if(record?.format!==1||!Array.isArray(record.builds)||record.builds.some(entry=>!validBuildId(entry?.id)||!validImageHash(entry.exeSha256)||!Number.isFinite(Date.parse(entry.at)))){
    throw Error('Invalid Windows update withdrawal record. The release needs review.');
  }
  return record.builds;
}

export async function programImageHash(directory){
  const file=path.join(directory,'Exomina.exe');
  await plainPath(file);
  const info=await lstat(file);
  if(!info.isFile()||info.nlink!==1)throw Error('Expected a regular package executable.');
  const hash=createHash('sha256');
  for await(const bytes of createReadStream(file))hash.update(bytes);
  return hash.digest('hex');
}

export async function assertUpdateReleased(release,directory,id,imageHash){
  const holds=await readUpdateHolds(release);
  if(!holds.length)return;
  let match=holds.find(entry=>entry.id===id);
  if(!match){
    const hash=imageHash??await programImageHash(directory);
    match=holds.find(entry=>entry.exeSha256===hash);
  }
  if(match)throw Error('This Windows build has been withdrawn for security review ('+match.id+').');
}

// Qualification is the first time new program files run, from the release
// folder with a synthetic profile. After a withdrawal that is the safe place to
// learn whether protection software objects: a quarantine there removes only
// candidate files, and the post-run inventory check then withholds the package.
// Only the withdrawn build ID and program image stay refused.
export async function assertLocalQualificationAllowed(release,directory,id){
  await assertUpdateReleased(release,directory,id);
}
