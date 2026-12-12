// Finite local JSON-RPC fixture; never connects a network or invokes a real tool.
import readline from 'node:readline';
import fs from 'node:fs';
import {MCP_CATALOG_CASES,catalogTool} from './mcp-catalog-cases.mjs';
const [scenario='single',logFile] = process.argv.slice(2);
const selected=MCP_CATALOG_CASES.find(c=>c.id===scenario) || ({
  'invalid-definition':{pages:[{tools:[catalogTool('first')],nextCursor:'more'},{tools:[{name:'invalid'}]}]},
  'pending-second':{pages:[{tools:[catalogTool('first')],nextCursor:'wait'}]},
})[scenario];
if(!selected)throw Error('Unknown synthetic scenario.');
let page=0;
const input=readline.createInterface({input:process.stdin});
const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
input.on('line',line=>{
  const m=JSON.parse(line);
  if(logFile)fs.appendFileSync(logFile,JSON.stringify({method:m.method,params:m.params})+'\n');
  if(m.id===undefined)return;
  if(m.method==='initialize')send(m.id,{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'finite-synthetic-catalog',version:'1'}});
  else if(m.method==='tools/list'){
    if(scenario==='pending-second' && page===1)return;
    if(scenario==='malformed'){send(m.id,{tools:[catalogTool('first')],nextCursor:0});return;}
    const value=selected.pages?.[page++];
    if(value)send(m.id,value);
    else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:'synthetic request failed'}})+'\n');
  }else if(m.method==='tools/call')send(m.id,{content:[{type:'text',text:'synthetic:'+m.params.name}]});
  else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'synthetic method unavailable'}})+'\n');
});
input.on('close',()=>process.exit(0));
