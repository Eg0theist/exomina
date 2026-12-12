import {performance} from 'node:perf_hooks';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ChatMemoryTree} from '../desktop/chat-memory-tree.mjs';
import {ChatMemorySearch,runIndexRequest} from '../desktop/chat-memory-search.mjs';
export function evaluateRecall(search,rows,{k=5,chatIds}={}){
  const groups={};
  for(const row of rows){
    if(!['exact','paraphrase'].includes(row.kind)||!Array.isArray(row.expected)||!row.expected.length)throw Error('Invalid recall case');
    const start=performance.now(),hits=search.find(row.query,{chatIds,limit:k,offset:0}).results;
    const latencyMs=performance.now()-start,ids=new Set(hits.map(h=>h.chatId+':'+h.id));
    const recall=row.expected.filter(id=>ids.has(id)).length/row.expected.length;
    (groups[row.kind]??=[]).push({recall,latencyMs});
  }
  return Object.fromEntries(Object.entries(groups).map(([kind,rows])=>[kind,{queries:rows.length,recallAtK:rows.reduce((a,r)=>a+r.recall,0)/rows.length,meanLatencyMs:rows.reduce((a,r)=>a+r.latencyMs,0)/rows.length,k}]));
}
export async function syntheticRecall(rows){
  const dir=await mkdtemp(path.join(os.tmpdir(),'synthetic-recall-'));
  let search,tree;
  try{
    tree=await new ChatMemoryTree(dir).init();
    await tree.append('synthetic',{key:'one',kind:'user',text:'The bicycle is stored in the garage.',createdAt:'2026-11-01T10:00:00Z'});
    await tree.append('synthetic',{key:'two',kind:'user',text:'The dentist appointment is on Tuesday.',createdAt:'2026-11-01T10:00:00Z'});
    search=await new ChatMemorySearch(dir).init();runIndexRequest(dir,{type:'sync',chatId:'synthetic'});
    return {label:'synthetic',...evaluateRecall(search,rows,{k:1,chatIds:['synthetic']})};
  }finally{await search?.close();await tree?.close();await rm(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const rows=(await readFile(process.argv[2]||new URL('../test/fixtures/retrieval-synthetic.jsonl',import.meta.url),'utf8')).trim().split(String.fromCharCode(10)).map(JSON.parse);
  console.log(JSON.stringify(await syntheticRecall(rows),null,2));
}
