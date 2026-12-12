import React,{useEffect,useState} from 'react';
import {Play,Pause,ArrowLeft,ArrowRight,MessageSquare,Folder,ShieldCheck,Brain,CheckCircle,Plug} from 'lucide-react';
import {TUTORIAL_DEMOS,DEMO_SCENE_MS} from './tutorial-demos.mjs';

const ICONS={connection:Plug,question:MessageSquare,answer:CheckCircle,project:Folder,memory:Brain,permission:ShieldCheck};
export default function TutorialDemo({onStart}){
  const [selected,setSelected]=useState(TUTORIAL_DEMOS[0].id),[scene,setScene]=useState(0),[playing,setPlaying]=useState(false);
  const demo=TUTORIAL_DEMOS.find(item=>item.id===selected),current=demo.scenes[scene],Icon=ICONS[current.kind];
  useEffect(()=>{
    const hidden=()=>{if(document.hidden)setPlaying(false);};
    document.addEventListener('visibilitychange',hidden);
    return()=>document.removeEventListener('visibilitychange',hidden);
  },[]);
  useEffect(()=>{
    if(!playing)return;
    const timer=setTimeout(()=>{if(scene===demo.scenes.length-1)setPlaying(false);else setScene(value=>value+1);},DEMO_SCENE_MS);
    return()=>clearTimeout(timer);
  },[playing,scene,selected]);
  return <section className="tutorial-demo" aria-label="Quick illustrated demos">
    <div className="tutorial-demo-heading"><div><h2>See what you can do</h2><p>20-second illustrated overviews. Captions, no sound.</p></div></div>
    <div className="tutorial-demo-choices" role="group" aria-label="Choose a demo">{TUTORIAL_DEMOS.map(item=><button key={item.id} className="secondary-button" aria-pressed={selected===item.id} onClick={()=>{setPlaying(false);setScene(0);setSelected(item.id);}}>{item.title}</button>)}</div>
    <div className="tutorial-demo-stage" data-scene={scene}>
      <div className="tutorial-demo-illustration">
        <span className="tutorial-demo-example">Example</span>
        <Icon size={30} aria-hidden="true" focusable="false"/>
        <span>{current.label}</span>
        <strong>{current.detail}</strong>
        <div className="tutorial-demo-dots" aria-hidden="true">
          {demo.scenes.map((_,index)=><i key={index} className={index<=scene?'filled':''}/>)}
        </div>
      </div>
      <div className="tutorial-demo-caption" aria-live={playing?'off':'polite'}><small>Scene {scene+1} of {demo.scenes.length}</small><h3>{current.title}</h3><p>{current.caption}</p></div>
    </div>
    <div className="tutorial-demo-controls"><button className="secondary-button" aria-label={playing?'Pause demo':'Play demo'} onClick={()=>{if(!playing&&scene===demo.scenes.length-1)setScene(0);setPlaying(value=>!value);}}>{playing?<Pause size={14}/>:<Play size={14}/>} {playing?'Pause':'Play'}</button><button className="icon-button" aria-label="Previous demo scene" disabled={scene===0} onClick={()=>{setPlaying(false);setScene(value=>value-1);}}><ArrowLeft size={16}/></button><button className="icon-button" aria-label="Next demo scene" disabled={scene===demo.scenes.length-1} onClick={()=>{setPlaying(false);setScene(value=>value+1);}}><ArrowRight size={16}/></button><button className="secondary-button tutorial-demo-guide" onClick={()=>{setPlaying(false);onStart(demo.guide);}}>Try the guided steps<ArrowRight size={14}/></button></div>
    <details className="tutorial-demo-transcript">
      <summary>Read transcript</summary>
      <ol>
        {demo.scenes.map(scene=>(
          <li key={scene.title}>
            <h3>{scene.title}</h3>
            <p>{scene.caption}</p>
            <p className="tutorial-demo-transcript-example">
              Example · <strong>{scene.label}</strong><br/>
              <span>{scene.detail}</span>
            </p>
          </li>
        ))}
      </ol>
    </details>
  </section>;
}
