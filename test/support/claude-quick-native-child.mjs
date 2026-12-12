// Finite synthetic executable; never invokes a model, shell, account or network.
const scenario=process.argv[2];
if(!['null','nonzero','success'].includes(scenario))throw Error('Unknown synthetic case');
process.stdin.resume();
process.stdin.on('end',()=>{
  const text=scenario==='null'?'null':JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Native Grüße 雪 😀'});
  const bytes=Buffer.from(text+'\n');
  // Split inside a UTF-8 character to exercise the production stream decoder.
  const at=scenario==='null'?2:bytes.indexOf(Buffer.from('ü'))+1;
  process.stdout.write(bytes.subarray(0,at));
  setTimeout(()=>process.stdout.write(bytes.subarray(at),()=>{process.exitCode=scenario==='nonzero'?7:0;}),5);
});
