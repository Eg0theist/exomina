/** One current result per user action. A list refresh cannot undo a completed
 * operation, and an unrelated action cannot erase its failure. No work retries. */
export function createFeatureActionFeedback({refresh,changed,formatError=error=>error?.message||String(error)}){
  const entries=new Map(),running=new Map();
  const publish=()=>changed([...entries.values()],new Set(running.keys()));
  const put=(key,value)=>{entries.delete(key);entries.set(key,{key,...value});publish();};
  function run(key,label,operation,message,refreshAfter=true){
    if(running.has(key))return running.get(key);
    // Register before calling user work, but invoke it synchronously: React
    // controlled inputs restore their DOM value when the event handler returns.
    let accept,reject;
    const admitted=new Promise((resolve,fail)=>{accept=resolve;reject=fail;});
    const task=(async()=>{
      let result;
      try{result=await admitted;}
      catch(error){
        put(key,{label,status:'error',message:formatError(error)});
        if(refreshAfter)await refresh().catch(()=>{});
        return false;
      }
      const success=typeof message==='function'?message(result):message;
      try{
        if(refreshAfter)await refresh();
        if(success)put(key,{label,status:'success',message:success});
        else{entries.delete(key);publish();}
      }catch(error){
        put(key,{label,status:'warning',message:`Action completed, but the feature list could not refresh. ${formatError(error)}`,success});
      }
      return true;
    })().finally(()=>{running.delete(key);publish();});
    running.set(key,task);put(key,{label,status:'pending',message:'Working…'});
    try{accept(operation?.());}catch(error){reject(error);}
    return task;
  }
  return {
    run,
    fail:(key,label,error)=>put(key,{label,status:'error',message:formatError(error)}),
    notice:(key,label,message)=>put(key,{label,status:'success',message}),
    dismiss(key){if(!running.has(key)){entries.delete(key);publish();}},
    refresh(){
      return run('refresh','Refresh feature list',async()=>{
        const before=new Map(entries);
        await refresh();
        for(const [key,entry]of before){
          if(entries.get(key)===entry&&entry.status==='warning'){
            if(entry.success)entries.set(key,{key,label:entry.label,status:'success',message:entry.success});
            else entries.delete(key);
          }
        }
        if(entries.get('load')===before.get('load'))entries.delete('load');
      },undefined,false);
    }
  };
}
