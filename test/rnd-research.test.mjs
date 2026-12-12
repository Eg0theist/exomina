import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,utimes} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Rnd,rndSpec,rndTaskUpdate,rndPrompt,RND_RESEARCH_LIMIT} from '../desktop/rnd.mjs';
import {researchSearch,researchSearchInput,researchSearchUrl,parseResearchResults,openAlexAbstract,RESEARCH_SOURCES} from '../desktop/research-search.mjs';
import {rndCandidateChanges} from '../desktop/rnd-adoption.mjs';
import {hostAction} from '../desktop/permissions.mjs';
import {RndPrivateText,rndOutgoingText,rndToolText} from '../desktop/rnd-execution.mjs';

const epoch=Date.parse('2026-11-09T01:00:00Z');
const input={name:'Improve this project',objective:'Find useful improvements.',sourceFolder:'C:/projects/source',provider:'codex'};
const reading=now=>({fetchStatus:'ready',updatedAt:new Date(now).toISOString(),windows:[{id:'weekly',label:'Weekly',usedPercent:20,resetsAt:new Date(now+4*86400000).toISOString()}]});
const response=(body,{status=200}={})=>({ok:status>=200&&status<300,status,body:null,text:async()=>typeof body==='string'?body:JSON.stringify(body)});

test('research search validates input and uses only the fixed public host for each source',()=>{
  for(const bad of [{},{source:'web',query:'x y'},{source:'papers',query:'a'},{source:'papers',query:'memory',limit:11},{source:'papers',query:'memory',limit:1.5}])assert.throws(()=>researchSearchInput(bad));
  for(const source of Object.keys(RESEARCH_SOURCES)){
    const url=new URL(researchSearchUrl(researchSearchInput({source,query:'agent memory & recall',limit:3})));
    assert.equal(url.host,RESEARCH_SOURCES[source].host);assert.equal(url.protocol,'https:');
    assert.match(decodeURIComponent(url.search),/agent memory & recall/);
  }
  assert.equal(hostAction('research_search',{source:'papers'}).kind,'read');
});

test('research search normalizes repositories, issues, papers, arXiv and discussions',()=>{
  const repos=parseResearchResults('repositories',{items:[{full_name:'org/tool',html_url:'https://github.com/org/tool',description:' Local\n first ',stargazers_count:1200,language:'TypeScript',pushed_at:'2026-10-01T00:00:00Z',license:{spdx_id:'MIT'}},{full_name:'bad',html_url:'javascript:alert(1)'}]});
  assert.deepEqual(repos,[{title:'org/tool',url:'https://github.com/org/tool',summary:'Local first',stars:1200,language:'TypeScript',updated:'2026-10-01',license:'MIT',archived:false}]);
  const issues=parseResearchResults('issues',{items:[{title:'Leak',html_url:'https://github.com/o/r/issues/1',state:'open',comments:4,updated_at:'2026-09-01T00:00:00Z',body:'Steps'},{title:'PR',html_url:'https://github.com/o/r/pull/2',pull_request:{}}]});
  assert.equal(issues[0].kind,'issue');assert.equal(issues[1].kind,'pull request');
  assert.equal(openAlexAbstract({world:[1],Hello:[0]}),'Hello world');
  const papers=parseResearchResults('papers',{results:[{display_name:'Memory for agents',doi:'https://doi.org/10.1/x',publication_date:'2025-02-03',cited_by_count:7,abstract_inverted_index:{agents:[1],Memory:[0]},primary_location:{source:{display_name:'Venue'}}}]});
  assert.deepEqual(papers[0],{title:'Memory for agents',url:'https://doi.org/10.1/x',date:'2025-02-03',venue:'Venue',citations:7,openAccess:null,summary:'Memory agents'});
  const atom=`<feed><entry><id>http://arxiv.org/abs/2501.00001v1</id><published>2025-01-01T00:00:00Z</published><title>Retrieval &amp; Planning</title><summary>Long
 abstract</summary><author><name>A. Author</name></author></entry></feed>`;
  assert.deepEqual(parseResearchResults('arxiv',atom),[{title:'Retrieval & Planning',url:'http://arxiv.org/abs/2501.00001v1',date:'2025-01-01',authors:['A. Author'],summary:'Long abstract'}]);
  const hn=parseResearchResults('discussions',{hits:[{title:'Show HN',url:'',objectID:'42',points:10,num_comments:3,created_at:'2026-01-01T00:00:00Z'}]});
  assert.equal(hn[0].url,'https://news.ycombinator.com/item?id=42');
});

