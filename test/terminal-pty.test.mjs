import test,{afterEach} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {TerminalPtySessions,terminalEnvironment} from '../desktop/terminal-pty.mjs';
import {approveTerminalSession,interactiveTerminalRestriction} from '../desktop/terminal-approval.mjs';
import {ProviderTerminals} from '../desktop/provider-terminals.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const until=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw Error('Terminal fixture did not reach the requested startup boundary.');await new Promise(resolve=>setTimeout(resolve,10));}};
const fixtures=[];
afterEach(()=>{for(const {terminal,root} of fixtures.splice(0)){terminal.close();rmSync(root,{recursive:true,force:true});}});
function fixture(){
  const root=mkdtempSync(path.join(tmpdir(),'exomina-pty-policy-')),project=path.join(root,'project'),home=path.join(root,'home');mkdirSync(project);mkdirSync(home);
  let workspace=realpathSync(project),denied=false;const writes=[],sizes=[],events=[],startFolders=[];let data,exit,spawns=0,kills=0;
  const fake={pid:999,onData:callback=>{data=callback;return {dispose(){}};},onExit:callback=>{exit=callback;return {dispose(){}};},write:text=>writes.push(text),resize:(cols,rows)=>sizes.push({cols,rows}),kill:()=>{kills++;exit?.({exitCode:0});}};
  const terminal=new TerminalPtySessions({getContext:async id=>{if(id==='private')throw Error('Private chat');return {workspace};},getHomeDirectory:async()=>realpathSync(home),approve:async()=>!denied,check:()=>{if(denied)throw Error('Permission revoked');},load:async()=>({spawn:(_shell,_args,options)=>{spawns++;startFolders.push(options.cwd);return fake;}}),killTree:async pty=>pty.kill(),emit:event=>events.push(event)});
  fixtures.push({terminal,root});return {terminal,workspace,home:realpathSync(home),writes,sizes,events,startFolders,data:text=>data(text),setWorkspace:value=>workspace=value,deny:()=>denied=true,get spawns(){return spawns;},get kills(){return kills;}};
}
async function open(f,owner='agent'){const session=await f.terminal.open({conversationId:'chat'},{owner});await f.terminal.sessions.get(session.id).ready;return session.id;}

test('update closure waits for exact owned PTYs to exit and leaves new sessions alone',async()=>{
  const f=fixture();try{
    const approved=await open(f,'user');const ids=f.terminal.openIds();assert.deepEqual(ids,[approved]);
    await f.terminal.stopForUpdate(ids,{timeoutMs:500});assert.equal(f.terminal.busy,false);assert.equal(f.kills,1);
    const later=await open(f,'user');await f.terminal.stopForUpdate(ids,{timeoutMs:500});assert.deepEqual(f.terminal.openIds(),[later]);assert.equal(f.kills,1);
  }finally{f.terminal.close();}
});

test('an unconfirmed PTY exit or failed kill prevents update handoff',async()=>{
  for(const failed of [false,true]){const f=fixture();try{
    const id=await open(f,'user');f.terminal.killTree=async()=>{if(failed)throw Error('kill failed');};
    await assert.rejects(f.terminal.stopForUpdate([id],{timeoutMs:20}),failed?/could not close/:/still closing/);
    assert.ok(f.terminal.sessions.get(id).pty);assert.equal(f.terminal.busy,true);assert.deepEqual(f.terminal.openIds(),[id]);
  }finally{f.terminal.close();}}
});

test('personal shells start in user home, explicit workspace and agent shells start in task folder',async()=>{
  const f=fixture();try{
    const personal=await open(f,'user');
    const project=await f.terminal.open({conversationId:'chat',startIn:'workspace'});await f.terminal.sessions.get(project.id).ready;
    const agentSession=await f.terminal.open({conversationId:'chat',startIn:'home'},{owner:'agent'});await f.terminal.sessions.get(agentSession.id).ready;const agent=agentSession.id;
    assert.deepEqual(f.startFolders,[f.home,f.workspace,f.workspace]);
    const sessions=await f.terminal.list('chat');
    assert.equal(sessions.find(item=>item.id===personal).startDirectory,f.home);
    assert.equal(sessions.find(item=>item.id===personal).workspace,f.workspace);
    assert.equal(sessions.find(item=>item.id===agent).startDirectory,f.workspace);
    await f.terminal.input({conversationId:'chat',id:personal,text:'existing-session\r'});
    assert.deepEqual(f.writes,['existing-session\r']);assert.equal(f.spawns,3);
  }finally{f.terminal.close();}
});

