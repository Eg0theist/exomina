import readline from 'node:readline';
import { APP_VERSION } from './app-version.mjs';
const gateway=process.env.EXOMINA_TOOL_GATEWAY;
if(!gateway||!/^http:\/\/127\.0\.0\.1:\d+\/rpc$/.test(gateway)){process.stderr.write('Missing local Exomina gateway.\n');process.exit(1)}
// One tool call may legitimately run for hours (a delegated worker, a long build). Stop ends it through the run.
const TOOL_CALL_LIMIT=4*3600000;
const ALWAYS_LOAD=new Set(['memory_note','memory_recall']);
const respond=value=>process.stdout.write(JSON.stringify(value)+'\n');
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',async line=>{
  if(line.length>1048576)return;let request;
  try{request=JSON.parse(line);if(request.id===undefined)return;
    let result;
    if(request.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'exomina',version:APP_VERSION}};
    else if(request.method==='ping')result={};
    else if(['tools/list','tools/call'].includes(request.method)){
      const call=request.method==='tools/call';
      const r=await fetch(gateway,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${process.env.EXOMINA_TOOL_TOKEN}`,...(call?{'X-Exomina-Stream':'1'}:{})},body:JSON.stringify({method:request.method,params:request.params,conversationId:process.env.EXOMINA_TOOL_CONVERSATION}),signal:AbortSignal.timeout(call?TOOL_CALL_LIMIT:600000)});
      result=await r.json();if(!r.ok)throw Error(result.error||'Gateway rejected request');
      // A streamed answer arrives as {ok,result|error} after the keep-alive whitespace.
      if(r.headers.get('x-exomina-stream')==='1'){if(!result?.ok)throw Error(result?.error||'The tool failed.');result=result.result;}
      // Memory tools are used constantly; keep their schemas loaded so they are never mistaken for missing.
      if(request.method==='tools/list'&&Array.isArray(result.tools))result.tools=result.tools.map(t=>ALWAYS_LOAD.has(t.name)?{...t,_meta:{...t._meta,'anthropic/alwaysLoad':true}}:t);
    }else {respond({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method not found'}});return}
    respond({jsonrpc:'2.0',id:request.id,result});
  }catch(e){
    // "fetch failed" alone explains nothing. Say that the connection dropped, why if known, and that the tool may have kept going.
    const cause=e?.cause?.code||e?.cause?.message,message=e?.message==='fetch failed'?`The connection to Exomina's tool server dropped${cause?` (${cause})`:''}. The tool may still be running or may have finished; check its result before repeating it.`:e?.name==='TimeoutError'?'The tool did not answer within the time limit. It may still be running; check its result before repeating it.':e.message;
    respond({jsonrpc:'2.0',id:request?.id??null,error:{code:-32000,message}})}
});
