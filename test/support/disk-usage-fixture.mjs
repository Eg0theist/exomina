// Executes actual backend, Settings hooks and usage JSX expressions.
// This does not render React or exercise Electron IPC or real OS access controls.
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {diskSettingsFixture} from './disk-settings-fixture.mjs';

const backendURL=process.env.EXOMINA_DISK_GUARD_SOURCE?pathToFileURL(process.env.EXOMINA_DISK_GUARD_SOURCE):new URL('../../desktop/disk-guard.mjs',import.meta.url);
const backend=readFileSync(backendURL,'utf8').replace("'./workspace-archive-preview.mjs'",JSON.stringify(new URL('../../desktop/workspace-archive-preview.mjs',import.meta.url).href));
export const {folderBytes,DiskGuard}=await import('data:text/javascript;base64,'+Buffer.from(backend).toString('base64'));
const source=readFileSync(process.env.EXOMINA_DISK_SETTINGS_SOURCE||new URL('../../src/DiskSpaceSettings.jsx',import.meta.url),'utf8');
const top=source.slice(0,source.indexOf('export default function DiskSpaceSettings')).replace(/^import .*;\r?\n/gm,'').replace(/export function /g,'function ');
const start=source.indexOf('usage.folders.filter('),end=source.indexOf('</ul>',start),list=source.slice(start,end);
assert.ok(start>0&&end>start,'actual usage list JSX');
const filter=list.slice('usage.folders.filter('.length,list.indexOf(').map('));
const spans=[...list.matchAll(/<span>([\s\S]*?)<\/span>/g)].map(match=>match[1]);
assert.equal(spans.length,2,'actual usage row label and size');
assert.ok(spans.every(span=>span.startsWith('{')&&span.endsWith('}')),'usage spans contain JS expressions');
const notice=source.match(/\{usage && !usage.complete && <p>([^<]+)<\/p>\}/);
assert.ok(notice,'actual incomplete-usage notice');
export function usageFeedback(usage){
 const context=vm.createContext({usage});
 const body=top+'\nglobalThis.feedback={rows:usage.folders.filter('+filter+').map(folder=>({name:folder.name,label:('+spans[0].slice(1,-1)+'),size:('+spans[1].slice(1,-1)+')})),notice:usage&&!usage.complete?'+JSON.stringify(notice[1])+':""};';
 vm.runInContext(body,context,{filename:'actual-DiskSpaceSettings-usage-expressions.js'});
 return JSON.parse(JSON.stringify(context.feedback));
}
export async function measureSettings(guard){
 const ui=await diskSettingsFixture({guard});
 try { const view=await ui.measure();return {usage:JSON.parse(JSON.stringify(view.usage)),feedback:usageFeedback(view.usage),calls:[...ui.calls],error:view.error}; }
 finally {ui.unmount();}
}
export async function withFs(replacements,run){
 const originals=Object.fromEntries(Object.keys(replacements).map(key=>[key,fs[key]]));
 Object.assign(fs,replacements);syncBuiltinESMExports();
 try{return await run();}
 finally{Object.assign(fs,originals);syncBuiltinESMExports();}
}