test('terminal start folders are restricted choices and validate the resolved user home',async()=>{
  const f=fixture();try{
    await assert.rejects(f.terminal.open({conversationId:'chat',startIn:'C:/arbitrary'}),/user folder or the current workspace/);
    f.terminal.validateWorkspace=async directory=>{if(directory===f.home)throw Error('Protected start folder');};
    await assert.rejects(f.terminal.open({conversationId:'chat'}),/Protected start folder/);assert.equal(f.spawns,0);
    const id=await open(f);assert.equal((await f.terminal.list('chat')).find(item=>item.id===id).startDirectory,f.workspace);
  }finally{f.terminal.close();}
});

test('session approval displays its actual start folder while binding permission to the chat workspace',async()=>{
  let asks=0;const value=await approveTerminalSession({conversationId:'chat',workspace:'C:/project',startDirectory:'C:/Users/synthetic',owner:'user',getContext:async()=>({workspace:'C:/project'}),evaluate:()=>({decision:'allow'}),ask:async request=>{asks++;assert.match(request.detail,/Starting folder: C:\/Users\/synthetic/);return true;}});
  assert.equal(asks,1);assert.equal(value.approved,true);
});

test('interactive PTY ownership, output cursor and input/resize controls are exact per chat and owner',async()=>{
  const f=fixture(),id=await open(f);f.data('hello\x1b[31m red');assert.equal((await f.terminal.read({conversationId:'chat',id})).text,'hello\x1b[31m red');
  await f.terminal.input({conversationId:'chat',id,text:'echo hi\r'});await f.terminal.resize({conversationId:'chat',id,cols:80,rows:24});assert.deepEqual(f.writes,['echo hi\r']);assert.deepEqual(f.sizes,[{cols:80,rows:24}]);
  await assert.rejects(f.terminal.read({conversationId:'other',id}),/owned/);await assert.rejects(f.terminal.input({conversationId:'other',id,text:'bad'}),/owned/);
  const user=await open(f,'user');await assert.rejects(f.terminal.call('terminal_read',{id:user},'chat'),/owned/);await assert.rejects(f.terminal.call('terminal_input',{id:user,text:'bad'},'chat'),/owned/);
  assert.doesNotMatch(JSON.stringify(f.events),/echo hi|hello|synthetic/);f.terminal.close();
});

test('raw input stays ordered through asynchronous context validation and is bounded',async()=>{
  const f=fixture(),id=await open(f);await Promise.all(['a','b','c','\r'].map(text=>f.terminal.input({conversationId:'chat',id,text})));assert.equal(f.writes.join(''),'abc\r');
  await assert.rejects(f.terminal.input({conversationId:'chat',id,text:'a'.repeat(65537)}),/65,536/);await assert.rejects(f.terminal.resize({conversationId:'chat',id,cols:2,rows:24}),/dimensions/);f.terminal.close();
});

test('output ring reports truncation and advances UTF-16 cursors without emitting content',async()=>{
  const f=fixture(),id=await open(f);f.data('x'.repeat(600000));const part=await f.terminal.read({conversationId:'chat',id,limit:10});assert.equal(part.truncated,true);assert.equal(part.text.length,10);assert.equal(part.cursor,600000-512*1024);assert.equal(part.nextCursor,part.cursor+10);assert.equal(part.hasMore,true);f.terminal.close();
});

test('workspace and policy revocation stop the owned PTY and block further input',async()=>{
  for(const revoke of [f=>f.setWorkspace('C:/changed'),f=>f.deny()]){const f=fixture(),id=await open(f);revoke(f);await f.terminal.revalidate('chat');await tick();assert.equal(f.kills,1);await assert.rejects(f.terminal.input({conversationId:'chat',id,text:'bad'}));assert.equal((await f.terminal.list('chat'))[0].status,'stopped');f.terminal.close();}
});

test('cancelled session approval and shutdown never spawn a late PTY',async()=>{
  const f=fixture();let release;f.terminal.approve=()=>new Promise(resolve=>release=resolve);const opened=await f.terminal.open({conversationId:'chat'});await until(()=>typeof release==='function');await f.terminal.stop({conversationId:'chat',id:opened.id});release(true);await f.terminal.sessions.get(opened.id).ready;assert.equal(f.spawns,0);f.terminal.close();
});

test('interactive approval always asks for a full-shell grant, even when a command allow rule exists',async()=>{
  let asks=0;const approved=await approveTerminalSession({conversationId:'chat',workspace:'C:/synthetic',owner:'agent',getContext:async()=>({workspace:'C:/synthetic'}),evaluate:()=>({decision:'allow'}),ask:async request=>{asks++;assert.equal(request.requireConfirmation,true);assert.equal(request.conversationId,'chat');assert.match(request.detail,/all input|full shell|individual commands/i);return true;}});assert.deepEqual(approved,{approved:true,source:'explicitSession'});assert.equal(asks,1);
  assert.match(interactiveTerminalRestriction({mode:'read-only'}),/Read only/);
  for(const tool of ['workspace_shell','claude.Bash','claude.PowerShell','*.Bash','*.execute','gemini.execute','codex.command','exec_command'])assert.match(interactiveTerminalRestriction({rules:[{effect:'deny',tool,match:'Remove-Item'}]}),/deny rules/,tool);
  assert.equal(interactiveTerminalRestriction({rules:[{effect:'allow',tool:'workspace_shell',match:'Get-ChildItem'}]}),null);
});

