import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';

const sharedSession=(view,session)=>view?.protocolVersion===1&&view.capabilities?.terminalOutput===true&&
  view.sessions.some(item=>item.id===session?.id&&item.conversationId===session?.conversationId);

export default function PhoneWork({remote,online,active,refreshKey}){
  const [value,setValue]=useState(null),[error,setError]=useState(''),[output,setOutput]=useState(null),[busy,setBusy]=useState(false);
  const [statusError,setStatusError]=useState('');
  const lifetime=useRef(null);
  // Retire the old visit at commit, before passive effects or late replies.
  useLayoutEffect(()=>{
    const owner={remote,live:!!(active&&online&&remote),version:0,view:null,pending:null};
    lifetime.current=owner;setValue(null);setOutput(null);setBusy(false);setError('');setStatusError('');
    return()=>{owner.live=false;};
  },[active,online,remote]);
  const owns=owner=>owner.live&&lifetime.current===owner;
  function acceptView(owner,next){
    // Keep terminal contents only in the explicit output snapshot.
    const {output:ignored,...metadata}=next;
    owner.view=metadata;setValue(metadata);setStatusError('');
    setOutput(current=>sharedSession(next,current)?current:null);
    if(owner.pending&&!sharedSession(next,owner.pending.session)){
      owner.pending=null;setBusy(false);
    }
  }
  useEffect(()=>{
    const owner=lifetime.current;if(!owner?.live)return;
    const version=++owner.version;
    remote.invoke('phone.work').then(next=>{
      if(owns(owner)&&version===owner.version)acceptView(owner,next);
    }).catch(()=>{
      if(owns(owner)&&version===owner.version)setStatusError('This computer does not currently provide terminal status to the phone.');
    });
  },[active,online,remote,refreshKey]);
  if(!active)return null;
  async function read(session){
    const owner=lifetime.current;
    if(!owner?.live||owner.remote!==remote||owner.pending||!sharedSession(owner.view,session))return;
    const request={session,version:++owner.version};owner.pending=request;
    const ownsRead=()=>owns(owner)&&owner.pending===request;
    setBusy(true);setError('');setOutput(null);
    try{
      const next=await remote.invoke('phone.work',{id:session.id,conversationId:session.conversationId});
      if(!ownsRead())return;
      // A newer metadata request stays authoritative. Compatible list refreshes
      // need not discard an explicitly requested output snapshot.
      if(request.version===owner.version)acceptView(owner,next);
      if(!ownsRead())return;
      if(!sharedSession(owner.view,session)||!sharedSession(next,session)||next.output?.id!==session.id)throw Error('This shared terminal is no longer available. Refresh status and try again.');
      setOutput({...next.output,conversationId:session.conversationId,title:session.title||'Shared terminal'});
    }catch(failure){
      if(ownsRead())setError(failure.message);
    }finally{
      if(ownsRead()){owner.pending=null;setBusy(false);}
    }
  }
  return <section className="phone-card"><h2>Shared terminals</h2>{(error||statusError)&&<p role="status">{error||statusError}</p>}{value?.protocolVersion===1&&<><p>{value.capabilities.terminalOutput?'Recent output is available on request.':'Enable terminal output sharing in Phone access on your computer to read output here.'}</p>{!value.sessions.length&&<p>No shared AI terminal sessions.</p>}{value.sessions.map(session=><article key={session.id}><strong>{session.title}</strong><p>{session.status}{session.keepAlive?' · Kept through app restart':''}</p><button disabled={!online||busy||!value.capabilities.terminalOutput} onClick={()=>read(session)}>Read recent output</button></article>)}</>}{output&&online&&<details open><summary>Output from {output.title} · observed at {new Date(output.observedAt).toLocaleTimeString()}</summary><pre className="phone-terminal-output">{output.text||'No retained output.'}</pre></details>}</section>;
}
