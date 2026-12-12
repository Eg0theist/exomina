import React,{useEffect,useRef,useState} from 'react';
import {resolveTheme} from '../desktop/themes.mjs';
import {api} from './transport.js';
import {startFathom,fathomLights,fathomAt,fathomGeometry} from './fathom.js';
import {helioLine,helioClock,helioWork} from './heliograph.js';
import {useWorkHour,workStamp} from './work-hour.js';
import './fathom.css';

function Column({appearance,theme,hud:bare,working,waiting,message,privateChat,onOpenRnd,selectedId,selectedTitle,others,needsInput}){
  const root=useRef(null),canvas=useRef(null),engine=useRef(null),sceneRef=useRef({}),geometry=useRef(fathomGeometry(1,1)),rowsRef=useRef([]),lamp=useRef(null);
  const [view,setView]=useState('water'),[focus,setFocus]=useState(null);
  const {state,program,rows,day,offline,now,redraw}=useWorkHour({working,waiting,message,privateChat,selectedId,selectedTitle,others});
  const shown=privateChat||needsInput?'conversation':view;
  rowsRef.current=rows;
  const lines=fathomLights(rows,now,geometry.current),research=program?.status==='running';
  const pointed=focus===null?null:lines.find(item=>item.id===focus)||null;
  sceneRef.current={mode:state.mode,rows,day,quiet:!bare||shown!=='water',focus:pointed?.id??null,deep:state.mode==='working'||research};

  useEffect(()=>{
    const run=startFathom(canvas.current,{motion:appearance.motion,colors:theme.colors,scene:()=>({...sceneRef.current,lamp:lamp.current}),
      onGeometry:g=>{geometry.current=g;const style=root.current?.style;if(style){style.setProperty('--fs',g.top+'px');style.setProperty('--ff',g.floor+'px');style.setProperty('--fb',g.bed+'px');}redraw();},
      subscribeVisibility:callback=>api.onEvent?.(event=>{if(event.type==='companion.visibility')callback(event.visible===true);})});
    engine.current=run;return()=>{run.stop();engine.current=null;};
  },[appearance.motion,theme.colors.ink,theme.colors.accent,theme.colors.leaf,theme.colors.danger,theme.colors.warn]);
  const signature=rows.length+':'+(rows.at(-1)?.id||'')+':'+(rows.at(-1)?.text?.length||0)+':'+(rows.at(-1)?.status||'');
  useEffect(()=>engine.current?.refresh(),[state.mode,bare,shown,signature,pointed?.id]);
  // The pointer is a lamp: what it falls on shows its words, and the nearest light is read in full.
  useEffect(()=>{
    const dark=()=>{lamp.current=null;setFocus(null);};
    if(!bare||shown!=='water')return dark();
    const move=event=>{
      if(event.target?.closest?.('.composer-region,.fathom-corner'))return dark();
      const box=canvas.current?.getBoundingClientRect();if(!box)return;
      const x=event.clientX-box.left,y=event.clientY-box.top,t=Date.now();lamp.current={x,y};
      setFocus(fathomAt(x,y,fathomLights(rowsRef.current,t,geometry.current),engine.current?.moving()?t:0)?.id??null);
    };
    window.addEventListener('pointermove',move);document.addEventListener('pointerleave',dark);
    return()=>{window.removeEventListener('pointermove',move);document.removeEventListener('pointerleave',dark);lamp.current=null;};
  },[bare,shown]);

  const work=helioWork(rows,{working:state.mode==='working'}),liveRow=rows.findLast(row=>row.live&&!['note','status'].includes(row.kind));
  const lastRow=rows.at(-1),prose=rows.findLast(row=>row.text||row.kind==='plan'),tool=rows.findLast(row=>row.kind==='tool');
  const trace=!pointed&&tool&&(tool.live||!prose||workStamp(tool)>=workStamp(prose))?tool:null;
  const line=pointed?pointed.full:waiting?'A question is waiting for you.':prose?helioLine(prose.text||prose.label,240):state.mode==='working'?'Working. Nothing has come down yet.':'Nothing moves.';
  const minutes=pointed?Math.round((now-pointed.at)/60000):0;
  const status=pointed?`${helioClock(pointed.at)} · ${pointed.source} · ${minutes<1?'at the surface':minutes+' min down'}`:waiting?'Your turn':state.mode==='working'?`${work.doing}${(liveRow||prose||lastRow)?.source?' · '+(liveRow||prose||lastRow).source:''}`:lastRow?`Calm since ${helioClock(workStamp(lastRow))}`:'Nothing this hour';
  return <div className="fathom" ref={root} data-mode={state.mode} data-view={bare?shown:undefined}>
    <canvas ref={canvas} className="fathom-water" aria-hidden="true"/>
    {bare&&<>
      {shown==='water'&&<div className="fathom-air" data-pointed={pointed?'true':undefined}>
        <p className="fathom-status">{status}</p>
        <p className="fathom-line" data-size={line.length<=70?'l':line.length<=150?'m':'s'}>{line}</p>
        {trace&&<p className="fathom-trace">{trace.label}{trace.target&&<code>{trace.target}</code>}</p>}
        {!pointed&&work.tally&&<p className="fathom-tally">This hour: {work.tally}</p>}
      </div>}
      {shown==='water'&&<div className="fathom-corner fathom-legend">
        <p className="fathom-name">Fathom</p>
        <p className="fathom-key"><i data-tone="chat"/>this chat<i data-tone="rnd"/>R&D<i data-tone="fail"/>failed</p>
      </div>}
      {shown==='water'&&(program||offline)&&<section className="fathom-corner fathom-rnd" aria-label="Background research">
        {offline&&<p className="fathom-kicker">R&D can’t be reached right now.</p>}
        {program&&<>
          <p className="fathom-kicker">{research?'Below, R&D is at work':`R&D is ${program.status}`}</p>
          <h2>{program.task||program.name}</h2>
          {program.reason&&<p className="fathom-reason">{program.reason}</p>}
          <p className="fathom-sum">{state.completed} {state.completed===1?'task':'tasks'} closed, {state.sources} {state.sources===1?'source':'sources'} kept{state.files!==null&&<>, {state.files} {state.files===1?'file':'files'} for you to review</>}.</p>
          {state.usage.map((item,i)=><p className="fathom-sum fathom-allowance" key={i}>{item.label}: {item.remaining}% left. It stops at {item.reserve}%.</p>)}
          <button type="button" onClick={onOpenRnd}>Open R&D <span aria-hidden="true">↗</span></button>
        </>}
      </section>}
      <div className="fathom-corner fathom-controls">
        {privateChat?<span>Temporary chats leave no trace in the water.</span>:needsInput?<span>A question needs your answer first.</span>:null}
        <button type="button" disabled={privateChat||needsInput} onClick={()=>setView(shown==='water'?'conversation':'water')}>{shown==='water'?'Read the conversation':'Back to the water'}</button>
      </div>
      <ol className="sr-only fathom-log" aria-label="The last hour of work, newest first">{lines.map(item=><li key={item.id} data-id={item.id} data-tone={item.tone} data-x={Math.round(item.x)} data-y={Math.round(item.y)}><time dateTime={new Date(item.at).toISOString()}>{helioClock(item.at)}</time> {item.source}: {item.full}</li>)}</ol>
    </>}
  </div>;
}

export default function Fathom(props){
  const [dark,setDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(()=>{const query=window.matchMedia('(prefers-color-scheme: dark)'),update=()=>setDark(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  const theme=resolveTheme(props.appearance,dark);
  return theme.effect==='fathom'?<Column {...props} theme={theme}/>:null;
}