test('research search reports rate limits, HTTP errors and oversized responses without throwing raw data',async()=>{
  const calls=[];
  const ok=await researchSearch({source:'repositories',query:'tool',limit:1},{fetchImpl:async(url,options)=>{calls.push({url,options});return response({items:[{full_name:'a/b',html_url:'https://github.com/a/b'}]});}});
  assert.equal(ok.results.length,1);assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.headers.authorization,undefined);
  await assert.rejects(researchSearch({source:'issues',query:'tool'},{fetchImpl:async()=>response('',{status:403})}),/rate limit/);
  await assert.rejects(researchSearch({source:'papers',query:'tool'},{fetchImpl:async()=>response('',{status:500})}),/HTTP 500/);
  await assert.rejects(researchSearch({source:'papers',query:'tool'},{fetchImpl:async()=>response('x'.repeat(1600001))}),/too much data/);
  await assert.rejects(researchSearch({source:'papers',query:'tool'},{fetchImpl:async()=>response('not json')}),/unreadable/);
  await assert.rejects(researchSearch({source:'papers',query:'tool'},{fetchImpl:async()=>{throw Error('offline');}}),/could not be reached: offline/);
});

test('task records keep public sources, a fixed baseline and helper review; private or malformed sources are dropped',()=>{
  const update=rndTaskUpdate('[RND_TASK]'+JSON.stringify({title:'T',doneWhen:'d',baseline:'3 of 10 fail',review:'Helper: watch edge case',sources:[{title:'Repo',url:'https://github.com/a/b',kind:'repository',finding:'f',verdict:'experiment'},{title:'Note',url:'exomina://notes/1',kind:'owner'},{title:'Creds',url:'https://user:pw@example.com/'},{title:'Odd kind',url:'https://example.com/x',kind:'secret',verdict:'maybe'}]})+'[/RND_TASK]');
  assert.equal(update.baseline,'3 of 10 fail');assert.equal(update.review,'Helper: watch edge case');
  assert.deepEqual(update.sources.map(item=>[item.title,item.kind,item.verdict]),[['Repo','repository','experiment'],['Odd kind','web','noted']]);
});

function fixture(reports,{inspect}={}){
  let now=epoch,index=0;const store={state:{},save:async()=>{}};
  const service=new Rnd({store,now:()=>now,timers:{setTimeout:()=>({}),setInterval:()=>({}),clearTimeout(){},clearInterval(){}},refreshUsage:async()=>reading(now),prepare:async()=>({workspace:'C:/candidates/one',sourceRevision:'r',createdAt:'2026-11-08T00:00:00.000Z'}),inspectCandidate:inspect,execute:async request=>{await request.onStarted('chat-1');return {conversationId:'chat-1',text:reports[index++]};}});
  return {service,store,advance:ms=>{now+=ms;}};
}
const record=value=>'Report\n[RND_TASK]'+JSON.stringify(value)+'[/RND_TASK]';

test('the research record deduplicates sources across steps, feeds the next prompt and stays bounded',async()=>{
  const reports=[record({title:'Scouted task',area:'memory',doneWhen:'test passes',baseline:'before',status:'continue',sources:[{title:'Paper A',url:'https://doi.org/1',kind:'paper',finding:'old view',verdict:'noted'},{title:'Repo B',url:'https://github.com/b',kind:'repository',finding:'approach',verdict:'experiment'}]}),
    record({title:'Scouted task',status:'done',check:'test passes: 4/4',baseline:'changed later',sources:[{title:'Paper A',url:'https://doi.org/1',kind:'paper',finding:'new view',verdict:'adopt'}]})];
  const inspected=[];
  const f=fixture(reports,{inspect:async program=>{inspected.push(program.candidateCreatedAt);return {checkedAt:new Date(epoch).toISOString(),files:[{path:'src/a.js',status:'modified'}],conflicts:0,truncated:false};}});
  await f.service.save(input);const id=f.service.view().programs[0].id;
  await f.service.run(id,true);await f.service.pending;f.advance(60000);
  let program=f.service.view().programs[0];
  assert.equal(program.research.length,2);assert.equal(program.tasks[0].baseline,'before');
  const prompt=rndPrompt(program,{id:'next'},epoch);assert.match(prompt,/Repo B/);assert.match(prompt,/"baseline":"before"/);
  await f.service.run(id,true);await f.service.pending;
  program=f.service.view().programs[0];
  assert.deepEqual(program.research.map(item=>[item.title,item.verdict,item.finding]),[['Repo B','experiment','approach'],['Paper A','adopt','new view']]);
  assert.equal(program.tasks[0].status,'done');assert.equal(program.tasks[0].baseline,'before','the baseline is fixed when first recorded');
  assert.deepEqual(inspected,['2026-11-08T00:00:00.000Z','2026-11-08T00:00:00.000Z']);
  assert.equal(program.adoption.files[0].path,'src/a.js');
  // Bounded record.
  const many=Array.from({length:RND_RESEARCH_LIMIT+15},(_,n)=>({title:'S'+n,url:'https://example.com/'+n,kind:'web'}));
  const g=fixture(Array.from({length:10},(_,n)=>record({title:'Bulk '+n,status:'rejected',sources:many.slice(n*10,n*10+10)})));
  await g.service.save({...input,maxCyclesPerDay:20});const gid=g.service.view().programs[0].id;
  for(let n=0;n<10;n++){await g.service.run(gid,true);await g.service.pending;g.advance(60000);}
  assert.equal(g.service.view().programs[0].research.length,RND_RESEARCH_LIMIT);
});

