import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {Rnd} from '../desktop/rnd.mjs';
import {prepareRndWorkspace} from '../desktop/rnd-workspace.mjs';
import * as execution from '../desktop/rnd-execution.mjs';
import {rndExecutor,RndUsageWait,assertRndTool,RND_TOOLS} from '../desktop/rnd-execution.mjs';
import {OutcomeMarks,OUTCOME_TOOL} from '../desktop/outcome-marks.mjs';
import {WorkspaceTools} from '../desktop/workspace-tools.mjs';
import {PermissionPolicy} from '../desktop/permissions.mjs';

const activity=message=>({finish:text=>{message.content=text||'';}});
const usage=()=>({fetchStatus:'ready',updatedAt:new Date().toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:30,resetsAt:new Date(Date.now()+86400000).toISOString()}]});
test('R&D exposes research, read-only saved context and named helpers, but no accounts, connectors, settings, writes to memory or publishing tools',()=>{
  for(const tool of ['memory_note','memory_forget','memory_nap','notes_annotate','notes_remove_completed','archive_read','conversation_set_title','app_control','app_restart_to_update','terminal_open','request_permission','tool_discover','ghidra_edit','github_push','browser_click','image_generate'])assert.throws(()=>assertRndTool(tool),/outside/);
  for(const tool of ['research_search','notes_list','notes_read','notes_overview','memory_recall','memory_wake','memory_zoom','conversation_find','conversation_search','conversation_read','model_available'])assert.doesNotThrow(()=>assertRndTool(tool,{}));
  assert.doesNotThrow(()=>assertRndTool('model_consult',{provider:'claude',task:'review'}));
  assert.throws(()=>assertRndTool('model_consult',{task:'review'}),/explicitly/);
  assert.throws(()=>assertRndTool('model_consult',{provider:'grok',task:'review'}),/explicitly/);
  assert.throws(()=>assertRndTool('model_consult',{provider:'codex',task:'review',image_ids:['a'.repeat(64)]}),/workspace images/);
  assert.doesNotThrow(()=>assertRndTool('outcome_verify',{action:'check',kind:'file'}));
  assert.throws(()=>assertRndTool('outcome_verify',{action:'check',kind:'process_running'}),/only files/);
});

