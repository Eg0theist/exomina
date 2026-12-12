import React,{useState} from 'react';
import {Blocks,ChevronDown} from 'lucide-react';
import './sidebar-navigation.css';

const FEATURES_OPEN_KEY='exomina.sidebar.featuresOpen';
const readOpen=()=>{try{return localStorage.getItem(FEATURES_OPEN_KEY)==='1';}catch{return false;}};

export default function SidebarNav({items,featureItems=[],page,onNavigate,newMemoryCount=0,needsConnection=false}){
 const [storedOpen,setStoredOpen]=useState(readOpen);
 const grouped=featureItems.length>=2,currentFeature=grouped&&featureItems.some(item=>item.id===page),open=storedOpen||currentFeature;
 const all=grouped?items:[...items,...featureItems];
 function toggle(){const next=!open;setStoredOpen(next);try{localStorage.setItem(FEATURES_OPEN_KEY,next?'1':'0');}catch{}}
 return <nav className="nav-list sidebar-navigation" aria-label="Main navigation">{all.map(({id,label,icon:Icon,disabled=false,expanded})=><button type="button" key={id} aria-label={label} disabled={disabled} aria-expanded={expanded} aria-current={page===id?'page':undefined} aria-describedby={id==='memory'&&newMemoryCount>0?'new-memory-description':undefined} title={disabled?'Notes are unavailable in temporary chats':label} className={`nav-item nav-utility ${page===id||expanded?'active':''}`} onClick={()=>onNavigate(id)}>
  <Icon size={16} strokeWidth={1.7}/><span>{label}</span>
  {id==='memory'&&newMemoryCount>0&&<><span className="nav-dot memory-update-dot" role="img" aria-label="New memories"/><span className="sr-only" id="new-memory-description">{newMemoryCount} new memories to review</span></>}
  {id==='connections'&&needsConnection&&<span className="nav-dot"/>}
 </button>)}
 {grouped&&<>
  <button type="button" aria-label="Features" aria-expanded={open} aria-controls="sidebar-features-list" className={`nav-item nav-utility nav-features-toggle ${currentFeature?'active':''}`} onClick={toggle}><Blocks size={16} strokeWidth={1.7}/><span>Features</span><ChevronDown size={13} style={{marginLeft:'auto',transform:open?'rotate(180deg)':undefined}} aria-hidden="true"/></button>
  {open&&<div className="nav-features-sub" id="sidebar-features-list">{featureItems.map(({id,label})=><button type="button" key={id} aria-label={label} aria-current={page===id?'page':undefined} className={`nav-item ${page===id?'active':''}`} onClick={()=>onNavigate(id)}><span>{label}</span></button>)}</div>}
 </>}</nav>;
}
