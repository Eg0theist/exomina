import {useEffect,useState} from 'react';
import {api} from './transport.js';

/** Enabled walled-off features that offer a sidebar page or a panel beside chats, honouring the user's placement choices. */
export default function useFeatureSurfaces(enabled=true){
  const [surfaces,setSurfaces]=useState({pages:[],panels:[]});
  useEffect(()=>{
    if(!enabled||!api)return undefined;
    let live=true,serial=0;
    const load=async()=>{
      const mine=++serial;
      try{
        const [view,hosts]=await Promise.all([api.invoke('features.view',{content:false}),api.invoke('features.hosts',{})]);
        if(!live||mine!==serial)return;
        const rows=(view.packages||[]).filter(row=>row.enabled&&row.kind==='sandboxed'&&row.app);
        setSurfaces({
          pages:rows.filter(row=>row.app.page&&hosts?.[row.id]?.placements?.page!==false).map(row=>({id:row.id,name:row.name,title:row.app.page.title||row.name})),
          panels:rows.filter(row=>row.app.panel&&hosts?.[row.id]?.placements?.panel!==false).map(row=>({id:row.id,name:row.name,title:row.app.panel.title||row.name}))
        });
      }catch{}
    };
    load();
    // state.changed fires often while replies run; one refresh per quiet second is enough.
    let timer=null;
    const off=api.onEvent(event=>{if(event.type==='state.changed'&&!timer)timer=setTimeout(()=>{timer=null;load();},1000);});
    return()=>{live=false;clearTimeout(timer);off();};
  },[enabled]);
  return surfaces;
}