test('whole unattended cycle snapshots, selects a defect, edits, runs a real check and checkpoints for reuse',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'rnd-cycle-'));
  try{
    const source=path.join(root,'source'),candidateRoot=path.join(root,'candidates'),privateDir=path.join(root,'private');await mkdir(source);await mkdir(privateDir);await writeFile(path.join(source,'math.mjs'),'export const double=n=>n*3;\n','utf8');
    const store={state:{rndPrograms:[],conversations:[]},save:async()=>{},create(provider){const chat={id:randomUUID(),provider,messages:[]};this.state.conversations.push(chat);return chat;}};
    const active=new Map(),events=[];let calls=0,requestOptions;
    const policy=new PermissionPolicy({getSettings:()=>({permissionMode:'full'})});
    const provider={cancel(){},async run(options){calls++;requestOptions=options;const tool=new WorkspaceTools({dataDir:privateDir,getSettings:()=>({workspace:options.workspace}),approve:async request=>policy.evaluate(request.action||{kind:'write',tool:'workspace_write'},options.conversationId).decision==='allow'});
      const result=JSON.parse((await tool.call('workspace_read',{path:'math.mjs'},options.conversationId)).content[0].text);assert.match(result.text,/n\*3/);
      await tool.call('workspace_write',{path:'math.mjs',text:'export const double=n=>n*2;\n'},options.conversationId);
      const check=JSON.parse((await tool.call('workspace_shell',{command:'node --input-type=module -e "import {double} from \'./math.mjs\'; if(double(7)!==14)process.exit(1)"'},options.conversationId)).content[0].text);assert.equal(check.exitCode,0);
      return {text:'Selected arithmetic defect from source. Fixed math.mjs; real node check double(7)===14 exited 0. Next: inspect boundary behavior.'};
    }};
    const execute=rndExecutor({store,active,providers:provider,emit:event=>events.push(event),activity});
    const rnd=new Rnd({store,execute:spec=>execute({...spec,tools:()=>[...RND_TOOLS].map(name=>({name}))}),refreshUsage:async()=>usage(),prepare:program=>prepareRndWorkspace({root:candidateRoot,program,signal:program.signal})});
    await rnd.save({name:'Arithmetic reliability',objective:'Find and fix arithmetic defects with observed checks.',sourceFolder:source,provider:'codex'});const program=store.state.rndPrograms[0];
    await rnd.run(program.id,true);await rnd.pending;
    assert.equal(calls,1);assert.equal(program.steps[0].status,'complete',program.steps[0].error);assert.match(program.steps[0].report,/exited 0/);assert.equal(program.enabled,false);
    assert.equal(await readFile(path.join(source,'math.mjs'),'utf8'),'export const double=n=>n*3;\n');assert.match(await readFile(path.join(program.workspace,'math.mjs'),'utf8'),/n\*2/);
    assert.equal(requestOptions.hostToolsOnly,true);assert.equal(requestOptions.noAuthRetry,true);assert.equal(requestOptions.noPersistence,true);assert.equal(requestOptions.ephemeral,true);assert.equal(requestOptions.sessionId,undefined);
    assert.equal(active.size,0);assert.ok(events.some(event=>event.type==='chat.complete'));assert.equal(store.state.conversations[0].background,undefined);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('denial blocks a reported-success response and abort retains an uncertain chat',async()=>{
  const store={state:{conversations:[]},save:async()=>{},create(){const chat={id:randomUUID(),messages:[]};this.state.conversations.push(chat);return chat;}};
  const active=new Map();let option;
  const execute=rndExecutor({store,active,activity,emit:()=>{},providers:{cancel(){},async run(options){option=options;active.get(options.conversationId).rnd.blockedReason='Execution denied by current rule.';return {text:'Claimed success'};}}});
  const result=await execute({id:randomUUID(),name:'Denied',provider:'codex',workspace:os.tmpdir(),prompt:'Inspect',tools:()=>[]});
  assert.match(result.error,/denied/);assert.equal(active.size,0);assert.equal(option.toolDefinitions.length,0);
  const controller=new AbortController();let cancelled=false;
  const stopped=rndExecutor({store,active,activity,emit:()=>{},providers:{cancel(){cancelled=true;},async run(){controller.abort();return {text:'Partial work'};}}});
  const partial=await stopped({id:randomUUID(),name:'Abort',provider:'codex',workspace:os.tmpdir(),prompt:'Inspect',tools:()=>[],signal:controller.signal});assert.match(partial.error,/stopped/);assert.equal(cancelled,true);assert.equal(active.size,0);
});

test('a usage interruption before or during inference returns a waiting checkpoint',async()=>{
  for(const when of ['initial gate','final gate','provider']){
    const store={state:{conversations:[]},save:async()=>{},create(){
      const chat={id:randomUUID(),messages:[]};this.state.conversations.push(chat);return chat;
    }};
    const active=new Map(),events=[];
    let gates=0,runs=0;
    const execute=rndExecutor({store,active,activity,emit:event=>events.push(event),
      gate(){gates++;if(gates===(when==='initial gate'?1:when==='final gate'?2:0))throw new RndUsageWait('Fresh subscription usage is unavailable.');},
      providers:{cancel(){},async run(){runs++;throw Object.assign(Error('Weekly usage allowance reached.'),{usageLimited:true});}}});
    const result=await execute({id:'brief',name:'Scout',provider:'codex',workspace:os.tmpdir(),prompt:'Inspect',tools:()=>[]});
    assert.match(result.usageStopped,/usage/i,when);
    assert.equal(result.inferenceStarted,when==='provider');
    assert.equal(runs,when==='provider'?1:0);
    assert.equal(store.state.conversations.length,when==='initial gate'?0:1);
    assert.ok(!events.some(event=>event.type==='chat.error'));
    assert.equal(active.size,0);
  }
});

test('every step of one brief reuses its chat; archived, foreign or missing chats get a fresh one',async()=>{
  const store={state:{conversations:[]},save:async()=>{},create(provider){const chat={id:randomUUID(),provider,messages:[],archived:false};this.state.conversations.unshift(chat);return chat;}};
  const active=new Map(),budgets=[];
  const execute=rndExecutor({store,active,activity,emit:()=>{},providers:{cancel(){},async run(options){const run=active.get(options.conversationId);budgets.push(run.rnd.saveAt);assert.equal(run.rnd.limit,undefined,'no tool-call cap');if(budgets.length===2)run.rnd.savePoint=true;return {text:'Checkpoint '+budgets.length};}}});
  const spec={id:'brief-1',name:'Improve',provider:'codex',workspace:os.tmpdir(),prompt:'Full self-contained prompt',chatNote:'R&D step · short label',saveAt:1234,tools:()=>[]};
  const first=await execute(spec);
  store.create('codex');// an unrelated newer chat
  const second=await execute({...spec,conversationId:first.conversationId});
  assert.equal(second.conversationId,first.conversationId);assert.equal(second.savePoint,true);assert.equal(first.savePoint,undefined);
  const chat=store.state.conversations[0];assert.equal(chat.id,first.conversationId,'reused chat moves to the top');
  assert.deepEqual(chat.messages.map(item=>item.role),['user','assistant','user','assistant']);assert.equal(chat.messages[0].content,'R&D step · short label');assert.equal(chat.messages[3].content,'Checkpoint 2');
  assert.deepEqual(budgets,[1234,1234]);
  chat.archived=true;const third=await execute({...spec,conversationId:first.conversationId});assert.notEqual(third.conversationId,first.conversationId);
  const foreign=store.create('codex');const fourth=await execute({...spec,conversationId:foreign.id});assert.notEqual(fourth.conversationId,foreign.id);assert.equal(foreign.messages.length,0);
});

test('R&D advertises only candidate-file outcome checks without changing the ordinary tool catalog',()=>{
  const original=JSON.stringify(OUTCOME_TOOL);
  const catalog=execution.rndToolDefinitions([OUTCOME_TOOL,{name:'workspace_read'},{name:'app_control'}]);
  assert.deepEqual(catalog.map(tool=>tool.name),['outcome_verify','workspace_read']);
  const tool=catalog[0],schema=tool.inputSchema;
  assert.deepEqual(schema.properties.action.enum,['check']);
  assert.deepEqual(schema.properties.kind.enum,['file']);
  assert.deepEqual(schema.required,['action','kind','path']);
  assert.deepEqual(Object.keys(schema.properties).sort(),['action','claim','kind','minBytes','path','sha256']);
  assert.equal(schema.additionalProperties,false);
  assert.match(tool.description,/candidate.*file/i);
  assert.doesNotMatch(tool.description,/process_running|github_checks|update_installed/);
  schema.properties.path.maxLength=1;
  assert.equal(JSON.stringify(OUTCOME_TOOL),original,'the ordinary chat retains its complete schema');
});

test('unavailable outcome operations are refused as capability limits; other scope violations still block',()=>{
  for(const args of [{action:'check',kind:'process_running',pid:123},{action:'view'},{action:'check',kind:'update_installed'},{action:'check',kind:'github_checks'},{action:'check'}]){
    assert.throws(()=>assertRndTool('outcome_verify',args),error=>{
      assert.equal(error.rndLimit,true);
      assert.match(error.message,/only files.*candidate workspace/);
      assert.match(error.message,/unverified/i);
      return true;
    });
  }
  for(const name of ['terminal_open','app_control','memory_note'])assert.throws(()=>assertRndTool(name,{}),error=>error.rndLimit!==true);
});

test('a refused process check leaves a completed R&D checkpoint and candidate-file verification intact',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'rnd-outcome-limit-'));
  try{
    const store={state:{conversations:[]},save:async()=>{},create(provider){const chat={id:randomUUID(),provider,messages:[]};this.state.conversations.push(chat);return chat;}};
    const active=new Map(),events=[];let hostChecks=0;
    const provider={cancel(){},async run(options){
      const run=active.get(options.conversationId);
      await writeFile(path.join(root,'qualification.txt'),'Synthetic completed qualification.\n','utf8');
      let limitation;
      try{assertRndTool('outcome_verify',{action:'check',kind:'process_running',pid:123});hostChecks++;}
      catch(error){if(!error.rndLimit)run.rnd.blockedReason=error.message;limitation=error;}
      assert.match(limitation?.message||'',/only files/);
      await mkdir(path.join(root,'private'));
      const files=new WorkspaceTools({dataDir:path.join(root,'private'),getSettings:()=>({workspace:root}),approve:async()=>false});
      const marks=new OutcomeMarks({store,evaluate:()=>({decision:'allow'}),fileTargetFor:()=>file=>files.fileTarget(file),process:()=>{hostChecks++;throw Error('Process lookup must remain unreachable');}});
      const args={action:'check',kind:'file',path:'qualification.txt',minBytes:1};
      assertRndTool('outcome_verify',args);
      const result=await marks.call(args,options.conversationId);
      assert.equal(result.mark.status,'verified');
      return {text:'Candidate artifact checked. Process status remains unverified: '+limitation.message+'\n[RND_TASK]'+JSON.stringify({title:'Qualify synthetic work',status:'done',doneWhen:'Candidate artifact exists',baseline:'No artifact',check:'File receipt verified'})+'[/RND_TASK]'};
    }};
    const execute=rndExecutor({store,active,providers:provider,activity,emit:event=>events.push(event)});
    const rnd=new Rnd({store,refreshUsage:async()=>usage(),prepare:async()=>({workspace:root}),execute:spec=>execute({...spec,tools:()=>execution.rndToolDefinitions([OUTCOME_TOOL])})});
    await rnd.save({name:'Synthetic qualification',objective:'Qualify a candidate artifact.',sourceFolder:root,provider:'codex'});
    const program=rnd.programs()[0];await rnd.run(program.id,true);await rnd.pending;
    assert.equal(program.steps[0].status,'complete',program.steps[0].error);
    assert.equal(program.steps[0].error,undefined);
    assert.equal(program.tasks[0].status,'done');
    assert.equal(program.consecutiveFailures,0);
    assert.equal(program.checkpoints[0].status,'complete');
    assert.match(program.checkpoints[0].report,/Process status remains unverified/);
    assert.equal(hostChecks,0);assert.equal(active.size,0);
    assert.ok(events.some(event=>event.type==='chat.complete'));
    assert.ok(!events.some(event=>event.type==='chat.error'));
  }finally{await rm(root,{recursive:true,force:true});}
});
