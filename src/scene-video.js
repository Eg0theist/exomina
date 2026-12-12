// Keep the film's optical centre registered with the Signal's street horizon.
export function sceneVideoFrame(width,height,aspect=16/9,centered=false){
  const narrow=width/height<1.05;
  const x=width*((centered||narrow) ? .5 : .63);
  const y=height*((narrow&&!centered) ? .36 : .5);
  const w=Math.max(x*2,(width-x)*2,y*2*aspect,(height-y)*2*aspect);
  return {width:w,height:w/aspect,left:x-w/2,top:y-w/aspect/2};
}

/** DOM media stays in the host; the theme's worker keeps only its drawing API. */
export function bindSceneVideo(video,{reduced=false,visible=true,onProblem=()=>{}}={}){
  let alive=true;
  video.muted=true;video.loop=true;video.playsInline=true;
  if(reduced||!visible)video.pause();
  else Promise.resolve(video.play()).catch(error=>{if(alive&&error?.name!=='AbortError')onProblem('The background video could not play. Its still image is shown.');});
  return()=>{alive=false;video.pause();};
}

// A window this much wider than the film switches to the theme's wide film when it
// has one. A maximised 16:9 window with a title bar and taskbar stays on the standard film.
export const WIDE_FILM_THRESHOLD=1.12;
export const wantsWideFilm=(W,H,aspect)=>W/H>aspect*WIDE_FILM_THRESHOLD;

// Slide a cropped axis so the span from..from+size (in frame pixels) stays in view.
const keep=(offset,frame,view,from,size)=>{
  if(frame<=view||offset+from>=0&&offset+from+size<=view)return offset;
  return Math.min(0,Math.max(view-frame,view/2-(from+size/2)));
};

/** The film always fills the window edge to edge. `focus` is a rectangle in film
 * fractions (a theme's glass) that the crop keeps in view where it can. */
export function coverFrame({W,H,aspect,ax=.5,ay=.5,focus}){
  const width=Math.max(W,H*aspect),height=width/aspect;
  let left=(W-width)*ax,top=(H-height)*ay;
  if(focus){
    left=keep(left,width,W,focus.x*width,focus.width*width);
    top=keep(top,height,H,focus.y*height,focus.height*height);
  }
  return {left,top,width,height};
}

/** A wide film is the same shot continued to the left and right at the same height.
 * `film` places the wide film; `frame` is where the standard film sits inside it, so
 * everything measured against the standard film keeps its coordinates. */
export function wideFilmFrame({W,H,aspect,wideAspect,ax=.5,ay=.5,focus}){
  const span=aspect/wideAspect;
  const inner=focus&&{x:.5+(focus.x-.5)*span,y:focus.y,width:focus.width*span,height:focus.height};
  const film=coverFrame({W,H,aspect:wideAspect,ax,ay,focus:inner});
  const width=film.height*aspect;
  return {film,frame:{left:film.left+(film.width-width)/2,top:film.top,width,height:film.height}};
}

export function projectRect(frame,rect){
  return {left:frame.left+rect.x*frame.width,top:frame.top+rect.y*frame.height,
    width:frame.width*rect.width,height:frame.height*rect.height};
}

export function mediaFrame(width,height,aspect,centered,position,focus){
  return position
    ? coverFrame({W:width,H:height,aspect,ax:position.x,ay:position.y,focus})
    : sceneVideoFrame(width,height,aspect,centered);
}
