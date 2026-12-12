import React,{useEffect,useRef,useState} from 'react';
import {api} from './transport.js';
import {bindSceneVideo,mediaFrame,wantsWideFilm,wideFilmFrame} from './scene-video.js';
import './scene-video.css';

export default function SceneVideo({media,reduced,onProblem,centered=false,onGeometry,hud,focus}){
  const box=useRef(null),film=useRef(null),clock=useRef({src:'',time:0});
  const [ready,setReady]=useState(false),[size,setSize]=useState(null),[ratios,setRatios]=useState({}),[systemReduced,setSystemReduced]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [visible,setVisible]=useState(!document.hidden);
  const still=reduced||systemReduced;
  const measured=(url,width,height)=>{if(width&&height)setRatios(known=>known[url]===width/height?known:{...known,[url]:width/height});};
  // An aligned theme may carry a wide film: the same shot continued sideways for
  // windows much wider than the standard film. The window is always filled.
  const baseAspect=ratios[media.poster]||ratios[media.src]||null;
  const wide=Boolean(media.position&&media.wide&&size&&wantsWideFilm(size.width,size.height,baseAspect||16/9));
  const active=wide?media.wide:media;
  const activeAspect=(!still&&ratios[active.src])||ratios[active.poster]||null;
  const aspect=activeAspect||(wide?32/9:16/9);
  const known=Boolean(activeAspect&&(!wide||baseAspect));
  const filmDimensions=event=>measured(active.src,event.currentTarget.videoWidth,event.currentTarget.videoHeight);
  let filmStyle={},frame=null;
  if(size){
    if(wide)({film:filmStyle,frame}=wideFilmFrame({W:size.width,H:size.height,aspect:baseAspect||16/9,wideAspect:aspect,ax:media.position.x,ay:media.position.y,focus}));
    else filmStyle=frame=mediaFrame(size.width,size.height,aspect,centered,media.position,focus);
  }
  useEffect(()=>{setReady(false);},[active.src]);
  useEffect(()=>{
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)'),change=()=>setSystemReduced(motion.matches);
    motion.addEventListener('change',change);
    let shown=true;const unsub=api.onEvent?.(event=>{if(event.type==='companion.visibility'){shown=event.visible===true;setVisible(shown&&!document.hidden);}});
    const visibility=()=>setVisible(shown&&!document.hidden);document.addEventListener('visibilitychange',visibility);
    return()=>{motion.removeEventListener('change',change);document.removeEventListener('visibilitychange',visibility);unsub?.();};
  },[]);
  useEffect(()=>{
    const el=box.current;if(!el)return;
    const resize=()=>{
      const r=el.getBoundingClientRect(),next={width:r.width||1,height:r.height||1,left:r.left,top:r.top,right:r.right,bottom:r.bottom,measured:Boolean(r.width&&r.height)};
      setSize(previous=>previous&&Object.keys(next).every(key=>previous[key]===next[key])?previous:next);
    };
    const observer=new ResizeObserver(resize);observer.observe(el);
    window.addEventListener('resize',resize);
    // Re-measure when dragging across monitors with different DPI scaling factors.
    let dprQuery=null;
    const onDprChange=()=>{bindDpr();resize();};
    const bindDpr=()=>{
      dprQuery?.removeEventListener('change',onDprChange);
      dprQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener('change',onDprChange);
    };
    bindDpr();
    resize();
    return()=>{observer.disconnect();window.removeEventListener('resize',resize);dprQuery?.removeEventListener('change',onDprChange);};
  },[hud]);
  const geometryKey=known&&frame&&size?.measured?[frame.left,frame.top,frame.width,frame.height,size.left,size.top,size.right,size.bottom].join(','):'';
  useEffect(()=>{
    if(!onGeometry)return;
    onGeometry(geometryKey?{frame:{...frame,left:size.left+frame.left,top:size.top+frame.top},viewport:{left:size.left,top:size.top,right:size.right,bottom:size.bottom}}:null);
  },[geometryKey,onGeometry]);
  useEffect(()=>{const el=film.current;if(!el||still)return;return bindSceneVideo(el,{visible,onProblem});},[active.src,visible,still,onProblem]);
  // Both films are the same loop, so a change of film continues from the same moment.
  const loaded=event=>{
    const el=event.currentTarget,last=clock.current;
    if(last.src&&last.src!==active.src&&last.time>0&&Number.isFinite(el.duration)&&el.duration>0)el.currentTime=last.time%el.duration;
    clock.current={src:active.src,time:el.currentTime};
  };
  return <div className="scene-video" ref={box} data-aligned={!!media.position||undefined} data-wide={wide||undefined} aria-hidden="true" data-playing={ready&&!still&&visible||undefined} data-still={still||undefined}>
    <div className="scene-video-frame" style={filmStyle}>
      <img src={active.poster} alt="" onLoad={event=>measured(active.poster,event.currentTarget.naturalWidth,event.currentTarget.naturalHeight)}/>
      {!still&&<video ref={film} src={active.src} muted loop playsInline preload="auto" onLoadedMetadata={event=>{filmDimensions(event);loaded(event);}} onResize={filmDimensions} onTimeUpdate={event=>{if(clock.current.src===active.src)clock.current.time=event.currentTarget.currentTime;}} onLoadedData={event=>{filmDimensions(event);setReady(true);}} onError={()=>{setReady(false);onProblem('The background video could not load. Its still image is shown.');}}/>}
    </div>
    {wide&&!baseAspect&&<img hidden src={media.poster} alt="" onLoad={event=>measured(media.poster,event.currentTarget.naturalWidth,event.currentTarget.naturalHeight)}/>}
  </div>;
}
