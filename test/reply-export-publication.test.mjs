import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {saveReplyExport} from '../desktop/reply-export-files.mjs';
import {publishReplyExport} from '../desktop/reply-export-publication.mjs';
import {createReplyExport} from '../desktop/reply-export.mjs';

// Declared before publication implementation; all scratch is synthetic OS temp.
const formats=['md','txt','docx','xlsx'];
const input=(format,identity)=>({format,text:format==='xlsx'?'| Identity | Literal |\n| --- | --- |\n| '+identity+' | 00123 |\n':'# '+identity+'\n\nLiteral Grüße 🦊 '+identity+'.'});
const chooser=filePath=>async()=>({canceled:false,filePath});
const noPrivate=async()=>{};
const fault=code=>Object.assign(new Error('Synthetic '+code),{code});
async function fixture(t){const root=await fs.mkdtemp(path.join(tmpdir(),'exomina-reply-publication-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
function barrier(count){let arrived=0,release;const waiting=new Promise(resolve=>release=resolve);return async()=>{if(++arrived===count)release();await waiting;};}
async function entries(root){return (await fs.readdir(root)).sort();}

for(const format of formats)for(const appended of [false,true]){
  const label=format+(appended?' completed name':' full name');
  test('save publication: two new '+label+' exports retain exactly one complete winner',async t=>{
    const root=await fixture(t),target=path.join(root,'reply.'+format),chosen=appended?path.join(root,'reply'):target;
    const original=Buffer.from('unrelated original');await fs.writeFile(path.join(root,'original.bin'),original);
    const ready=barrier(2),seen=[],inputs=[input(format,'ALPHA'),input(format,'BETA')];
    const publishFile=async request=>{seen.push(request.replace);await ready();return publishReplyExport(request);};
    const results=await Promise.allSettled(inputs.map(value=>saveReplyExport(value,{chooseFile:chooser(chosen),excludePrivate:noPrivate,publishFile})));
    assert.deepEqual(seen,[false,false],'both routes classified this destination as new');
    const winners=results.map((result,index)=>({result,index})).filter(item=>item.result.status==='fulfilled');
    assert.equal(winners.length,1);const winner=winners[0];
    const loser=results.find(result=>result.status==='rejected');assert.equal(loser.reason.code,'EEXIST');assert.match(loser.reason.message,/destination now exists/i);
    assert.deepEqual(winner.result.value,{path:target});
    assert.deepEqual(await fs.readFile(target),Buffer.from(createReplyExport(inputs[winner.index]).bytes));
    assert.deepEqual(await fs.readFile(path.join(root,'original.bin')),original);
    assert.deepEqual(await entries(root),['original.bin','reply.'+format].sort());
  });
  test('save publication: external creator wins against new '+label+' export',async t=>{
    const root=await fixture(t),target=path.join(root,'reply.'+format),chosen=appended?path.join(root,'reply'):target;
    const external=Buffer.from('External original\0Grüße 🦊');
    await assert.rejects(saveReplyExport(input(format,'EXPORT'),{chooseFile:chooser(chosen),excludePrivate:noPrivate,publishFile:async request=>{
      assert.equal(request.replace,false);await fs.writeFile(target,external,{flag:'wx'});return publishReplyExport(request);
    }}),error=>error.code==='EEXIST'&&/destination now exists/i.test(error.message));
    assert.deepEqual(await fs.readFile(target),external);assert.deepEqual(await entries(root),['reply.'+format]);
  });
}

for(const format of formats){
  test('save publication: confirmed '+format+' replacement and completed-name refusal stay distinct',async t=>{
    const root=await fixture(t),target=path.join(root,'reply.'+format);await fs.writeFile(target,'old');
    let publications=0;
    await assert.rejects(saveReplyExport(input(format,'REFUSED'),{chooseFile:chooser(path.join(root,'reply')),excludePrivate:noPrivate,publishFile:async()=>{publications++;}}),/completed filename already exists/);
    assert.equal(publications,0);assert.equal(await fs.readFile(target,'utf8'),'old');
    const value=input(format,'CONFIRMED');
    const saved=await saveReplyExport(value,{chooseFile:chooser(target),excludePrivate:noPrivate,publishFile:async request=>{assert.equal(request.replace,true);return publishReplyExport(request);}});
    assert.deepEqual(saved,{path:target});assert.deepEqual(await fs.readFile(target),Buffer.from(createReplyExport(value).bytes));
    assert.deepEqual(await entries(root),['reply.'+format]);
  });
}

test('save publication: cancellation, private refusal and directory refusal cannot publish',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');let calls=0;
  const publishFile=async()=>{calls++;throw Error('Must not publish');};
  assert.deepEqual(await saveReplyExport(input('md','CANCEL'),{chooseFile:async()=>({canceled:true}),excludePrivate:noPrivate,publishFile}),{path:null});
  await assert.rejects(saveReplyExport(input('md','PRIVATE'),{chooseFile:chooser(target),excludePrivate:async()=>{throw Error('Private refusal');},publishFile}),/Private refusal/);
  await fs.mkdir(target);await assert.rejects(saveReplyExport(input('md','DIRECTORY'),{chooseFile:chooser(target),excludePrivate:noPrivate,publishFile}),/regular file/);
  assert.equal(calls,0);assert.deepEqual(await entries(root),['reply.md']);
});

test('save publication: partial staging write failure leaves no destination or owned temporary file',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');
  await assert.rejects(publishReplyExport({target,bytes:Buffer.from('complete payload'),replace:false},{operations:{...fs,open:async(...args)=>{
    const handle=await fs.open(...args);return {writeFile:async()=>{await handle.writeFile('partial');throw fault('ENOSPC');},close:()=>handle.close()};
  }}}),error=>error.code==='ENOSPC');
  assert.deepEqual(await entries(root),[]);
});

test('save publication: exclusive staging open collision never unlinks an unowned file',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');let unowned;
  await assert.rejects(publishReplyExport({target,bytes:Buffer.from('export'),replace:false},{operations:{...fs,open:async(file,...args)=>{
    unowned=file;await fs.writeFile(file,'unowned sentinel',{flag:'wx'});return fs.open(file,...args);
  }}}),error=>error.code==='EEXIST');
  assert.equal(await fs.readFile(unowned,'utf8'),'unowned sentinel');assert.equal((await entries(root)).length,1);
});

