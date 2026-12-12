import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../desktop/store.mjs';
import {DecisionLayer} from '../desktop/decision-layer.mjs';
import {deleteSavedConversation} from '../desktop/delete-conversation.mjs';

test('the real chat deletion hook can remove a watch chat with unreadable learning history',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-watch-delete-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=new Store(dir);await store.init();
  const chat=store.create('codex');chat.title='X watch';chat.watchScanTaskId='synthetic-watch';await store.save();
  const file=path.join(dir,'decision-layer.json'),damaged='{incomplete';await writeFile(file,damaged,'utf8');
  const decisions=new DecisionLayer({file});
  const result=await deleteSavedConversation({store,id:chat.id,beforeDelete:()=>decisions.forgetSource(chat.id)});
  assert.equal(result.deleted,true);assert.equal(store.state.conversations.length,0);
  const fresh=new Store(dir);await fresh.init();assert.equal(fresh.state.conversations.length,0);
  const clean=JSON.parse(await readFile(file,'utf8'));assert.deepEqual(clean.gates,{});
  assert.equal(await readFile(path.join(dir,clean.recovery.quarantinedFile),'utf8'),damaged);
});
