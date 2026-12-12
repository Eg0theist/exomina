import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {createDataExport,writeDataExportFile} from '../desktop/data-export.mjs';
import {mkdtemp,readFile,readdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';

function setup({count=385,large=true,invalid=false,failAt=-1}={}){
 const trace=[];
 const records=Array.from({length:count},(_,id)=>({
  id,count:1,eventKey:'event-'+id,role:id%17===0?'thinking':'user',
  kind:id%17===0?'reasoning':'message',date:null,metadata:{fixture:id},
  sourceHash:'hash-'+id,text:'Original '+id+' / '+(large?'q'.repeat(8192):'small')+' / 終🦊'
 }));
 const chat={id:'history',title:'Export fixture',provider:'fixture',messages:[{id:'message',role:'user',content:'Visible sample'}]};
 const deps={store:{state:{conversations:[chat]},conversation:id=>{a.equal(id,chat.id);return chat;}},
  memory:{list:async()=>[]},archive:{exportDocuments:()=>[]},
  chatMemoryTree:{
   stats:async id=>{a.equal(id,chat.id);return {total:count};},
   originals:async(id,{offset,limit,through})=>{
    a.equal(id,chat.id);a.equal(limit,128);a.equal(through,count);trace.push({op:'read',offset});
    if(offset===failAt)throw Error('fixture source stopped');
    const batch=records.slice(offset,Math.min(offset+limit,through));
    return {originals:batch,snapshot:through,nextOffset:invalid?offset:(offset+batch.length<through?offset+batch.length:null)};
   }
  }};
 return {deps,trace,records,chat};
}
function withoutTime(value){return {...value,exportedAt:'fixed'};}
async function collect(f,format='json',scope='chats'){
 const chunks=[];
 const result=await createDataExport(f.deps,{scope,format},{write:async chunk=>{f.trace.push({op:'write',characters:chunk.length});chunks.push(chunk);}});
 return {text:chunks.join(''),result};
}
for(const format of ['json','markdown']){
 test(format+' original batches reach the writer before another source batch is fetched',async()=>{
  const f=setup();const {text,result}=await collect(f,format);
  const reads=f.trace.filter(item=>item.op==='read');
  a.deepEqual(reads.map(item=>item.offset),[0,128,256,384]);
  const firstWrite=f.trace.findIndex(item=>item.op==='write');
  const secondRead=f.trace.findIndex(item=>item.op==='read'&&item.offset===128);
  a.ok(firstWrite>=0&&firstWrite<secondRead,JSON.stringify(f.trace.slice(0,8)));
  for(let i=1;i<reads.length;i++){
   const here=f.trace.indexOf(reads[i]),prior=f.trace.indexOf(reads[i-1]);
   a.ok(f.trace.slice(prior+1,here).some(item=>item.op==='write'),'write output before fetching offset '+reads[i].offset);
  }
  a.equal(result.content,undefined);
  for(const record of f.records)if(record.role!=='thinking')a.ok(text.includes(record.text));
  a.ok(!text.includes(f.records[0].text),'hidden source omitted');
 });
 test(format+' does not fetch later batches after its writer rejects',async()=>{
  const f=setup();
  await a.rejects(createDataExport(f.deps,{scope:'chats',format},{write:async()=>{throw Error('fixture writer stopped');}}),/fixture writer stopped/);
  a.ok(f.trace.filter(item=>item.op==='read').length<=1,JSON.stringify(f.trace));
 });
}
for(const scope of ['chat','chats','all','memory']){
 test('streamed JSON retains collected schema and values for '+scope,async()=>{
  const first=setup({count:259,large:false}),second=setup({count:259,large:false});
  const input={scope,format:'json',conversationId:'history'};
  const expected=JSON.parse((await createDataExport(first.deps,input)).content),chunks=[];
  await createDataExport(second.deps,input,{write:async part=>chunks.push(part)});
  const actual=JSON.parse(chunks.join(''));a.deepEqual(withoutTime(actual),withoutTime(expected));
  if(scope!=='memory'){
   a.equal(actual.chats[0].chatMemory.originalCount,259);
   a.equal(actual.chats[0].chatMemory.exportedCount,243);
   a.equal(actual.chats[0].chatMemory.originals.length,243);
   a.deepEqual(Object.keys(expected.chats[0].chatMemory),['format','version','originalCount','exportedCount','provenance','originals']);
  }else a.deepEqual(second.trace,[]);
 });
}
test('streamed Markdown has the same exact structure as collected output',async()=>{
 const f=setup({count:259,large:false}),g=setup({count:259,large:false});
 const expected=(await createDataExport(f.deps,{scope:'all',format:'markdown'})).content;
 const actual=(await collect(g,'markdown','all')).text;
 const normalize=text=>text.replace(/Exported: [^\n]+/,'Exported: fixture-time');
 a.equal(normalize(actual),normalize(expected));
});
test('malformed source pagination still rejects',async()=>{
 const f=setup({invalid:true});
 await a.rejects(collect(f),/pagination/);
});
test('an invalid original snapshot boundary still rejects',async()=>{
 const f=setup({count:2});f.deps.chatMemoryTree.stats=async()=>({total:-1});
 await a.rejects(collect(f),/source count/);
});
test('source failures retain an existing real export and remove temporary output',async()=>{
 const parent=path.resolve(tmpdir()),dir=await mkdtemp(path.join(parent,'original-export-stream-'));
 try{
  a.equal(path.dirname(dir),parent);
  const target=path.join(dir,'history.json');await writeFile(target,'previous export bytes');
  const f=setup({failAt:128});
  let partialBytes=0;const read=f.deps.chatMemoryTree.originals;
  f.deps.chatMemoryTree.originals=async(...args)=>{
   if(args[1].offset===128){
    const temporary=(await readdir(dir)).find(name=>name.startsWith('.exomina-export-'));
    partialBytes=temporary?(await stat(path.join(dir,temporary))).size:0;
   }
   return read(...args);
  };
  await a.rejects(writeDataExportFile(f.deps,{scope:'chats',format:'json'},target),/fixture source stopped/);
  a.ok(partialBytes>0,'failure must follow an actual temporary-file write');
  a.equal(await readFile(target,'utf8'),'previous export bytes');
  a.deepEqual(await readdir(dir),['history.json']);
 }finally{await rm(dir,{recursive:true,force:true});}
});

for(const format of ['json','markdown']){
 test(format+' stops consuming source batches while a write acknowledgement is held',async()=>{
  const f=setup();let acknowledge,entered;
  const held=new Promise(resolve=>{acknowledge=resolve;}),firstWrite=new Promise(resolve=>{entered=resolve;});
  let writes=0;
  const pending=createDataExport(f.deps,{scope:'chats',format},{write:async()=>{if(!writes++){entered();await held;}}});
  await firstWrite;
  try{
   await new Promise(resolve=>setImmediate(resolve));
   a.deepEqual(f.trace.map(item=>item.offset),[0]);
  }finally{acknowledge();await pending;}
  a.equal(f.trace.length,4);
 });
 test(format+' reads real SQLite history only through its frozen boundary',async()=>{
  const parent=path.resolve(tmpdir()),dir=await mkdtemp(path.join(parent,'original-export-sqlite-'));
  const tree=new ChatMemoryTree(dir);await tree.init();
  try{
   for(let id=0;id<131;id++)await tree.append('history',{key:'sqlite-'+id,role:'user',kind:'user',text:'Database original '+id+' / 🦊'});
   const calls=[],f=setup({count:0});
   f.deps.chatMemoryTree={
    stats:async id=>{const header=await tree.stats(id);await tree.append(id,{key:'after-snapshot',role:'user',kind:'user',text:'Unincluded later database append'});return header;},
    originals:async(id,options)=>{calls.push({...options});return tree.originals(id,options);}
   };
   const {text}=await collect(f,format);
   a.deepEqual(calls,[{offset:0,limit:128,through:131},{offset:128,limit:128,through:131}]);
   a.ok(!text.includes('Unincluded later database append'));
   if(format==='json'){
    const memory=JSON.parse(text).chats[0].chatMemory;
    a.equal(memory.originalCount,131);a.equal(memory.exportedCount,131);
    a.equal(memory.originals[130].text,'Database original 130 / 🦊');
   }else{a.ok(text.includes('Original boundary: 131 records.'));a.ok(text.includes('Database original 130 / 🦊'));}
  }finally{await tree.close();a.equal(path.dirname(dir),parent);await rm(dir,{recursive:true,force:true});}
 });
 for(const hidden of [false,true]){
  test(format+' preserves multiple chats with empty and '+(hidden?'all-hidden':'escaped')+' histories',async()=>{
   function matrix(){
    const f=setup({count:129,large:false});
    for(const row of f.records){row.role=hidden?'thinking':'user';row.kind=hidden?'reasoning':'message';row.text='Quoted "value" \\ literal\nsecond\tline 🦊 '+row.id;}
    f.deps.store.state.conversations.push({id:'empty',title:'Empty history',messages:[]},{id:'private',private:true,messages:[]});
    const oldStats=f.deps.chatMemoryTree.stats;
    f.deps.chatMemoryTree.stats=async id=>id==='empty'?{total:0}:oldStats(id);
    return f;
   }
   const f=matrix(),expected=await createDataExport(matrix().deps,{scope:'chats',format});
   const {text}=await collect(f,format);
   if(format==='json'){
    const parsed=JSON.parse(text);a.deepEqual(withoutTime(parsed),withoutTime(JSON.parse(expected.content)));
    a.equal(parsed.chats.length,2);a.equal(parsed.chats[0].chatMemory.originalCount,129);
    a.equal(parsed.chats[0].chatMemory.exportedCount,hidden?0:129);
    a.deepEqual(parsed.chats[1].chatMemory.originals,[]);a.equal(parsed.chats[1].chatMemory.exportedCount,0);
    if(!hidden)a.equal(parsed.chats[0].chatMemory.originals[128].text,f.records[128].text);
   }else a.equal(text.replace(/Exported: [^\n]+/,'TIME'),expected.content.replace(/Exported: [^\n]+/,'TIME'));
  });
 }
}

const invalidPages=[
 ['missing array',page=>{page.originals=null;},/batch/],
 ['empty array',page=>{page.originals=[];},/batch/],
 ['oversized array',page=>{page.originals=Array(129).fill(page.originals[0]);},/batch/],
 ['wrong snapshot',page=>{page.snapshot++;},/batch/],
 ['wrong id',page=>{page.originals[0].id++;},/record/],
 ['non-leaf count',page=>{page.originals[0].count=2;},/record/],
 ['non-text original',page=>{page.originals[0].text=null;},/record/],
 ['extra record after boundary',page=>{page.originals.push({...page.originals[1],id:2});},/record/],
 ['nonterminal last cursor',page=>{page.nextOffset=2;},/pagination/]
];
for(const [label,corrupt,error] of invalidPages){
 test('streaming rejects '+label,async()=>{
  const f=setup({count:2,large:false}),read=f.deps.chatMemoryTree.originals;
  f.deps.chatMemoryTree.originals=async(...args)=>{const page=await read(...args);corrupt(page);return page;};
  await a.rejects(collect(f),error);
 });
}

for(const format of ['json','markdown']){
 test(format+' retains one complete fallback original across text pages',async()=>{
  const f=setup({count:3,large:false}),calls=[];
  delete f.deps.chatMemoryTree.originals;
  f.records[1].text='Fallback opening\n'+'f'.repeat(70000)+' / final 🦊';
  f.deps.chatMemoryTree.zoom=async(_id,id,count,{offset,limit})=>{
   a.equal(count,1);a.equal(limit,32000);calls.push({id,offset});
   const source=f.records[id],end=Math.min(source.text.length,offset+limit);
   return {...source,text:source.text.slice(offset,end),offset,nextOffset:end<source.text.length?end:null};
  };
  const {text}=await collect(f,format);
  a.deepEqual(calls.filter(item=>item.id===1).map(item=>item.offset),[0,32000,64000]);
  if(format==='json'){
   const history=JSON.parse(text).chats[0].chatMemory;
   a.equal(history.originalCount,3);a.equal(history.exportedCount,2);
   a.equal(history.originals[0].text,f.records[1].text);
  }else a.ok(text.includes(f.records[1].text));
 });
 test(format+' rejects a nonadvancing fallback page',async()=>{
  const f=setup({count:1});delete f.deps.chatMemoryTree.originals;
  f.deps.chatMemoryTree.zoom=async()=>({...f.records[0],offset:0,nextOffset:0});
  await a.rejects(collect(f,format),/pagination/);
 });
}
