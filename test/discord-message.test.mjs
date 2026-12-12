import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../desktop/store.mjs';
import vm from 'node:vm';
import {AsyncLocalStorage} from 'node:async_hooks';
import {assertNativeScope} from '../desktop/native-tool-scope.mjs';
import {DiscordMessages,DISCORD_MESSAGE_TOOL,OWNER_HOURLY} from '../desktop/discord-message.mjs';
import {MessagingHub,DiscordBridge} from '../desktop/messaging.mjs';
import {hostAction,PermissionPolicy} from '../desktop/permissions.mjs';
import {featureDisabled,assertFeature} from '../desktop/features.mjs';

function fixture(){
  let chat={id:'desktop',messages:[]},scope={active:true},approval=true,allow=true,saved;
  const settings={messaging:{discord:{enabled:true,paired:[{id:'42',chatKey:'100',name:'Alex'}]}}};
  const posts=[],requests=[],messages=new Map();let saves=0,sendHook,saveHook;
  const bridge=new DiscordBridge({token:'synthetic',fetchImpl:async(url,options)=>{
    const body=options.body&&JSON.parse(options.body);
    if(options.method==='POST'){
      const id=String(200+posts.length),message={id,channel_id:'100',author:{id:'55',bot:true},content:body.content};
      posts.push({url,body});messages.set(id,message);await sendHook?.(posts.length);
      return {ok:true,status:200,json:async()=>message};
    }
    return {ok:true,status:200,json:async()=>messages.get(url.split('/').at(-1))};
  }});bridge.me={id:'55'};
  const hub=new MessagingHub({dataDir:'.',getSettings:()=>settings,emit:()=>{}});
  hub.bridges.set('discord',bridge);hub.generations.set('discord',1);
  const policy=new PermissionPolicy({getSettings:()=>({permissionMode:'full'})});
  const make=()=>new DiscordMessages({getChat:id=>id==='desktop'?chat:null,getScope:()=>scope,getHub:()=>hub,
    check:(action)=>{if(!allow)throw Error('tool disabled');const decision=policy.evaluate(action,'desktop');if(decision.decision==='deny')throw Error(decision.reason);},
    approve:async request=>{requests.push(request);assert.equal(policy.evaluate(request.action,'desktop',{requireConfirmation:request.requireConfirmation}).decision,'ask');return typeof approval==='function'?approval(request):approval;},
    save:async()=>{saves++;await saveHook?.(saves);saved=structuredClone(chat);}});
  return {service:make(),make,hub,bridge,posts,requests,messages,settings,chat:()=>chat,saved:()=>saved,saves:()=>saves,
    restart:()=>{chat=structuredClone(saved);},setScope:value=>scope=value,setApproval:value=>approval=value,setAllow:value=>allow=value,onSend:value=>sendHook=value,onSave:value=>saveHook=value};
}
const input={action:'send',recipient:'100',requestId:'book-list-20261113',text:'Book club suggestions:\n\n**Labatut** and Tokarczuk.'};