test('a failed adoption check is recorded without failing the step, and manual refresh waits for the active step',async()=>{
  const f=fixture([record({title:'T',status:'continue'})],{inspect:async()=>{throw Error('disk busy');}});
  await f.service.save(input);const id=f.service.view().programs[0].id;
  await f.service.run(id,true);await f.service.pending;
  const program=f.service.view().programs[0];
  assert.equal(program.steps.at(-1).status,'complete');assert.equal(program.adoption.error,'disk busy');
  await assert.rejects(f.service.refreshAdoption(id),/disk busy/);
  const g=fixture([]);await g.service.save(input);await assert.rejects(g.service.refreshAdoption(g.service.view().programs[0].id),/unavailable/);
});

test('scheduled waiting between steps says so plainly instead of looking stopped',async()=>{
  const f=fixture([record({title:'T',status:'continue'})]);
  await f.service.save({...input,continuous:false});const id=f.service.view().programs[0].id;
  await f.service.toggle(id,true);await f.service.run(id);await f.service.pending;
  assert.match(f.service.view().programs[0].reason,/^Between steps: the next one starts automatically/);
});

test('candidate changes list edited files only, flag source drift, and skip R&D bookkeeping',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'rnd-adopt-'));
  try{
    const source=path.join(root,'source'),candidate=path.join(root,'candidate');
    for(const dir of [source,candidate,path.join(candidate,'src'),path.join(source,'src'),path.join(candidate,'.rnd-evidence'),path.join(candidate,'node_modules')])await mkdir(dir,{recursive:true});
    const old=new Date('2026-11-01T00:00:00Z'),since='2026-11-02T00:00:00.000Z';
    const put=async(file,text,time)=>{await writeFile(file,text);if(time)await utimes(file,time,time);};
    await put(path.join(source,'src','same.js'),'a',old);await put(path.join(candidate,'src','same.js'),'a',old);
    await put(path.join(source,'src','edited.js'),'a',old);await put(path.join(candidate,'src','edited.js'),'b');
    await put(path.join(source,'src','drift.js'),'source later');await put(path.join(candidate,'src','drift.js'),'candidate');
    await put(path.join(source,'src','untouched.js'),'source later');await put(path.join(candidate,'src','untouched.js'),'a',old);
    await put(path.join(source,'src','reverted.js'),'a',old);await put(path.join(candidate,'src','reverted.js'),'a');
    await put(path.join(candidate,'src','new.test.js'),'n');
    await put(path.join(source,'src','gone.js'),'g',old);await put(path.join(source,'src','later.js'),'added to source after the snapshot');await put(path.join(source,'src','image.js'),Buffer.from([0,1,2]),old);
    await put(path.join(candidate,'RND-REPORT.md'),'r');await put(path.join(candidate,'.rnd-evidence','log.txt'),'l');await put(path.join(candidate,'node_modules','x.js'),'x');
    const result=await rndCandidateChanges({workspace:candidate,sourceFolder:source,since});
    assert.equal(result.exact,false);
    assert.deepEqual(result.files.map(item=>[item.path,item.status,!!item.sourceChangedSince]),[['src/drift.js','modified',true],['src/edited.js','modified',false],['src/gone.js','deleted',false],['src/new.test.js','added',false]]);
    assert.equal(result.conflicts,1);assert.equal(result.truncated,false);
    // With snapshot hashes the comparison is exact, including an edit that kept its old timestamp.
    const {createHash}=await import('node:crypto');const h=value=>createHash('sha256').update(value).digest('hex');
    await put(path.join(candidate,'src','same.js'),'z',old);
    const baseline={'src/same.js':h('a'),'src/edited.js':h('a'),'src/drift.js':h('a'),'src/untouched.js':h('a'),'src/reverted.js':h('a'),'src/gone.js':h('g')};
    const exact=await rndCandidateChanges({workspace:candidate,sourceFolder:source,since,baseline});
    assert.equal(exact.exact,true);
    assert.deepEqual(exact.files.map(item=>[item.path,item.status,!!item.sourceChangedSince]),[['src/drift.js','modified',true],['src/edited.js','modified',false],['src/gone.js','deleted',false],['src/new.test.js','added',false],['src/same.js','modified',false]]);
    await assert.rejects(rndCandidateChanges({workspace:candidate,sourceFolder:source,since:'unknown'}),/unknown/);
    assert.equal((await rndCandidateChanges({workspace:candidate,sourceFolder:source,since,limit:1})).truncated,true);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('the private-context guard refuses verbatim reuse in outgoing calls but allows paraphrase and public text',()=>{
  const guard=new RndPrivateText();
  assert.equal(guard.leaks('anything at all may pass before context is read'),false);
  guard.learn(rndToolText({content:[{type:'text',text:JSON.stringify({text:'Alex said the reboot takes almost five minutes because of the USB hub in the office'})}]}));
  const blocked=value=>guard.leaks(value);
  assert.equal(blocked('reboot takes almost five minutes because of'),true);
  assert.equal(blocked('https://www.bing.com/search?q=reboot+takes+almost+five+minutes+because+of'),true);
  assert.equal(blocked('REBOOT   takes Almost five-minutes because, of'),true);
  assert.equal(blocked('slow Windows restart diagnosis with external USB storage'),false);
  assert.deepEqual(rndOutgoingText('research_search',{query:'q'}),['q']);
  assert.deepEqual(rndOutgoingText('model_consult',{task:'t',context:'c'}),['t','c',undefined]);
  assert.deepEqual(rndOutgoingText('workspace_read',{path:'x'}),[]);
});

test('candidate files and commands may repeat what the shared source holds, but never the owner’s own words',async()=>{
  const {RndCandidateText,rndRepeatsPrivateText}=await import('../desktop/rnd-execution.mjs');
  const root=await mkdtemp(path.join(os.tmpdir(),'exomina-rnd-candidate-'));
  try{
    const imports="import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
    await mkdir(path.join(root,'test'),{recursive:true});await mkdir(path.join(root,'.rnd-research'),{recursive:true});
    await writeFile(path.join(root,'test','usage.test.mjs'),imports+"test('usage',()=>assert.ok(true));\n");
    await writeFile(path.join(root,'test','notes.test.mjs'),imports);
    // R&D's own drafts are not shared source, so they never make owner text acceptable.
    await writeFile(path.join(root,'.rnd-research','draft.md'),'the lighthouse keeper paints the stairs blue every second winter');
    const guard=new RndPrivateText();
    guard.learn('Chat excerpt: '+imports+' Later he wrote that the lighthouse keeper paints the stairs blue every second winter. Ran node --test test/usage.test.mjs test/notes.test.mjs');
    const lane={privateText:guard,candidateText:new RndCandidateText(root)};
    const refused=(name,args)=>rndRepeatsPrivateText(name,args,lane);
    // The previous check refused every one of these, including ordinary test files.
    assert.equal(guard.leaks(imports),true);
    assert.equal(await refused('workspace_write',{path:'test/fresh.test.mjs',content:imports+"test('fresh',()=>{});\n"}),false);
    assert.equal(await refused('workspace_shell',{command:'node --test test/usage.test.mjs test/notes.test.mjs'}),false);
    assert.equal(await refused('workspace_write',{path:'notes.md',content:'He said the lighthouse keeper paints the stairs blue every second winter.'}),true);
    assert.equal(await refused('workspace_write',{path:'the/lighthouse/keeper/paints/the/stairs.md',content:'x'}),true);
    assert.equal(await refused('workspace_shell',{command:'curl "https://example.test/?q=lighthouse+keeper+paints+the+stairs+blue"'}),true);
    // Searches, addresses and helper requests leave the machine and stay strict.
    assert.equal(await refused('research_search',{query:imports}),true);
    assert.equal(await refused('model_consult',{provider:'codex',task:imports}),true);
    assert.equal(await refused('workspace_write',{path:'notes.md',content:'A paraphrase about painting stairs in winter.'}),false);
    assert.equal(await rndRepeatsPrivateText('workspace_write',{content:imports},{privateText:guard}),true,'without a candidate index nothing is exempt');
  }finally{await rm(root,{recursive:true,force:true});}
});

test('an R&D chat teaches the guard only its tool output, not R&D’s own reports, step requests or commands',async()=>{
  const {rndContextText}=await import('../desktop/rnd-execution.mjs');
  const rndChat=id=>id==='rnd';
  const wrap=value=>JSON.stringify({notice:'n',...value});
  const find=rndContextText('conversation_find',wrap({mode:'find',results:[
    {conversation:{id:'rnd'},role:'assistant',kind:'assistant',source:'conversation',snippet:'own report sentence'},
    {conversation:{id:'rnd'},role:'tool',kind:'tool',source:'tool',snippet:'workspace_shell {"command":"node --test test/a.test.mjs"}'},
    {conversation:{id:'rnd'},role:'tool',kind:'echo',source:'tool',snippet:'owner note echoed in tool output'},
    {conversation:{id:'main'},role:'user',kind:'user',source:'conversation',snippet:'owner chat words'},
  ]}),rndChat);
  assert.deepEqual(find,['owner note echoed in tool output','owner chat words']);
  const search=rndContextText('conversation_search',wrap({mode:'search',results:[{conversation:{id:'rnd'},message:{role:'assistant'},snippet:'own report'},{conversation:{id:'main'},message:{role:'user'},snippet:'owner words'}]}),rndChat);
  assert.deepEqual(search,['owner words']);
  const timeline=[{kind:'tool',name:'workspace_shell',input:'{"command":"node --test x"}',output:'ok 1'},{kind:'tool',name:'notes_read',input:'{}',output:'Owner "quoted" note\nline two'}];
  const page='Report text.\n\nVisible work timeline (untrusted conversation/tool history):\n'+JSON.stringify(timeline,null,2);
  assert.deepEqual(rndContextText('conversation_read',wrap({mode:'message',conversation:{id:'rnd'},text:page}),rndChat),['ok 1','Owner "quoted" note\nline two']);
  assert.deepEqual(rndContextText('conversation_read',wrap({mode:'messages',conversation:{id:'rnd'},messages:[{preview:'Own report only'}]}),rndChat),[]);
  const other=wrap({mode:'message',conversation:{id:'main'},text:page});
  assert.deepEqual(rndContextText('conversation_read',other,rndChat),[other]);
  assert.deepEqual(rndContextText('notes_read','note text',rndChat),['note text']);
  assert.deepEqual(rndContextText('conversation_find','not json',rndChat),['not json']);
});

test('the R&D host checks outgoing text with the candidate index and learns chat reads through the R&D filter',async()=>{
  const main=await readFile(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.match(main,/if\(await rndRepeatsPrivateText\(name,args,lanes\.rnd\)\)throw/);
  assert.match(main,/for\(const text of rndContextText\(name,rndToolText\(result\),/);
  const execution=await readFile(new URL('../desktop/rnd-execution.mjs',import.meta.url),'utf8');
  assert.match(execution,/candidateText:new RndCandidateText\(spec\.workspace\)/);
});

test('X/Twitter reading is limited to search, profiles, single posts and lists; other sites are unaffected',async()=>{
  const {rndSocialPage}=await import('../desktop/rnd-execution.mjs');
  for(const url of ['https://x.com/search?q=agent%20memory&f=live','https://twitter.com/karpathy','https://www.x.com/simonw/status/1234567890','https://x.com/simonw/lists','https://x.com/i/lists/987654321'])assert.deepEqual(rndSocialPage(url),{allowed:true},url);
  for(const url of ['https://x.com/search','https://x.com/home','https://x.com/messages','https://x.com/settings/account','https://x.com/intent/post?text=hi','https://x.com/i/flow/logout','https://x.com/logout','https://x.com/compose/post','https://x.com/simonw/status/123/likes','https://x.com/notifications','http://x.com/simonw','https://x.com/i/bookmarks'])assert.deepEqual(rndSocialPage(url),{allowed:false},url);
  assert.equal(rndSocialPage('https://github.com/x/home'),null);assert.equal(rndSocialPage('not a url'),null);
  const update=rndTaskUpdate('[RND_TASK]'+JSON.stringify({title:'T',sources:[{title:'Post',url:'https://x.com/a/status/1',kind:'social',verdict:'noted'}]})+'[/RND_TASK]');
  assert.equal(update.sources[0].kind,'social');
  assert.match(rndPrompt({...rndSpec(input),workspace:'C:/c'},{id:'s'},epoch),/x\.com\/search\?q=/);
});
