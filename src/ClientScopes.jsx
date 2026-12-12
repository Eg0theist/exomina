import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import './client-scopes.css';

export default function ClientScopes({invoke=(method,payload)=>api.invoke(method,payload),onChange=()=>{}}){
  const [status,setStatus]=useState(null),[organizationId,setOrganization]=useState(''),[clientId,setClient]=useState(''),[orgName,setOrgName]=useState(''),[clientName,setClientName]=useState(''),[projectName,setProjectName]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[refreshError,setRefreshError]=useState('');
  const visit=useRef(null),pending=useRef(null),read=useRef(0);
  // Draft ownership and selection ownership are independent. Advancing on every
  // edit also preserves an intentional edit or selection away and back.
  const revision=useRef({organization:0,client:0,project:0,selection:0});
  const current=owner=>visit.current===owner;
  const load=async owner=>{
    const request=++read.current;
    try{
      const next=await invoke('clients.status');
      if(!current(owner)||request!==read.current)return;
      if(next.revision<owner.minimumRevision)throw Error('The list predates the confirmed creation. Reopen Settings to refresh it.');
      setStatus(next);setRefreshError('');
    }catch(e){if(current(owner)&&request===read.current)setRefreshError(e.message);}
  };
  useEffect(()=>{
    const owner={minimumRevision:0};visit.current=owner;load(owner);
    return()=>{if(current(owner)){visit.current=null;read.current++;pending.current=null;}};
  },[]);
  const chooseOrganization=id=>{
    revision.current.selection++;revision.current.client++;revision.current.project++;
    setOrganization(id);setClient('');
  };
  const chooseClient=id=>{
    revision.current.selection++;revision.current.project++;
    setClient(id);
  };
  const acknowledged=(owner,collection,result,generation)=>{
    owner.minimumRevision=Math.max(owner.minimumRevision,generation);
    // Keep a confirmed option usable even when the subsequent list read fails.
    // These are display options only; authorization remains in the service.
    setStatus(previous=>({...previous,
      organizations:previous?.organizations||[],clients:previous?.clients||[],
      [collection]:[...(previous?.[collection]||[]).filter(item=>item.id!==result.id),{id:result.id,name:result.name,...(collection==='clients'?{organizationId:result.organizationId}:{})}]
    }));
  };
  const change=async(method,payload,accept)=>{
    const owner=visit.current;
    if(!owner||pending.current)return;
    const operation={owner};pending.current=operation;
    read.current++;setBusy(true);setError('');setNotice('');setRefreshError('');
    try{
      let result;
      try{result=await invoke(method,payload);}
      catch(e){if(current(owner))setError(e.message);return;}
      if(!current(owner))return;
      accept(result,owner);
      // Parent refresh can unmount this visit, throw, or return a promise.
      // None of those can turn an acknowledged creation into a failed create.
      try{await onChange();}
      catch(e){if(current(owner))setError('Creation succeeded, but other views could not be refreshed. '+e.message);}
      if(current(owner))await load(owner);
    }finally{
      if(pending.current===operation){pending.current=null;if(current(owner))setBusy(false);}
    }
  };
  const clients=status?.clients.filter(client=>client.organizationId===organizationId)||[];
  return <section className="settings-card client-scopes"><h2>Client workspaces</h2>
    <p>Create a fresh project with its own memory and conversations. The AI cannot search other clients or your personal library from that project.</p>
    <p className="field-help">Local desktop owner controls only. Tools without client boundaries, shared skills, file execution and AI voice are unavailable inside these projects. This does not create employee accounts or an operating-system sandbox.</p>
    {error&&<p role="alert" className="inline-error">{error}</p>}{refreshError&&<p role="alert" className="inline-error">Client workspace list could not be refreshed. {refreshError}</p>}{notice&&<p role="status">{notice}</p>}
    <form onSubmit={event=>{
      event.preventDefault();const submitted={...revision.current};
      change('clients.manage',{action:'createOrganization',name:orgName},(reply,owner)=>{
        acknowledged(owner,'organizations',reply.result,reply.revision);
        if(revision.current.organization===submitted.organization)setOrgName('');
        if(revision.current.selection===submitted.selection)chooseOrganization(reply.result.id);
        setNotice(`Created organization ${reply.result.name}.`);
      });
    }}>
      <label>Organization name<input aria-label="Organization name" value={orgName} maxLength={120} onChange={event=>{revision.current.organization++;setOrgName(event.target.value);}}/></label><button className="secondary-button" disabled={busy||!orgName.trim()}>Create organization</button>
    </form>
    <label>Organization<select aria-label="Client organization" value={organizationId} onChange={event=>chooseOrganization(event.target.value)}><option value="">Choose organization</option>{status?.organizations.map(org=><option key={org.id} value={org.id}>{org.name}</option>)}</select></label>
    <form onSubmit={event=>{
      event.preventDefault();const submitted={...revision.current};
      change('clients.manage',{action:'createClient',organizationId,name:clientName},(reply,owner)=>{
        acknowledged(owner,'clients',reply.result,reply.revision);
        if(revision.current.client===submitted.client)setClientName('');
        if(revision.current.selection===submitted.selection)chooseClient(reply.result.id);
        setNotice(`Created client ${reply.result.name}.`);
      });
    }}>
      <label>Client name<input aria-label="Client name" value={clientName} maxLength={120} onChange={event=>{revision.current.client++;setClientName(event.target.value);}}/></label><button className="secondary-button" disabled={busy||!organizationId||!clientName.trim()}>Create client</button>
    </form>
    <label>Client<select aria-label="Workspace client" value={clientId} onChange={event=>chooseClient(event.target.value)}><option value="">Choose client</option>{clients.map(client=><option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
    <form onSubmit={event=>{
      event.preventDefault();const submitted={...revision.current};
      change('clients.createProject',{organizationId,clientId,name:projectName},project=>{
        if(revision.current.project===submitted.project)setProjectName('');
        setNotice(`Created ${project.name}. Select it in a new chat’s project menu.`);
      });
    }}>
      <label>New project name<input aria-label="Client project name" value={projectName} maxLength={80} onChange={event=>{revision.current.project++;setProjectName(event.target.value);}}/></label><button className="primary-button" disabled={busy||!clientId||!projectName.trim()}>Create isolated project</button>
    </form>
    <p>Existing conversations keep their original boundaries. Start a new chat in the client project.</p>
  </section>;
}