for(const code of ['ENOTSUP','EPERM','EACCES'])test('save publication: '+code+' at new-name publication has no replacement fallback',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');let links=0,renames=0;
  await assert.rejects(publishReplyExport({target,bytes:Buffer.from('export'),replace:false},{operations:{...fs,link:async()=>{links++;throw fault(code);},rename:async()=>{renames++;throw Error('Must not replace');}}}),error=>error.code===code);
  assert.equal(links,1);assert.equal(renames,0);assert.deepEqual(await entries(root),[]);
});

test('save publication: a late directory is preserved as a new-name conflict',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');
  await assert.rejects(saveReplyExport(input('md','DIRECTORY'),{chooseFile:chooser(target),excludePrivate:noPrivate,publishFile:async request=>{await fs.mkdir(target);await fs.writeFile(path.join(target,'keep'),'sentinel');return publishReplyExport(request);}}),error=>error.code==='EEXIST');
  assert.equal(await fs.readFile(path.join(target,'keep'),'utf8'),'sentinel');assert.deepEqual(await entries(root),['reply.md']);
});

test('save publication: a late symbolic link is preserved without touching its referent',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md'),referent=path.join(root,'referent');await fs.writeFile(referent,'sentinel');
  const probe=path.join(root,'probe-link');
  try{await fs.symlink(referent,probe,'file');}catch(error){if(['EPERM','EACCES'].includes(error.code)){t.skip('File symlinks unavailable on this host');return;}throw error;}
  await fs.unlink(probe);
  await assert.rejects(saveReplyExport(input('md','LINK'),{chooseFile:chooser(target),excludePrivate:noPrivate,publishFile:async request=>{await fs.symlink(referent,target,'file');return publishReplyExport(request);}}),error=>error.code==='EEXIST');
  assert.equal(await fs.readFile(referent,'utf8'),'sentinel');assert.equal((await fs.lstat(target)).isSymbolicLink(),true);assert.deepEqual(await entries(root),['referent','reply.md']);
});

test('save publication: successful publication plus cleanup failure reports saved status and warning',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md'),bytes=Buffer.from('complete payload');let temporary;
  const saved=await publishReplyExport({target,bytes,replace:false},{operations:{...fs,unlink:async file=>{temporary=file;throw fault('EBUSY');}}});
  assert.equal(saved.path,target);assert.match(saved.cleanupWarning,/saved.*temporary/i);
  assert.deepEqual(await fs.readFile(target),bytes);assert.deepEqual(await fs.readFile(temporary),bytes);assert.equal((await entries(root)).length,2);
});

test('save publication: pre-publication failure stays primary when temporary cleanup also fails',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');
  await assert.rejects(publishReplyExport({target,bytes:Buffer.from('payload'),replace:false},{operations:{...fs,link:async()=>{throw fault('EIO');},unlink:async()=>{throw fault('EBUSY');}}}),error=>error.code==='EIO'&&error.cleanupFailed===true);
  assert.equal((await entries(root)).some(name=>name==='reply.md'),false);assert.equal((await entries(root)).length,1);
});

test('save publication: confirmed replacement failure retains old destination and removes staged bytes',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');await fs.writeFile(target,'old');let renames=0,links=0;
  await assert.rejects(publishReplyExport({target,bytes:Buffer.from('new'),replace:true},{operations:{...fs,rename:async()=>{renames++;throw fault('EACCES');},link:async()=>{links++;}}}),error=>error.code==='EACCES'&&/Close it in the app/.test(error.message));
  assert.equal(renames,1);assert.equal(links,0);assert.equal(await fs.readFile(target,'utf8'),'old');assert.deepEqual(await entries(root),['reply.md']);
});

test('save publication: confirmed Windows replacement retains its existing busy-file retry',async t=>{
  const root=await fixture(t),target=path.join(root,'reply.md');await fs.writeFile(target,'old');let renames=0;
  const saved=await publishReplyExport({target,bytes:Buffer.from('new'),replace:true},{operations:{...fs,rename:async(...args)=>{if(++renames===1)throw fault('EBUSY');return fs.rename(...args);}}});
  assert.deepEqual(saved,{path:target});assert.equal(renames,2);assert.equal(await fs.readFile(target,'utf8'),'new');assert.deepEqual(await entries(root),['reply.md']);
});
