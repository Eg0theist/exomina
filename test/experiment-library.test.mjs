import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SkillLibrary } from '../desktop/skill-library.mjs';
import { learningHash } from '../desktop/skill-learning.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exomina-learning-')); t.after(async () => { await library.queue; await rm(dir, { recursive: true, force: true }); });
  let tick = Date.parse('2026-11-08T01:00:00Z');
  const outcomes = new Map(), approvals = [], chats = new Map([['a', { id: 'a', projectId: 'p' }], ['b', { id: 'b', projectId: 'p' }], ['private', { id: 'private', private: true }]]);
  const config = { dir, getChat: id => chats.get(id), getSettings: () => ({ memoryEnabled: true }), getOutcome: (chatId, id) => outcomes.get(`${chatId}:${id}`), now: () => new Date(tick), approve: async request => { approvals.push(request); return true; } };
  const library = await new SkillLibrary(config).init(), call = args => library.call(args, 'a');
  const training = { client: 'ClientAlpha', artifact: 'alpha-report.txt' }, holdouts = [{ id: 'first', values: { client: 'ClientBeta', artifact: 'beta-report.txt' } }, { id: 'second', values: { client: 'ClientGamma', artifact: 'gamma-report.txt' } }];
  const source = (await call({ action: 'create', name: 'Report for ClientAlpha', description: 'Prepare ClientAlpha records', instructions: 'Review ClientAlpha records and save alpha-report.txt. Preserve {{client}} approval.', references: [{ name: 'client.md', text: 'ClientAlpha source notes' }], procedure: { parameters: [{ name: 'client', description: 'ClientAlpha name', required: true }, { name: 'artifact', description: 'Output file', required: true }], preconditions: ['ClientAlpha permits this report'], dataScope: ['Only ClientAlpha records'], tools: ['workspace_write'], outputs: ['{{artifact}}'], checks: [{ id: 'file', label: 'Saved file', kind: 'file', subject: 'file {{artifact}}', minBytes: 10 }], recovery: ['Keep ClientAlpha draft; reconcile uncertain delivery.'] } })).skill;
  async function accept(skill, values, id, dimensions) {
    tick += 1000; const plan = await call({ action: 'prepare', id: skill.id, revision: skill.revision, hash: skill.hash, values });
    tick += 1000; outcomes.set(`a:${id}`, { id, at: new Date(tick).toISOString(), checkedBy: 'exomina', status: 'verified', kind: 'file', subject: `file ${values.artifact}`, observed: { exists: true, bytes: 30 } });
    tick += 1000; return call({ action: 'evaluate', id: skill.id, baseRevision: skill.revision, hash: skill.hash, planRef: plan.planRef, values, outcomes: { file: id }, ...(dimensions === undefined ? {} : { dimensions }) });
  }
  await accept(source, training, 'training');
  const sourceRead = await call({ action: 'read', id: source.id });
  const learnArgs = { action: 'learn', id: source.id, baseRevision: source.revision, hash: source.hash, sourceEvaluationHash: sourceRead.evaluations[0].evaluationHash, holdouts };
  const learn = () => { tick += 1000; return call(learnArgs); };
  const promote = candidate => call({ action: 'promote', id: candidate.id, baseRevision: candidate.revision, hash: candidate.hash, review: 'Reviewed meaning and client separation in both withheld files. File checks do not prove prose quality.' });
  return { library, config, call, source, sourceRead, training, holdouts, learn, learnArgs, promote, accept, outcomes, approvals, chats, dir };
}

test('promotion rejects unknown and false correctness, accepts true and legacy', async t => {
 for (const correctness of [null, false, true, 'legacy']) {
  const f=await fixture(t), candidate=(await f.learn()).skill;
  const dimensions=correctness==='legacy'?undefined:{correctness,parseValidity:true,userFeedback:'better'};
  await f.accept(candidate,f.holdouts[0].values,'h1',dimensions);
  await f.accept(candidate,f.holdouts[1].values,'h2',dimensions);
  if(correctness===true||correctness==='legacy') await f.promote(candidate);
  else await assert.rejects(f.promote(candidate),/correctness/);
 }
});
test('related source revision cannot train from a previously committed holdout', async t => {
 const f=await fixture(t);await f.learn();
 const revised=(await f.call({action:'revise',id:f.source.id,baseRevision:1,instructions:'Updated {{client}} report {{artifact}}'})).skill;
 await f.accept(revised,f.holdouts[0].values,'reused');
 const read=await f.call({action:'read',id:revised.id});
 await assert.rejects(f.call({...f.learnArgs,baseRevision:2,hash:revised.hash,sourceEvaluationHash:read.evaluations.at(-1).evaluationHash}),/Held-out/);
});
test('library reload rejects altered identity, schema and dimensions; legacy still loads',async t=>{
 const f=await fixture(t);await f.library.queue;
 const file=path.join(f.dir,'library.json'),original=JSON.parse(await readFile(file,'utf8'));
 for(const change of [
 e=>{e.identity.textSha256='0'.repeat(64);},
 e=>{e.identity.schemaSha256='bad';},
 e=>{e.dimensions={correctness:'yes'};},
 e=>{e.dimensions=null;}
 ]){
  const state=structuredClone(original);change(state.skills[0].evaluations[0]);await writeFile(file,JSON.stringify(state));
  await assert.rejects(new SkillLibrary(f.config).init(),/identity|dimensions|Validity/);
 }
 const legacy=structuredClone(original);delete legacy.skills[0].evaluations[0].identity;delete legacy.skills[0].evaluations[0].dimensions;
 await writeFile(file,JSON.stringify(legacy));await new SkillLibrary(f.config).init();
});
