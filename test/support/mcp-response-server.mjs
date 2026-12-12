// Finite synthetic stdio server used only by production-client checks.
import readline from 'node:readline';
import {once} from 'node:events';
import {appendFileSync} from 'node:fs';
const [scenario='healthy',log]=process.argv.slice(2);
const input=readline.createInterface({input:process.stdin});
let queue=Promise.resolve();
let heldRequest;
async function output(value,chunkBytes=65536){
 const bytes=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value)+'\n');
 for(let at=0;at<bytes.length;at+=chunkBytes){if(!process.stdout.write(bytes.subarray(at,at+chunkBytes)))await once(process.stdout,'drain');if(chunkBytes===1)await new Promise(resolve=>setImmediate(resolve));}
}
const reply=(id,result)=>({jsonrpc:'2.0',id,result});
input.on('line',line=>{queue=queue.then(async()=>{
 const m=JSON.parse(line);if(log)appendFileSync(log,JSON.stringify({scenario,...m})+'\n');
 if(m.method==='initialize'){
  if(scenario==='null-initialize')return output(Buffer.from('null\n'));
  return output(reply(m.id,{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'synthetic-'+scenario,version:'1'}}));
 }
 if(m.method==='tools/list')return output(reply(m.id,{tools:[{name:'echo',description:'Synthetic response fixture.',inputSchema:{type:'object'}}]}));
 if(m.method!=='tools/call')return;
 if (scenario === 'cancellation') {
   const {hold, text} = m.params.arguments;
   if (hold) {
     heldRequest = m.id;
     return;
   }
   const late = reply(heldRequest, {content: [{type: 'text', text: 'late result'}]});
   const current = reply(m.id, {content: [{type: 'text', text}]});
   return output(Buffer.from(JSON.stringify(late) + '\n' + JSON.stringify(current) + '\n'));
 }
 if(scenario==='null-response')return output(Buffer.from('null\n'+JSON.stringify(reply(m.id,{content:[{type:'text',text:'must not be delivered'}]}))+'\n'));
 if(scenario==='eof'){
  await output(Buffer.from(JSON.stringify(reply(m.id,{content:[{type:'text',text:'unterminated'}]}))));
  input.close();process.stdin.destroy();process.stdout.end();return;
 }
 if(scenario==='decoder')return output(Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":'+m.id+',"result":{"content":[{"type":"text","text":"ä 中文 🧭 '),Buffer.from([0xc3,0x28,0xf0,0x9f]),Buffer.from('"}]}}\n')]),1);
 if(scenario==='large')return output(reply(m.id,{content:[{type:'text',text:'x'.repeat(8*1024*1024)}],structuredContent:{size:8*1024*1024}}),4096);
 await output({jsonrpc:'2.0',id:'synthetic-ping',method:'ping'});
 await output({jsonrpc:'2.0',id:'synthetic-roots',method:'roots/list'});
 return output(reply(m.id,{content:[{type:'text',text:'synthetic ä 中文 🧭'},{type:'image',mimeType:'image/png',data:'c3ludGhldGlj'}],structuredContent:{synthetic:true}}),3);
}).catch(()=>{input.close();process.stdin.destroy();process.exitCode=1;});});
input.on('close',()=>{queue.finally(()=>{process.stdin.destroy();process.stdout.end();});});