test('outbound Discord messages are classified as external, and can be disabled in Tools',()=>{
  assert.equal(hostAction('discord_message',input).kind,'external');
  assert.equal(hostAction('discord_message',{action:'receipt'}).kind,'read');
  assert.equal(featureDisabled('discord_message',{disabledFeatures:['messaging']}),true);
  assert.equal(featureDisabled('discord_message',{disabledTools:['discord_message']}),true);
  assert.equal(DISCORD_MESSAGE_TOOL.inputSchema.additionalProperties,false);
});
test('exact text and paired DM require confirmation even in Full access, and Discord suppresses mentions',async()=>{
  const f=fixture();assert.deepEqual((await f.service.call({action:'recipients'},'desktop')).recipients,[{chatKey:'100',name:'Alex'}]);
  const sent=await f.service.call(input,'desktop');assert.equal(sent.status,'acknowledged');
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].requireConfirmation,true);
  assert.deepEqual(JSON.parse(f.requests[0].detail).recipient,{id:'100',name:'Alex'});
  assert.deepEqual(JSON.parse(f.requests[0].detail).messages,[input.text]);assert.equal(f.posts[0].body.content,input.text);
  assert.deepEqual(f.posts[0].body.allowed_mentions,{parse:[]});assert.equal(f.saved().discordOutbox[0].status,'acknowledged');
  const receipt=await f.service.call({action:'receipt',requestId:input.requestId,verify:true},'desktop');
  assert.equal(receipt.verification.status,'verified');assert.equal(f.posts.length,1);
});
test('declined, unpaired and disconnected sends have no outgoing effect',async()=>{
  const f=fixture();f.setApproval(false);await assert.rejects(f.service.call(input,'desktop'),/declined/);
  assert.equal(f.posts.length,0);assert.equal(f.chat().discordOutbox,undefined);
  await assert.rejects(f.service.call({...input,recipient:'999'},'desktop'),/paired/);
  f.hub.bridges.clear();await assert.rejects(f.service.call(input,'desktop'),/disconnected/);
});
test('a reused requestId returns its saved receipt after a restart and rejects changed content',async()=>{
  const f=fixture();await f.service.call(input,'desktop');f.restart();
  assert.equal((await f.make().call(input,'desktop')).status,'acknowledged');assert.equal(f.posts.length,1);
  await assert.rejects(f.make().call({...input,text:'different'},'desktop'),/different message/);
  assert.equal(f.requests.length,1);
});
test('concurrent calls share one approval and one send',async()=>{
  const f=fixture();let release;f.setApproval(()=>new Promise(r=>release=r));
  const a=f.service.call(input,'desktop'),b=f.service.call(input,'desktop');
  await assert.rejects(f.service.call({...input,text:'different'},'desktop'),/different/);
  release(true);const results=await Promise.all([a,b]);assert.deepEqual(results[0],results[1]);assert.equal(f.posts.length,1);
});
test('message arguments cannot change while their approval is open',async()=>{
  const f=fixture(),args={...input};f.setApproval(request=>{args.text='swapped';args.recipient='999';return true;});
  await f.service.call(args,'desktop');assert.equal(f.posts[0].body.content,input.text);assert.match(f.posts[0].url,/channels\/100\/messages$/);
});
test('pairing epochs, permissions, stopped tasks and disabled tools are checked again after approval',async()=>{
  for(const revoke of [f=>f.hub.generations.set('discord',2),f=>f.settings.messaging.discord.paired.splice(0),f=>f.setScope({active:false}),f=>f.setAllow(false)]){
    const f=fixture();f.setApproval(()=>{revoke(f);return true;});await assert.rejects(f.service.call(input,'desktop'));
    assert.equal(f.posts.length,0);
  }
});
test('scope refusals include private, remote, unattended, research, delegated and client tasks',async()=>{
  for(const field of ['private','archived','channel','background','noteWork']){const f=fixture();f.chat()[field]=true;await assert.rejects(f.service.call(input,'desktop'));assert.equal(f.requests.length,0);}
  for(const field of ['noteWork','discovery','rnd','followup','scheduled','delegated','client']){const f=fixture();f.setScope({active:true,[field]:true});await assert.rejects(f.service.call(input,'desktop'));assert.equal(f.requests.length,0);}
});
test('a dispatch record is saved before the POST and multipart acknowledgements are durable',async()=>{
  const f=fixture();f.onSend(()=>{assert.equal(f.saved().discordOutbox[0].parts.at(-1).status,'dispatching');});
  const result=await f.service.call({...input,text:'word '.repeat(700)},'desktop');assert.equal(result.status,'acknowledged');
  assert.equal(f.posts.length,2);assert.equal(f.saved().discordOutbox[0].parts.every(p=>p.status==='acknowledged'),true);
  assert.deepEqual(JSON.parse(f.requests[0].detail).messages,f.posts.map(p=>p.body.content));
});
test('an uncertain accepted POST is never retried automatically, including after restart',async()=>{
  const f=fixture();f.onSend(()=>{throw Error('synthetic lost response');});
  const result=await f.service.call(input,'desktop');assert.equal(result.status,'uncertain');assert.equal(f.posts.length,1);
  f.restart();assert.equal((await f.make().call(input,'desktop')).status,'uncertain');assert.equal(f.posts.length,1);
  const receipt=await f.make().call({action:'receipt',requestId:input.requestId,verify:true},'desktop');assert.equal(receipt.verification.status,'unavailable');
});
test('revocation between parts stops delivery and retains the first acknowledgement',async()=>{
  const f=fixture();f.onSend(()=>{f.hub.generations.set('discord',2);});
  const result=await f.service.call({...input,text:'word '.repeat(700)},'desktop');assert.equal(result.status,'partial');
  assert.equal(result.acknowledgedParts,1);assert.equal(f.posts.length,1);
});
test('a failed journal save cannot send, or replay the request under the same id',async()=>{
  const f=fixture();f.onSave(()=>{throw Error('synthetic disk failure');});
  assert.equal((await f.service.call(input,'desktop')).status,'not_sent');assert.equal(f.posts.length,0);
  assert.equal((await f.service.call(input,'desktop')).status,'not_sent');assert.equal(f.posts.length,0);
});
test('the real chat journal retains an interrupted dispatch and prevents replay after reopening',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'exomina-discord-outbox-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=new Store(dir,{journal:true});await store.init();
  const chat=store.create('codex');chat.title='Synthetic Discord receipt';await store.save();
  const f=fixture();f.onSend(()=>{throw Error('synthetic missing response');});
  const make=storage=>new DiscordMessages({getChat:id=>storage.state.conversations.find(c=>c.id===id),getScope:()=>({active:true}),getHub:()=>f.hub,check:()=>{},approve:async()=>true,save:()=>storage.save()});
  assert.equal((await make(store).call(input,chat.id)).status,'uncertain');
  const reopened=new Store(dir,{journal:true});await reopened.init();
  const result=await make(reopened).call(input,chat.id);assert.equal(result.status,'uncertain');assert.equal(f.posts.length,1);
});
test('failure to persist the dispatch marker prevents the POST',async()=>{
  const f=fixture();f.onSave(count=>{if(count===2)throw Error('synthetic dispatch save failure');});
  assert.equal((await f.service.call(input,'desktop')).status,'uncertain');assert.equal(f.posts.length,0);
});
test('read-only and explicit deny policies refuse outgoing Discord messages',()=>{
  for(const settings of [{permissionMode:'read-only'},{permissionMode:'full',permissionRules:[{effect:'deny',tool:'discord_message',match:''}]}]){
    const policy=new PermissionPolicy({getSettings:()=>settings});assert.equal(policy.evaluate(hostAction('discord_message',input),'desktop',{requireConfirmation:true}).decision,'deny');
  }
});
test('receipt verification catches edited content, wrong authors and wrong channels without posting',async()=>{
  for(const change of [m=>m.content='edited',m=>m.author.id='999',m=>m.channel_id='999']){
    const f=fixture();await f.service.call(input,'desktop');change(f.messages.get('200'));
    const result=await f.service.call({action:'receipt',requestId:input.requestId,verify:true},'desktop');
    assert.equal(result.verification.status,'contradicted');assert.equal(f.posts.length,1);
  }
});
test('unbounded text, unknown fields and arbitrary destinations are refused before approval',async()=>{
  for(const args of [{...input,text:'x'.repeat(10001)},{...input,text:'  '},{...input,recipient:'../../api'},{...input,token:'secret'},{...input,verify:true},{...input,requestId:'x'}]){
    const f=fixture();await assert.rejects(f.service.call(args,'desktop'));assert.equal(f.requests.length,0);assert.equal(f.posts.length,0);
  }
});
test('actual desktop dispatcher and service wiring require approval and enforce cancellation and tool revocation',async()=>{
  const source=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  const f=fixture(),settings={permissionMode:'full'},active=new Map([['desktop',{}]]),requests=[];
  const policy=new PermissionPolicy({getSettings:()=>settings}),toolContext=new AsyncLocalStorage();
  const context={DiscordMessages,hub:f.hub,active,policy,toolContext,assertNativeScope,assertFeature,
    store:{state:{conversations:[f.chat()],settings},save:async()=>{}},clientRuntime:{context:()=>null,assertTool:()=>{}},
    isPrivateChat:()=>false,authorizeReadTool:()=>{},approveResult:async request=>{requests.push(request);return {approved:true,scope:'once'};}};
  const extract=(startText,endText)=>{const start=source.indexOf(startText),end=source.indexOf(endText,start);assert.ok(start>=0&&end>start);return source.slice(start,end);};
  vm.createContext(context);
  vm.runInContext(extract('const discordMessages=new DiscordMessages(', '\nlet chatUploads;'),context);
  vm.runInContext(extract('async function hostTool(', '\nasync function restartForUpdate('),context);
  const result=await context.hostTool('discord_message',input,'desktop');assert.equal(JSON.parse(result.content[0].text).status,'acknowledged');
  assert.equal(requests.length,1);assert.equal(requests[0].requireConfirmation,true);assert.equal(f.posts.length,1);
  settings.disabledTools=['discord_message'];await assert.rejects(context.hostTool('discord_message',{action:'recipients'},'desktop'),/off in Tools/);
  settings.disabledTools=[];active.clear();await assert.rejects(context.hostTool('discord_message',{action:'recipients'},'desktop'),/stopped/);
  active.set('desktop',{});await assert.rejects(toolContext.run({nativeScope:{isActive:()=>false}},()=>context.hostTool('discord_message',{action:'recipients'},'desktop')),/ended/);
});
test('messages to the user’s own Discord account send without a desktop approval, up to an hourly cap',async()=>{
  const f=fixture();f.hub.desktopIdentity=()=>({chatKey:'100',userId:'42'});f.setApproval(false);
  const listed=await f.service.call({action:'recipients'},'desktop');
  assert.equal(listed.recipients[0].owner,true);assert.match(listed.notice,/without approval/);
  const sent=await f.service.call(input,'desktop');
  assert.equal(sent.status,'acknowledged');assert.equal(f.requests.length,0);assert.equal(f.posts.length,1);
  assert.equal(f.saved().discordOutbox[0].unprompted,true);
  for(let i=1;i<OWNER_HOURLY;i++)await f.service.call({...input,requestId:'owner-msg-'+i},'desktop');
  assert.equal(f.requests.length,0);assert.equal(f.posts.length,OWNER_HOURLY);
  // Past the cap it asks again; with approval declined nothing more goes out.
  await assert.rejects(f.service.call({...input,requestId:'owner-over-cap'},'desktop'),/declined/);
  assert.equal(f.requests.length,1);assert.equal(f.posts.length,OWNER_HOURLY);
});
test('other paired accounts still need approval, and deny rules still block the owner',async()=>{
  const f=fixture();f.settings.messaging.discord.paired.push({id:'43',chatKey:'101',name:'Friend'});
  f.hub.desktopIdentity=()=>({chatKey:'100',userId:'42'});f.setApproval(false);
  await assert.rejects(f.service.call({...input,recipient:'101'},'desktop'),/declined/);
  assert.equal(f.requests.length,1);assert.equal(f.posts.length,0);
  f.setAllow(false);await assert.rejects(f.service.call(input,'desktop'),/disabled/);assert.equal(f.posts.length,0);
});
test('an unanswered approval is reported as unanswered, not as declined',async()=>{
  const f=fixture();f.setApproval({approved:false,scope:'deny',timedOut:true});
  await assert.rejects(f.service.call(input,'desktop'),error=>/nobody answered/.test(error.message)&&/did not decline/.test(error.message));
  f.setApproval({approved:false,scope:'deny'});
  await assert.rejects(f.service.call({...input,requestId:'book-list-declined'},'desktop'),/approval declined/);
  assert.equal(f.posts.length,0);
});