test('Full access reuses existing authority while Ask cannot inherit it from an allow prefix',async()=>{
  const base={conversationId:'chat',workspace:'C:/synthetic',owner:'user',getContext:async()=>({workspace:'C:/synthetic'}),evaluate:()=>({decision:'allow'})};
  assert.deepEqual(await approveTerminalSession({...base,getMode:()=> 'full',ask:()=>{throw Error('Full access should not ask again');}}),{approved:true,source:'implicitFull'});
  let asks=0;assert.deepEqual(await approveTerminalSession({...base,getMode:()=> 'ask',ask:async()=>{asks++;return true;}}),{approved:true,source:'explicitSession'});assert.equal(asks,1);
});

test('a Full-to-Ask downgrade during native module load prevents a late process spawn',async()=>{
  const f=fixture();let mode='full',release,importing=false;const original=f.terminal.load;f.terminal.approve=async()=>({approved:true,source:'implicitFull'});f.terminal.getContext=async()=>({workspace:f.workspace,permissionMode:mode});f.terminal.load=async()=>{importing=true;await new Promise(resolve=>release=resolve);return original();};
  const opened=await f.terminal.open({conversationId:'chat'});await until(()=>importing);mode='ask';release();await f.terminal.sessions.get(opened.id).ready;assert.equal(f.spawns,0);assert.equal((await f.terminal.list('chat'))[0].status,'error');f.terminal.close();
});

test('actual implicit Full grant origin survives an initial Ask context then revokes on downgrade',async()=>{
  const f=fixture();let mode='ask';f.terminal.getContext=async()=>({workspace:f.workspace,permissionMode:mode});f.terminal.approve=async()=>{mode='full';return {approved:true,source:'implicitFull'};};const opened=await f.terminal.open({conversationId:'chat'});await f.terminal.sessions.get(opened.id).ready;assert.equal((await f.terminal.list('chat'))[0].authorization,'implicitFull');mode='ask';await f.terminal.revalidate('chat');await tick();assert.equal(f.kills,1);f.terminal.close();
});

test('PTY environment inherits only the platform allowlist and never shell hooks or credential variables',()=>{
  const env=terminalEnvironment({PATH:'bin',SystemRoot:'C:/Windows',TOKEN:'private',CUSTOM_CREDENTIAL:'private',SHELL_STARTUP:'private',BASH_ENV:'private',ENV:'private',NODE_OPTIONS:'private',ELECTRON_RUN_AS_NODE:'1',EXOMINA_TOOL_TOKEN:'private'});assert.deepEqual(env,{PATH:'bin',SystemRoot:'C:/Windows',TERM:'xterm-256color',COLORTERM:'truecolor'});
});

test('native terminal inventory/stop only uses the current owned Codex thread and refuses stale/foreign handles',async()=>{
  let state={provider:'codex',sessionId:'owned-thread'},live=true;const requests=[];const rpc={request:async(method,args)=>{requests.push({method,args});return method.endsWith('/list')?{data:live?[{processId:'owned-process',command:'synthetic',cwd:'C:/synthetic',itemId:'item'}]:[]}:{};}};
  const terminal=new ProviderTerminals({getContext:async()=>({}),getState:id=>id==='chat'?state:null,getRpc:()=>rpc});const list=await terminal.list('chat');assert.equal(list.entries[0].inputAvailable,false);assert.equal(list.entries[0].canStop,true);const id=list.entries[0].id;
  await assert.rejects(terminal.stop({conversationId:'other',id}),/owned/);await terminal.stop({conversationId:'chat',id});assert.deepEqual(requests.at(-1),{method:'thread/backgroundTerminals/terminate',args:{threadId:'owned-thread',processId:'owned-process'}});
  const fresh=(await terminal.list('chat')).entries[0].id;state={provider:'codex',sessionId:'replacement'};await assert.rejects(terminal.stop({conversationId:'chat',id:fresh}),/owned/);state=null;assert.equal((await terminal.list('chat')).available,false);
});

test('native terminal handles cannot survive a mutable state adopting another thread',async()=>{
  const state={provider:'codex',sessionId:'original'},rpc={request:async()=>({data:[{processId:'reused-process',command:'synthetic',cwd:'C:/synthetic',itemId:'item'}]})},terminal=new ProviderTerminals({getContext:async()=>({}),getState:()=>state,getRpc:()=>rpc});
  const before=(await terminal.list('chat')).entries[0].id;state.sessionId='replacement';const after=(await terminal.list('chat')).entries[0].id;assert.notEqual(before,after);await assert.rejects(terminal.stop({conversationId:'chat',id:before}),/owned/);
});

