import test from 'node:test';import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';import path from 'node:path';
import {temporaryDirectory} from './support/temporary-directory.mjs';
import {ArchiveStore} from '../desktop/archive.mjs';import {writeDataExportFile} from '../desktop/data-export.mjs';
test('two isolated device stores transfer Unicode originals and memories with preview, dedupe and restart',async t=>{
 let old,next;
 const dir=await temporaryDirectory(t,'exomina-transfer-',{dispose:()=>{try{old?.close();}finally{next?.close();}}});
 old=new ArchiveStore(path.join(dir,'old'));next=new ArchiveStore(path.join(dir,'new'));
 await old.init();await next.init();
 await old.importDocuments([{provider:'claude',kind:'instructions',title:'Old instructions',text:'Historical source instruction, not current authority.'}]);
 const deps={store:{state:{conversations:[{id:'original-chat',title:'Übertragung 茶',provider:'codex',sessions:{secret:'DO_NOT_EXPORT'},messages:[{role:'user',content:'Original UTF-8 🌙'},{role:'assistant',content:'Exact answer'}]},{id:'private-chat',private:true,messages:[{role:'user',content:'PRIVATE_EXCLUDED'}]}]},conversation:()=>{}},memory:{list:async()=>[{id:'old-memory',date:'2026-10-01T12:00:00Z',text:'Use precise source evidence.'}]},archive:old};
 const file=path.join(dir,'context.json');await writeDataExportFile(deps,{scope:'all',format:'json'},file);const raw=await readFile(file,'utf8');assert.doesNotMatch(raw,/DO_NOT_EXPORT|PRIVATE_EXCLUDED/);
 const preview=await next.previewFile(file,{exominaOnly:true});assert.equal(preview.documents,3);assert.equal(preview.memoryCount,1);assert.equal(preview.conversationCount,1);assert.equal(next.search('precise').total,0,'Preview must not import');
 const first=await next.commit(preview.token);assert.equal(first.added,3);assert.equal(next.search('precise').total,1);assert.ok(next.search('Original UTF-8').results.length);await assert.rejects(next.commit(preview.token),/expired/);
 next.close();await next.init();assert.equal(next.search('precise').total,1);const second=await next.commit((await next.previewFile(file,{exominaOnly:true})).token);assert.equal(second.added,0);assert.equal(second.duplicates,3);const docs=next.exportDocuments();assert.ok(docs.some(d=>d.text.includes('🌙')));assert.equal(deps.store.state.conversations.length,2);
});
test('transfer rejects other providers and unsupported versions before creating an import preview',async t=>{let archive;const dir=await temporaryDirectory(t,'exomina-transfer-invalid-',{dispose:()=>archive?.close()});archive=new ArchiveStore(dir);await archive.init();for(const value of [{format:'exomina-export',version:999},{documents:[{text:'Other provider'}]}]){const file=path.join(dir,'invalid.json');await writeFile(file,JSON.stringify(value),'utf8');await assert.rejects(archive.previewFile(file,{exominaOnly:true}),/supported Exomina/);assert.equal(archive.pending.size,0);}});
