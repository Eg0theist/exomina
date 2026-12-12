// Finite synthetic stdio fixture; never starts a service or reads host data.
import {createInterface} from 'node:readline';
const input=createInterface({input:process.stdin});
const finish=code=>{input.close();process.stdin.destroy();process.stdout.end(()=>{process.exitCode=code;});};
const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
input.on('line',line=>{const m=JSON.parse(line);
 if(m.method==='fixture/stop'){if(m.params?.kind==='invalid')process.stdout.write('null\n');else finish(m.params?.kind==='nonzero'?7:0);return;}
 if(m.id===undefined)return;
 if(m.method==='initialize')send(m.id,{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'finite-session-fixture',version:'1'}});
 else if(m.method==='tools/list')send(m.id,{tools:[{name:'echo',inputSchema:{type:'object',properties:{text:{type:'string'}}}}]});
 else if(m.method==='tools/call'){if(m.params?.arguments?.hold)return;send(m.id,{content:[{type:'text',text:m.params?.arguments?.text||'exact-fixture-result'}]});}
});
input.on('close',()=>process.stdin.destroy());
setTimeout(()=>finish(2),process.argv[2]==='qa'?45000:8000).unref();