test('agent terminal input turns line breaks into Enter, keeps backslashes and sends named keys',async()=>{
  const f=fixture(),id=await open(f);try{
    await f.terminal.call('terminal_input',{id,text:'cd C:\\new\\tmp\n'},'chat');
    await f.terminal.call('terminal_input',{id,text:'a\r\nb',keys:['enter','ctrl+c','up']},'chat');
    await f.terminal.call('terminal_input',{id,keys:['escape']},'chat');
    assert.deepEqual(f.writes,['cd C:\\new\\tmp\r','a\rb\r\x03\x1b[A','\x1b']);
    await assert.rejects(f.terminal.call('terminal_input',{id,keys:['ctrl+alt+del']},'chat'),/Unknown terminal key/);
    await assert.rejects(f.terminal.call('terminal_input',{id},'chat'),/text or at least one key/);
    assert.equal(f.writes.length,3);
  }finally{f.terminal.close();}
});

async function auditFixture(t, lookup) {
  t.mock.timers.enable({apis: ['setInterval']});
  const workspace = path.join(tmpdir(), 'synthetic-terminal-audit');
  const reads = {slow: 0, other: 0};
  const denied = new Set(), stopped = [];
  let observing = false;
  const terminal = new TerminalPtySessions({
    async getContext(conversationId) {
      if (observing) {
        await lookup(conversationId, ++reads[conversationId]);
      }
      return {workspace, permissionMode: 'full'};
    },
    check({conversationId}) {
      if (denied.has(conversationId)) {
        throw Error('Synthetic policy denial');
      }
    },
    killTree: pty => pty.kill(),
  });
  t.after(async () => {
    terminal.close();
    await tick();
  });
  const records = ['slow', 'other'].map(id => ({
    id, conversationId: id, workspace, status: 'running', owner: 'user',
  }));
  await terminal.adopt(records, record => {
    let exit;
    return {
      onData: () => ({dispose() {}}),
      onExit(callback) {
        exit = callback;
        return {dispose() {}};
      },
      kill() {
        stopped.push(record.id);
        exit({exitCode: 0});
      },
    };
  });
  observing = true;
  return {
    terminal, reads, denied, stopped,
    async advance() {
      t.mock.timers.tick(1000);
      await tick();
    },
  };
}

test('a pending terminal audit leaves the other terminal on its own cadence', async t => {
  const held = Promise.withResolvers();
  const f = await auditFixture(t, id => id === 'slow' ? held.promise : undefined);
  try {
    for (let i = 0; i < 7; i++) {
      await f.advance();
    }
    f.denied.add('other');
    await f.advance();

    assert.deepEqual(
      {reads: {...f.reads}, stopped: [...f.stopped]},
      {reads: {slow: 1, other: 8}, stopped: ['other']},
    );
    held.resolve();
    await tick();
    await f.advance();
    assert.deepEqual(f.reads, {slow: 2, other: 8});

    f.terminal.close();
    await f.advance();
    assert.deepEqual(f.reads, {slow: 2, other: 8});
  } finally {
    held.resolve();
    await tick();
  }
});

test('global terminal revalidation acts on each result before all checks finish', async t => {
  const held = Promise.withResolvers();
  const f = await auditFixture(t, id => id === 'slow' ? held.promise : undefined);
  f.denied.add('other');
  const pass = f.terminal.revalidate();
  try {
    const finished = await Promise.race([pass.then(() => true), tick().then(() => false)]);
    assert.equal(finished, false);
    assert.deepEqual(
      {reads: {...f.reads}, stopped: [...f.stopped]},
      {reads: {slow: 1, other: 1}, stopped: ['other']},
    );
    held.reject(Error('Synthetic workspace read failure'));
    await pass;
    assert.deepEqual(f.stopped, ['other', 'slow']);
  } finally {
    held.resolve();
    await pass;
  }
});

test('an explicit revalidation checks the selected terminal while its audit waits', async t => {
  const held = Promise.withResolvers();
  const f = await auditFixture(t, (id, read) => {
    if (id === 'slow' && read === 1) {
      return held.promise;
    }
  });
  let pass;
  try {
    await f.advance();
    const otherReads = f.reads.other;
    f.denied.add('slow');
    pass = f.terminal.revalidate('slow');
    const finished = await Promise.race([pass.then(() => true), tick().then(() => false)]);
    assert.equal(finished, true);
    assert.deepEqual(f.reads, {slow: 2, other: otherReads});
    assert.deepEqual(f.stopped, ['slow']);
    held.resolve();
    await tick();
    assert.deepEqual(f.stopped, ['slow']);
  } finally {
    held.resolve();
    await pass;
  }
});
