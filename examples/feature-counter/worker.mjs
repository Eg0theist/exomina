// Trusted Node example. Self-contained; only its own feature data is used.
import {createInterface} from 'node:readline';
import {readFile,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
const file=path.join(process.env.EXOMINA_FEATURE_DATA,'counter.json');
const definitions=[{name:'counter',description:'Read the local counter, or add an integer between -1000 and 1000. Changes only this feature’s saved counter.',inputSchema:{type:'object',properties:{add:{type:'integer',minimum:-1000,maximum:1000}},additionalProperties:false}}];
let queue=Promise.resolve();
createInterface({input:process.stdin}).on('line',line=>{queue=queue.then(async()=>{
  let message;try{message=JSON.parse(line);if(message.id===undefined)return;let result;
    if(message.method==='initialize')result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'Exomina counter example',version:'1.0.0'}};
    else if(message.method==='tools/list')result={tools:definitions};
    else if(message.method==='tools/call'){
      if(message.params?.name!=='counter')throw Error('Unknown tool.');const add=message.params.arguments?.add;
      if(add!==undefined&&(!Number.isInteger(add)||Math.abs(add)>1000))throw Error('Use an integer between -1000 and 1000.');
      let value=0,label='Counter';try{value=JSON.parse(await readFile(file,'utf8')).value;}catch(error){if(error.code!=='ENOENT')throw error;}
      try{label=JSON.parse(await readFile(process.env.EXOMINA_FEATURE_SETTINGS_FILE,'utf8')).label||label;}catch(error){if(error.code!=='ENOENT')throw error;}
      if(add!==undefined){value+=add;if(!Number.isSafeInteger(value))throw Error('Counter value is too large.');const temporary=file+'.tmp';await writeFile(temporary,JSON.stringify({value}),{encoding:'utf8',mode:0o600});await rename(temporary,file);}
      result={content:[{type:'text',text:JSON.stringify({label,value})}]};
    }else throw Error('Unknown MCP request.');
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n');
  }catch(error){if(message?.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:error.message}})+'\n');}
});});
