// Signal: the work stream drawn into a scene theme as part of the picture.
// The rings wrap the theme's own form. Each task has a ring; a step is a blip on
// it. "Now" is a fixed hand pointing into the open side of the window, and the
// past rotates away from it, one turn an hour (Heliograph's idea, turned into a
// radar). The current line is written at the tip of the hand; the newest steps
// get callouts that decode out of glyph noise and, as they age, dissolve from
// the tail back into cipher. Pointing at one decrypts it. Everything shown is a
// real work-stream row; the motion is decoration, never invented progress.
// This runs in the app's own renderer, not in a theme package: theme scripts
// never see work text. A theme may ask for the avenue style instead of rings
// (see the Avenue section): same rows, same callouts, drawn down a street.
import {helioLine,helioClock} from './heliograph.js';
import {rowCategory} from './scene-feed.js';

const HOUR=3600000,TAU=Math.PI*2;
export const SIGNAL_MONO='ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace';
const CODES={read:'READ',write:'WRITE',execute:'EXEC',search:'SCAN',web:'NET',browser:'NET',desktop:'HOST',memory:'MEM',image:'IMG',agent:'AGENT',app:'SYS',tool:'CALL',note:'SAY',status:'STAT',plan:'PLAN',thinking:'THINK'};
const VERBS={READ:'reading',WRITE:'writing',EXEC:'executing',SCAN:'scanning',NET:'on the net',HOST:'driving the host',MEM:'recalling',IMG:'imaging',AGENT:'briefing a helper',SYS:'talking to Exomina',CALL:'calling a tool',SAY:'speaking',STAT:'reporting',PLAN:'planning',THINK:'thinking',MSG:'transmitting'};
const GLYPHS='アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン0123456789ABCDEF<>/\\|=+*#%';
export const DECODE_MS=900;

/** A short code for what kind of step a row is. */
export const signalCode=row=>row?.kind==='done'?(row.status==='error'?'LOST':'SEAL'):row?.text?'MSG':CODES[rowCategory(row)]||'CALL';
export const signalVerb=code=>VERBS[code]||'working';
/** One readable line for a row. */
export const signalText=(row,max=140)=>{
  if(!row)return '';
  if(row.kind==='done')return [row.status==='error'?'Signal lost':'Task sealed',row.title||row.source].filter(Boolean).join(' · ');
  return row.text?helioLine(row.text,max):[row.label,row.target].filter(Boolean).join(' ');
};

/** A stable 32-bit hash, so a task's code and a line's cipher never shuffle between frames. */
export function signalHash(value){let h=2166136261;const text=String(value??'');for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
export const taskCode=id=>'0x'+(signalHash(id)&255).toString(16).toUpperCase().padStart(2,'0');
const noiseChar=(seed,i,tick)=>GLYPHS[((signalHash(seed+':'+i)+Math.imul(tick+1,0x9e3779b1)+i*7)>>>0)%GLYPHS.length];

/**
 * A line as the signal shows it after decaying by `amount` (0..1): the start stays
 * readable and the tail dissolves into glyph noise, spaces kept so the line keeps
 * its shape. `tick` re-rolls the noise. Returns the two parts so they can be drawn
 * in different light.
 */
export function cipherTail(text,amount,seed=0,tick=0){
  const chars=[...String(text||'')];
  if(!(amount>0))return {clear:chars.join(''),noise:''};
  const keep=Math.max(0,Math.round(chars.length*(1-Math.min(1,amount))));
  return {clear:chars.slice(0,keep).join(''),noise:chars.slice(keep).map((ch,i)=>ch===' '?' ':noiseChar(seed,keep+i,tick)).join('')};
}
export const cipher=(text,amount,seed=0,tick=0)=>{const part=cipherTail(text,amount,seed,tick);return part.clear+part.noise;};

/** Characters resolve left to right while a line decodes; the rest is noise that changes every frame. */
export function decoding(text,progress,seed=0,tick=0){
  const chars=[...String(text||'')],shown=Math.floor(Math.max(0,Math.min(1,progress))*chars.length);
  return chars.map((ch,i)=>i<shown||ch===' '?ch:noiseChar(seed,i,tick)).join('');
}

/** How far a line has decayed: clear for four minutes, then its tail dissolves over most of the hour. */
export function signalDecay(ageMs){
  if(!(ageMs>240000))return 0;
  return Math.min(.85,Math.pow((ageMs-240000)/(HOUR*.8),.8));
}

/**
 * The composition. Scene themes put their form on the side away from the work feed
 * (Parallax and other feed-left themes at about 70% across, feed-right ones at about
 * a third), so the rings go around that form and the hand points into the open side.
 * Narrow windows stack: rings on top, the line below.
 */
export function signalGeometry(width,height,feed='right'){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const narrow=width/height<1.05,left=feed==='left';
  const cx=narrow?width*.5:width*(left?.7:.335),cy=narrow?height*.3:height*(left?.48:.45);
  const form=narrow?Math.min(height*.14,width*.24):Math.min(height*.205,width*.22),inner=form*1.2,outer=form*1.58;
  const reach=outer+44,edge=width*.05+10;
  const core=narrow?{x:cx,y:cy+outer+38,align:'center',width:Math.min(width*.86,520)}
    :left?{x:cx-reach,y:cy,align:'right',width:Math.max(200,Math.min(460,cx-reach-edge))}
    :{x:cx+reach,y:cy,align:'left',width:Math.max(200,Math.min(460,width-edge-(cx+reach)))};
  return {narrow,wide:!narrow,width,height,cx,cy,inner,outer,gap:(outer-inner)/6,now:narrow?Math.PI/2:left?Math.PI:0,dir:narrow||left?1:-1,core,near:narrow?null:left?'left':'right'};
}
/** Where a moment sits: on the hand when it is now, rotated away by its age, one turn an hour. */
export const signalAngle=(g,at,now)=>g.now+g.dir*Math.max(0,now-at)/HOUR*TAU;
export const ringRadius=(g,index)=>g.inner+g.gap*(Math.max(0,index%6)+.5);

/** Which tasks are in view this hour, the span each was active, and their rows. Shared by every signal style. */
function signalLanes(rows,tasks,lanes,now,focus){
  const from=now-HOUR*.95,running=new Set((tasks||[]).map(task=>task.id));
  const own=new Map();
  for(const row of rows||[]){const at=Date.parse(row?.at);if(!Number.isFinite(at)||at<from||at>now+1000||!row.lane||!lanes?.has(row.lane))continue;if(!own.has(row.lane))own.set(row.lane,[]);own.get(row.lane).push({row,at});}
  for(const task of tasks||[])if(lanes?.has(task.id)&&!own.has(task.id))own.set(task.id,[]);
  const spans=[...own].map(([lane,list])=>{
    const index=lanes.get(lane),task=(tasks||[]).find(item=>item.id===lane),started=Date.parse(task?.startedAt);
    const first=list[0]?.at??now,start=Math.max(from,Number.isFinite(started)?Math.min(started,first):first),end=running.has(lane)?now:(list.at(-1)?.at??start);
    const done=[...list].reverse().find(item=>item.row.kind==='done')?.row||null;
    return {lane,index,start,end,running:running.has(lane),done:!running.has(lane)&&done?{at:Date.parse(done.at),status:done.status==='error'?'error':'done'}:null,title:task?.title||list.at(-1)?.row.title||list.at(-1)?.row.source||'Task',dim:!!focus&&focus!==lane};
  }).sort((a,b)=>a.index-b.index);
  return {own,spans};
}

/**
 * Where everything goes. Rings: one per task in view, with the span it was active
 * this hour. Blips: every row of the last hour on its task's ring. Callouts: the
 * newest rows (only the followed task's, when one is followed) with labels beside
 * the rings, spaced so they never overlap and kept out of the `avoid` boxes.
 */
export function signalLayout(rows,tasks,lanes,now,g,{focus=null,avoid=[],max=12,lineHeight=34}={}){
  const {own,spans}=signalLanes(rows,tasks,lanes,now,focus);
  const rings=spans.map(span=>({...span,r:ringRadius(g,span.index)}));
  const blips=[];
  for(const ring of rings)for(const {row,at} of own.get(ring.lane)){const a=signalAngle(g,at,now);blips.push({id:row.id,lane:ring.lane,at,a,x:g.cx+Math.cos(a)*ring.r,y:g.cy+Math.sin(a)*ring.r,code:signalCode(row),fail:['error','denied'].includes(row.status),live:row.live===true,done:row.kind==='done',dim:ring.dim});}
  const candidates=blips.filter(blip=>!blip.dim).sort((a,b)=>b.at-a.at).slice(0,max*2);
  const top=Math.max(18,g.height*.08),bottom=g.height-18,sides={left:[],right:[]};
  for(const blip of candidates)sides[blip.x>=g.cx?'right':'left'].push(blip);
  const callouts=[];
  for(const side of ['left','right']){
    // The open side lines up with the core; the far side sits just past the bezel.
    const x=g.near===side?g.core.x:side==='right'?g.cx+g.outer+38:g.cx-g.outer-38;
    const width=Math.min(460,side==='right'?g.width-x-24:x-24);
    if(width<170)continue;
    const column={x:side==='right'?x:x-width,w:width};
    const blocked=avoid.filter(box=>box.x<column.x+column.w&&box.x+box.w>column.x);
    const free=y=>!blocked.some(box=>y+lineHeight>box.y&&y<box.y+box.h);
    const list=sides[side].slice(0,max).sort((a,b)=>a.y-b.y);
    let cursor=top;
    for(const blip of list){
      let y=Math.max(cursor,Math.min(bottom-lineHeight,blip.y-lineHeight/2)),guard=0;
      while(!free(y)&&guard++<120)y+=6;
      if(y+lineHeight>bottom||!free(y))continue;
      callouts.push({...blip,side,lx:x,ly:y,maxWidth:width});cursor=y+lineHeight+4;
    }
  }
  return {rings,blips,callouts:callouts.sort((a,b)=>b.at-a.at).slice(0,max)};
}

// ---- Avenue: the same hour of work for a scene that looks down a street. ----
// The past recedes toward the scene's vanishing point. Each task has a lane on the ground; "now" is a line
// near the viewer; a step sits on its lane at the depth of its age, in true perspective for something moving
// away at a steady speed, so the last five minutes take almost half the road and the hour closes at the horizon.
const AVENUE_TAU=360000,AVENUE_SPREAD=1.92,AVENUE_FAR=.07;
/** How far along a lane a moment sits: 1 at now, falling toward 0 at the vanishing point. */
export const avenueDepth=age=>1/(1+Math.max(0,Number(age)||0)/AVENUE_TAU);
export const avenuePoint=(g,offset,s)=>({x:g.vx+offset*AVENUE_SPREAD*g.run*s,y:g.vy+g.run*s});
export const laneOffset=(g,index)=>g.first+g.step*(Math.max(0,index)%6);
export function avenueGeometry(width,height){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const narrow=width/height<1.05,vx=width*(narrow?.5:.63),vy=height*(narrow?.36:.5),nowY=height*(narrow?.585:.93),run=nowY-vy;
  // Wide windows keep the lanes left of the road's centre line, clear of the readout in the lower right corner.
  const first=narrow?-.33:-.5,step=.13,left=first-.1,right=first+step*5+.1,edge=width*.05+10,cx=vx-width*.135;
  const core=narrow?{x:vx,y:nowY+30,align:'center',width:Math.min(width*.86,520)}:{x:cx,y:vy-height*.05,align:'right',width:Math.max(200,Math.min(460,cx-edge))};
  return {style:'avenue',narrow,wide:!narrow,width,height,cx:vx,cy:vy,inner:run*.2,outer:run,gap:0,vx,vy,nowY,run,first,step,left,right,core,near:narrow?null:'left'};
}
/**
 * Lanes, steps and labels for the avenue. Same shape as signalLayout, so pointing and the checks work alike:
 * `rings` holds one lane per task. Labels belong to the newest steps and stack upward from the now line,
 * right-aligned along the slanted left edge of the road and clear of the `avoid` boxes. Narrow windows show none.
 */
export function avenueLayout(rows,tasks,lanes,now,g,{focus=null,avoid=[],max=8,lineHeight=34}={}){
  const {own,spans}=signalLanes(rows,tasks,lanes,now,focus);
  const rings=spans.map(span=>{const offset=laneOffset(g,span.index),head=avenuePoint(g,offset,1);return {...span,r:0,offset,x:head.x,y:head.y};});
  const blips=[];
  for(const ring of rings)for(const {row,at} of own.get(ring.lane)){const s=avenueDepth(now-at),p=avenuePoint(g,ring.offset,s);blips.push({id:row.id,lane:ring.lane,at,s,x:p.x,y:p.y,code:signalCode(row),fail:['error','denied'].includes(row.status),live:row.live===true,done:row.kind==='done',dim:ring.dim});}
  const callouts=[];
  if(g.wide&&max>0){
    const top=g.vy+18;let y=g.nowY-lineHeight+4;
    for(const blip of blips.filter(item=>!item.dim).sort((a,b)=>b.at-a.at).slice(0,max)){
      let placed=null;
      for(;y>=top;y-=6){
        const lx=avenuePoint(g,g.left,Math.max(.1,(y+11-g.vy)/g.run)).x-26,width=Math.min(460,lx-24);
        if(width>=170&&!avoid.some(box=>box.x<lx&&box.x+box.w>lx-width&&y+lineHeight>box.y&&y<box.y+box.h)){placed={lx,ly:y,maxWidth:width};break;}
      }
      if(!placed)break;
      callouts.push({...blip,side:'left',...placed});y=placed.ly-lineHeight-4;
    }
  }
  return {rings,blips,callouts};
}
const stroke=(ctx,a,b)=>{ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();};

// Reflections: the same real work, without the survey grid, scanning line or
// cryptographic text. Glints sit in the wet road; readable captions stay at the
// edge of the picture. Themes keep the avenue's vanishing point convention.
export function reflectionGeometry(width,height){
  const g=avenueGeometry(width,height);
  return {...g,style:'reflections',first:-.24,step:.096,left:-.31,right:.31,
    core:{x:g.width*.05,y:g.height*(g.narrow?.52:.49),align:'left',width:g.width*(g.narrow?.88:.29)}};
}
export function reflectionLayout(rows,tasks,lanes,now,g,{focus=null,avoid=[],max=6,lineHeight=42}={}){
  const layout=avenueLayout(rows,tasks,lanes,now,g,{focus,max:0});
  if(g.narrow)return layout;
  const x=g.width*.77,width=Math.min(380,g.width*.18),bottom=g.height*.82;
  let y=g.height*.20;
  for(const blip of layout.blips.filter(b=>!b.dim).sort((a,b)=>b.at-a.at)){
    if(layout.callouts.length>=max)break;
    for(;y+lineHeight<=bottom;y+=6){
      if(!avoid.some(b=>b.x<x+width&&b.x+b.w>x&&y+lineHeight>b.y&&y<b.y+b.h))break;
    }
    if(y+lineHeight>bottom)break;
    layout.callouts.push({...blip,side:'right',lx:x,ly:y,maxWidth:width});
    y+=lineHeight+6;
  }
  return layout;
}
function drawReflectionBase(ctx,g,layout,now,accent,danger,color){
  for(const blip of layout.blips){
    const col=blip.fail?danger:color(blip.lane),alpha=(blip.dim?.12:.65)*Math.max(.20,1-(now-blip.at)/HOUR),w=2+blip.s*10;
    ctx.fillStyle=rgba(col,alpha);ctx.shadowColor=rgba(col,.5);ctx.shadowBlur=blip.s*8;
    // Broken, horizontal specular streaks read as water rather than lane marks.
    ctx.fillRect(blip.x-w,blip.y,w*2,Math.max(1,blip.s*2));
    ctx.shadowBlur=0;ctx.fillStyle=rgba(col,alpha*.24);
    ctx.fillRect(blip.x-w*.7,blip.y+3+blip.s*3,w*1.4,1);
    if(blip.done){ctx.strokeStyle=rgba(col,alpha);ctx.beginPath();ctx.moveTo(blip.x-3,blip.y-4);ctx.lineTo(blip.x,blip.y-1);ctx.lineTo(blip.x+5,blip.y-7);ctx.stroke();}
  }
}
function drawReflectionLive(ctx,g,layout,now,s,accent,danger,moving){
  let animate=false;
  for(const ring of layout?.rings||[]){
    if(!ring.running)continue;
    const last=layout.blips.filter(b=>b.lane===ring.lane).at(-1),p=last||avenuePoint(g,ring.offset,1);
    const col=s.laneColors?.get(ring.lane)||accent,breath=moving?.7+.3*Math.sin(now/1700+ring.index):.8;
    ctx.fillStyle=rgba(col,(ring.dim?.1:.5)*breath);ctx.fillRect(p.x-8,p.y+6,16,1.5);
    if(moving)animate=true;
  }
  if(s.flash&&moving){
    const t=(now-s.flash.at)/2400;
    if(t>=0&&t<1){const ring=layout?.rings.find(r=>r.lane===s.flash.lane),p=avenuePoint(g,ring?.offset||0,.2+t*.6),col=s.flash.status==='error'?danger:(s.laneColors?.get(s.flash.lane)||accent);
      ctx.fillStyle=rgba(col,(1-t)*.22);ctx.fillRect(p.x-18*t-3,p.y,6+36*t,2);animate=true;}
  }
  return animate;
}
function drawAvenueBase(ctx,g,layout,now,ink,accent,danger,color){
  const at=(offset,s)=>avenuePoint(g,offset,s);
  ctx.lineWidth=1;ctx.strokeStyle=rgba(accent,.2);
  for(const offset of [g.left,g.right])stroke(ctx,at(offset,AVENUE_FAR),at(offset,1));
  // Distance marks across the road: five, fifteen, thirty and forty-five minutes ago.
  ctx.font=`9px ${SIGNAL_MONO}`;ctx.textAlign='left';ctx.textBaseline='middle';
  for(const minutes of [5,15,30,45]){const s=avenueDepth(minutes*60000),b=at(g.right,s);ctx.strokeStyle=rgba(accent,.15);stroke(ctx,at(g.left,s),b);ctx.fillStyle=rgba(ink,.42);ctx.fillText('−'+minutes,b.x+8,b.y);}
  for(const ring of layout.rings){
    const col=color(ring.lane),alpha=ring.dim?.25:1;
    ctx.strokeStyle=rgba(col,.24*alpha);ctx.setLineDash([1,5]);stroke(ctx,at(ring.offset,AVENUE_FAR),at(ring.offset,1));ctx.setLineDash([]);
    const s0=avenueDepth(now-ring.start),s1=Math.max(avenueDepth(now-ring.end),s0+.006);
    ctx.strokeStyle=rgba(col,(ring.running?.85:.5)*alpha);ctx.lineWidth=ring.running?2.2:1.4;stroke(ctx,at(ring.offset,s0),at(ring.offset,s1));ctx.lineWidth=1;
    if(ring.done){const s=avenueDepth(now-ring.done.at),p=at(ring.offset,s),half=14*s+2;ctx.strokeStyle=rgba(ring.done.status==='error'?danger:col,.95*alpha);ctx.lineWidth=1.6;stroke(ctx,{x:p.x-half,y:p.y},{x:p.x+half,y:p.y});ctx.lineWidth=1;}
  }
  // Steps: light bars lying across their lane, smaller with distance; a hollow one is the AI speaking, failures turn danger.
  for(const blip of layout.blips){
    const col=blip.fail?danger:color(blip.lane),alpha=(blip.dim?.22:1)*Math.max(.4,1-(now-blip.at)/HOUR),half=(blip.done?13:blip.code==='MSG'?9:7)*blip.s+1.5,thick=Math.max(1,3*blip.s);
    if(blip.s>.4&&!blip.dim){ctx.shadowColor=rgba(col,.9);ctx.shadowBlur=10*blip.s;}
    if(blip.code==='MSG'){ctx.strokeStyle=rgba(col,alpha);ctx.strokeRect(blip.x-half,blip.y-thick/2-.5,half*2,thick+1);}else{ctx.fillStyle=rgba(col,alpha);ctx.fillRect(blip.x-half,blip.y-thick/2,half*2,thick);}
    ctx.shadowBlur=0;
  }
}
/** The moving parts of the avenue. Returns whether anything is animating. */
function drawAvenueLive(ctx,g,layout,now,s,tone,accent,danger,moving){
  let animate=false;const a=avenuePoint(g,g.left,1),b=avenuePoint(g,g.right,1);
  // The now line, across the road in front of the viewer.
  ctx.lineWidth=1;ctx.strokeStyle=rgba(tone,.6);stroke(ctx,a,b);
  ctx.fillStyle=rgba(tone,.9);ctx.fillRect(a.x-2,a.y-2,4,4);ctx.fillRect(b.x-2,b.y-2,4,4);
  ctx.font=`9px ${SIGNAL_MONO}`;ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillStyle=rgba(tone,.85);ctx.fillText(s.mode==='waiting'?'HOLD':'NOW',b.x+8,b.y);
  // While work runs a line leaves for the horizon every six seconds. Decoration only.
  if(s.mode!=='idle'&&moving){const k=(now/6000)%1,depth=1/(1+k*k*12);ctx.strokeStyle=rgba(tone,.34*(1-k));stroke(ctx,avenuePoint(g,g.left,depth),avenuePoint(g,g.right,depth));animate=true;}
  for(const ring of layout?.rings||[]){
    if(!ring.running)continue;const col=s.laneColors?.get(ring.lane)||accent,p=moving?(now%1600)/1600:0;
    ctx.fillStyle=rgba(col,ring.dim?.3:.95);ctx.fillRect(ring.x-7,ring.y-1.5,14,3);
    if(moving){ctx.strokeStyle=rgba(col,(1-p)*.6*(ring.dim?.3:1));ctx.strokeRect(ring.x-7-p*12,ring.y-1.5-p*5,14+p*24,3+p*10);animate=true;}
  }
  // A fresh completion: one bar runs down its lane to the horizon.
  const flash=s.flash;
  if(flash&&moving){const t=(now-flash.at)/1600;if(t>=0&&t<1){const ring=layout?.rings.find(item=>item.lane===flash.lane),depth=1/(1+t*t*14),p=avenuePoint(g,ring?ring.offset:(g.left+g.right)/2,depth),half=46*depth+3,col=flash.status==='error'?danger:(s.laneColors?.get(flash.lane)||accent);ctx.strokeStyle=rgba(col,(1-t)*.9);ctx.lineWidth=2;stroke(ctx,{x:p.x-half,y:p.y},{x:p.x+half,y:p.y});ctx.lineWidth=1;animate=true;}}
  return animate;
}

// Visor: screen-space time rail opposite the feed.
export function visorGeometry(width,height,feed='right'){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const narrow=width/height<1.05,right=feed==='left',inward=right?-1:1,edge=narrow?28:Math.max(56,width*.045),rail=right?width-edge:edge;
  return {style:'visor',width,height,narrow,wide:!narrow,right,inward,rail,top:height*.19,bottom:height*.70,cx:width*.5,cy:height*.5,inner:0,outer:0,
    core:{x:width*.5,y:height*(narrow?.52:.75),align:'center',width:Math.min(460,width*.72)}};
}
export const visorPoint=(g,index,age)=>({x:g.rail+g.inward*9*(Math.max(0,index)%6),y:g.top+(1-avenueDepth(age))*(g.bottom-g.top)});
export function visorLayout(rows,tasks,lanes,now,g,{focus=null,avoid=[],max=6,lineHeight=42}={}){
  const {own,spans}=signalLanes(rows,tasks,lanes,now,focus);
  const rings=spans.map(span=>({...span,...visorPoint(g,span.index,0),r:0}));
  const blips=[];
  for(const ring of rings)for(const {row,at} of own.get(ring.lane)){
    const p=visorPoint(g,ring.index,now-at);
    blips.push({id:row.id,lane:ring.lane,at,...p,code:signalCode(row),fail:['error','denied'].includes(row.status),live:row.live===true,done:row.kind==='done',dim:ring.dim});
  }
  const callouts=[];
  if(!g.narrow){
    const lx=g.rail+g.inward*(45+28),width=Math.min(380,g.width*.29),side=g.right?'left':'right',x=g.right?lx-width:lx;
    let y=g.top;
    for(const blip of blips.filter(b=>!b.dim).sort((a,b)=>b.at-a.at)){
      if(callouts.length>=max)break;
      for(;y+lineHeight<=g.bottom;y+=6)if(!avoid.some(b=>b.x<x+width&&b.x+b.w>x&&y+lineHeight>b.y&&y<b.y+b.h))break;
      if(y+lineHeight>g.bottom)break;
      callouts.push({...blip,side,lx,ly:y,maxWidth:width});y+=lineHeight+6;
    }
  }
  return {rings,blips,callouts};
}
const visorFade=(g,y)=>Math.max(0,Math.min(1,(g.bottom-y)/((g.bottom-g.top)*.12)));
function drawVisorBase(ctx,g,layout,now,ink,accent,danger,color,ground){
  // A horizontal haze with feathered vertical ends, painted only on the static canvas.
  const edge=g.right?g.width:0,haze=ctx.createLinearGradient(edge,0,edge+g.inward*560,0);
  haze.addColorStop(0,rgba(ground,.62));haze.addColorStop(1,rgba(ground,0));
  ctx.save();ctx.fillStyle=haze;
  for(let y=Math.max(0,Math.floor(g.top-40));y<Math.min(g.height,g.bottom+40);y++){
    const t=Math.max(0,Math.min(1,(y-(g.top-40))/40,(g.bottom+40-y)/40));
    ctx.globalAlpha=t*t*(3-2*t);ctx.fillRect(g.right?Math.max(0,g.width-560):0,y,Math.min(560,g.width),1);
  }
  ctx.restore();
  const crisp=p=>({x:Math.floor(p.x)+.5,y:Math.floor(p.y)+.5});
  ctx.lineWidth=1;ctx.strokeStyle=rgba(ink,.35);
  // Corner brackets are shared with chrome when present; standalone visor draws its own.
  if(typeof document==='undefined'||document.documentElement.dataset.sceneChrome!=='visor'){
    for(const x of [18,g.width-18])for(const y of [18,g.height-18]){
      const dx=x===18?22:-22,dy=y===18?22:-22;ctx.beginPath();ctx.moveTo(x+dx,y);ctx.lineTo(x,y);ctx.lineTo(x,y+dy);ctx.stroke();
    }
  }
  const corner=g.right?g.width-18.5:18.5;ctx.beginPath();ctx.moveTo(corner,40);ctx.lineTo(corner,g.top-22);ctx.lineTo(g.rail,g.top-22);ctx.lineTo(g.rail,g.top);ctx.stroke();
  ctx.font=`9px ${SIGNAL_MONO}`;ctx.textAlign=g.right?'left':'right';ctx.textBaseline='middle';
  for(const m of [0,5,15,30,45]){
    const p=visorPoint(g,0,m*60000);ctx.strokeStyle=rgba(accent,.25);stroke(ctx,{x:g.rail-g.inward*4,y:p.y},{x:g.rail+g.inward*49,y:p.y});
    ctx.fillStyle=rgba(ink,.7);ctx.fillText(m?m+'m':'NOW',g.rail-g.inward*8,p.y);
  }
  for(const ring of layout.rings){
    const col=color(ring.lane),alpha=ring.dim?.2:1;
    const gradient=ctx.createLinearGradient(0,g.top,0,g.bottom);gradient.addColorStop(0,rgba(col,.30*alpha));gradient.addColorStop(.88,rgba(col,.30*alpha));gradient.addColorStop(1,rgba(col,0));
    ctx.strokeStyle=gradient;stroke(ctx,crisp({x:ring.x,y:g.top}),crisp({x:ring.x,y:g.bottom}));
    const start=visorPoint(g,ring.index,now-ring.start),end=visorPoint(g,ring.index,now-ring.end);
    ctx.strokeStyle=rgba(col,.85*alpha*visorFade(g,start.y));stroke(ctx,crisp(start),crisp(end));
  }
  for(const b of layout.blips){
    const col=b.fail?danger:color(b.lane),alpha=(b.dim?.18:.9)*visorFade(g,b.y);
    if(b.code==='MSG'){ctx.strokeStyle=rgba(col,alpha);ctx.beginPath();ctx.arc(Math.floor(b.x)+.5,Math.floor(b.y)+.5,3,0,TAU);ctx.stroke();}
    else{ctx.fillStyle=rgba(col,alpha);ctx.fillRect(Math.round(b.x)-5,Math.round(b.y)-1,10,3);}
  }
}
function drawVisorLive(ctx,g,layout,now,s,accent,danger,moving){
  if(!moving)return false;
  let animate=false;
  for(const ring of layout?.rings||[]){
    if(!ring.running)continue;
    const b=layout.blips.filter(b=>b.lane===ring.lane).sort((a,b)=>b.at-a.at)[0];if(!b)continue;
    const col=b.fail?danger:s.laneColors?.get(ring.lane)||accent;
    ctx.shadowColor=rgba(col,.7);ctx.shadowBlur=8;ctx.fillStyle=rgba(col,(ring.dim?.08:.28)*(.6+.4*Math.sin(now/1700+ring.index))*visorFade(g,b.y));
    ctx.fillRect(b.x-5,b.y-2,10,4);ctx.shadowBlur=0;animate=true;
  }
  return animate;
}

/** A canvas colour from a CSS colour string with an alpha, through a 1x1 canvas (cached). */
const swatch=new Map();
export function rgba(color,alpha){
  const key=color+'|'+alpha;if(swatch.has(key))return swatch.get(key);
  let value=color;
  try{const probe=new OffscreenCanvas(1,1).getContext('2d',{willReadFrequently:true});probe.fillStyle='#000';probe.fillStyle=color;probe.fillRect(0,0,1,1);const [r,g,b]=probe.getImageData(0,0,1,1).data;value=`rgba(${r},${g},${b},${alpha})`;}catch{value=color;}
  if(swatch.size>400)swatch.clear();swatch.set(key,value);return value;
}

/** Cut a line to a width, measured, with an ellipsis. */
function fit(ctx,text,width){
  if(ctx.measureText(text).width<=width)return text;
  let lo=0,hi=text.length;while(lo<hi){const mid=(lo+hi+1)>>1;if(ctx.measureText(text.slice(0,mid)+'…').width<=width)lo=mid;else hi=mid-1;}
  return text.slice(0,lo)+'…';
}

/**
 * The drawing. Two canvases: `base` holds rings, blips and callouts and is redrawn
 * only when something changes (new rows, hover, decoding, the once-a-second noise
 * shimmer); `live` holds the scanner, the live pulses and completion flashes, and
 * runs at ~30 fps only while something is moving.
 */
export function startSignal(base,live,{scene,reduced:isReduced,onLayout,clock=()=>Date.now()}){
  const bctx=base.getContext('2d'),lctx=live.getContext('2d');
  let width=1,height=1,ratio=1,stopped=false,baseTimer=0,liveFrame=0,tick=0,layout=null,visible=true;
  const firstSeen=new Map();
  const reduced=()=>isReduced?.()===true;
  const geometry=()=>scene().style==='visor'?visorGeometry(width,height,scene().feed):scene().style==='reflections'?reflectionGeometry(width,height):scene().style==='avenue'?avenueGeometry(width,height):signalGeometry(width,height,scene().feed);
  function size(w,h,r){width=Math.max(1,w);height=Math.max(1,h);ratio=r;for(const c of [base,live]){const W=Math.round(width*ratio),H=Math.round(height*ratio);if(c.width!==W||c.height!==H){c.width=W;c.height=H;}}drawBase();drawLive();}
  // Rows already there when the view opens appear at once; only new ones decode.
  function seen(id,now){if(!firstSeen.has(id)){firstSeen.set(id,firstSeen.size?now:now-DECODE_MS);if(firstSeen.size>3000)firstSeen.delete(firstSeen.keys().next().value);}return firstSeen.get(id);}
  function drawBase(){
    if(stopped)return;const s=scene(),now=clock(),g=geometry(),ctx=bctx,c=s.colors||{};
    ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);
    layout=g.style==='visor'?visorLayout(s.rows,s.tasks,s.lanes,now,g,{focus:s.focus,avoid:s.avoid||[]}):g.style==='reflections'?reflectionLayout(s.rows,s.tasks,s.lanes,now,g,{focus:s.focus,avoid:s.avoid||[]}):g.style==='avenue'?avenueLayout(s.rows,s.tasks,s.lanes,now,g,{focus:s.focus,avoid:s.avoid||[],max:8}):signalLayout(s.rows,s.tasks,s.lanes,now,g,{focus:s.focus,avoid:s.avoid||[],max:g.wide?10:7});
    onLayout?.(layout,g);
    if(!s.rowsById)return;
    const ink=c.ink||'#e9eef7',accent=c.accent||'#9fc3ff',danger=c.danger||'#ff9d9d',color=lane=>s.laneColors?.get(lane)||accent;
    const at=k=>g.now+g.dir*k*TAU,point=(a,r)=>[g.cx+Math.cos(a)*r,g.cy+Math.sin(a)*r];
    if(g.style==='visor')drawVisorBase(ctx,g,layout,now,ink,accent,danger,color,c.ground||'#070a12');
    else if(g.style==='reflections')drawReflectionBase(ctx,g,layout,now,accent,danger,color);
    else if(g.style==='avenue')drawAvenueBase(ctx,g,layout,now,ink,accent,danger,color);else{
    // The bezel: a minute mark every minute of the last hour, every fifth longer, quarters labelled by age.
    ctx.lineWidth=1;
    for(let m=0;m<60;m++){const a=at(m/60),long=m%5===0,[x1,y1]=point(a,g.outer+7),[x2,y2]=point(a,g.outer+7+(long?10:4));ctx.strokeStyle=rgba(accent,long?.5:.22);ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();}
    ctx.font=`9px ${SIGNAL_MONO}`;ctx.textAlign='center';ctx.textBaseline='middle';
    for(const [k,label] of [[.25,'−15'],[.5,'−30'],[.75,'−45']]){const [x,y]=point(at(k),g.outer+30);ctx.fillStyle=rgba(ink,.42);ctx.fillText(label,x,y);}
    // The inner boundary: a broken circle with four brackets.
    ctx.strokeStyle=rgba(accent,.26);ctx.setLineDash([2,6]);ctx.beginPath();ctx.arc(g.cx,g.cy,g.inner-8,0,TAU);ctx.stroke();ctx.setLineDash([]);
    for(let q=0;q<4;q++){const a=g.now+q*Math.PI/2+Math.PI/4;ctx.strokeStyle=rgba(accent,.55);ctx.beginPath();ctx.arc(g.cx,g.cy,g.outer+2,a-.07,a+.07);ctx.stroke();}
    // Rings: a dotted track, the span the task was active bright in its colour.
    for(const ring of layout.rings){
      const col=color(ring.lane),alpha=ring.dim?.25:1;
      ctx.strokeStyle=rgba(col,.24*alpha);ctx.setLineDash([1,4]);ctx.beginPath();ctx.arc(g.cx,g.cy,ring.r,0,TAU);ctx.stroke();ctx.setLineDash([]);
      const a=signalAngle(g,ring.start,now),b=signalAngle(g,ring.end,now),a0=Math.min(a,b),a1=Math.max(a,b,a0+.015);
      ctx.strokeStyle=rgba(col,(ring.running?.85:.5)*alpha);ctx.lineWidth=ring.running?2.2:1.4;ctx.beginPath();ctx.arc(g.cx,g.cy,ring.r,a0,a1);ctx.stroke();ctx.lineWidth=1;
      if(ring.done){const a=signalAngle(g,ring.done.at,now),[x,y]=point(a,ring.r);ctx.strokeStyle=rgba(ring.done.status==='error'?danger:col,.95*alpha);ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(x-Math.cos(a)*7,y-Math.sin(a)*7);ctx.lineTo(x+Math.cos(a)*7,y+Math.sin(a)*7);ctx.stroke();ctx.lineWidth=1;}
    }
    // Blips: small diamonds; a hollow one is the AI speaking, failures turn danger.
    for(const blip of layout.blips){
      const col=blip.fail?danger:color(blip.lane),alpha=(blip.dim?.22:1)*Math.max(.35,1-(now-blip.at)/HOUR),d=blip.done?5:blip.code==='MSG'?3.6:2.8;
      ctx.save();ctx.translate(blip.x,blip.y);ctx.rotate(Math.PI/4);
      if(blip.code==='MSG'){ctx.strokeStyle=rgba(col,alpha);ctx.strokeRect(-d/2,-d/2,d,d);}else{ctx.fillStyle=rgba(col,alpha);ctx.fillRect(-d/2,-d/2,d,d);}
      ctx.restore();
    }
    }
    // Callouts: a leader from the blip with one elbow, then a code line and the text.
    let decodingNow=false;
    for(const call of layout.callouts){
      const row=s.rowsById.get(call.id);if(!row)continue;
      const plain=g.style==='reflections'||g.style==='visor';
      const col=call.fail?danger:color(call.lane),hovered=s.hovered===call.id,first=seen(call.id,now),progress=reduced()||plain?1:(now-first)/DECODE_MS;
      if(progress<1)decodingNow=true;
      const dir=call.side==='right'?1:-1,ey=call.ly+11,ex=call.lx-dir*16;
      if(g.style==='visor'){ctx.strokeStyle=rgba(col,.35);ctx.beginPath();ctx.moveTo(call.x,call.y);const bend=ex-dir*Math.abs(ey-call.y);ctx.lineTo(bend,call.y);ctx.lineTo(ex,ey);ctx.lineTo(call.lx-dir*4,ey);ctx.stroke();}
      if(!plain||hovered){ctx.strokeStyle=rgba(col,plain?.24:hovered?.9:g.style==='avenue'?.2:.36);ctx.beginPath();ctx.moveTo(call.x,call.y);ctx.lineTo(ex,ey);ctx.lineTo(call.lx-dir*4,ey);ctx.stroke();}
      if(g.style==='visor'){ctx.fillStyle=rgba(c.ground||'#070a12',.72);ctx.fillRect(dir>0?call.lx:call.lx-call.maxWidth,call.ly-3,call.maxWidth,34);ctx.shadowColor=c.ground||'#070a12';ctx.shadowBlur=5;}
      ctx.fillStyle=rgba(g.style==='visor'?color(call.lane):col,.95);
      if(g.style==='visor')ctx.fillRect(Math.round(call.lx-dir*5)-1,call.ly,2,12);
      else ctx.fillRect(call.lx-dir*4-1.5,ey-1.5,3,3);
      const meta=plain?`${helioClock(call.at)} · ${call.code}${row.live?' · now':''}`:`${helioClock(call.at)}  ${taskCode(call.lane)}  ${call.code}${row.live?'  ▮':''}`,full=signalText(row,200);
      const decay=plain||hovered||row.live?0:signalDecay(now-call.at),seed=signalHash(call.id);
      ctx.textAlign='left';ctx.textBaseline='alphabetic';
      ctx.font=`9px ${SIGNAL_MONO}`;const mw=ctx.measureText(meta).width;ctx.fillStyle=rgba(g.style==='visor'?color(call.lane):col,hovered?1:.8);ctx.fillText(meta,dir>0?call.lx:call.lx-mw,call.ly+8);
      ctx.font=`${hovered?12:11}px ${SIGNAL_MONO}`;
      if(progress<1){const text=fit(ctx,decoding(full,progress,seed,tick),call.maxWidth),w=ctx.measureText(text).width;ctx.fillStyle=rgba(ink,.9);ctx.fillText(text,dir>0?call.lx:call.lx-w,call.ly+24);}
      else{
        const part=cipherTail(fit(ctx,full,call.maxWidth),decay,seed,Math.floor(tick/2)),cw=ctx.measureText(part.clear).width,nw=ctx.measureText(part.noise).width,x0=dir>0?call.lx:call.lx-cw-nw;
        ctx.fillStyle=rgba(ink,hovered?1:.9-decay*.3);ctx.fillText(part.clear,x0,call.ly+24);
        if(part.noise){ctx.fillStyle=rgba(col,.5);ctx.fillText(part.noise,x0+cw,call.ly+24);}
      }
      ctx.shadowBlur=0;call.box={x:dir>0?call.lx:call.lx-call.maxWidth,y:call.ly,w:call.maxWidth,h:30};
    }
    clearTimeout(baseTimer);baseTimer=0;
    // Decoding runs at ~30 fps; otherwise the noise shimmers once a second.
    if(visible&&!reduced())baseTimer=setTimeout(()=>{tick++;drawBase();},decodingNow?33:1000);
  }
  function drawLive(){
    if (stopped) {
      return;
    }
    // Resize and show paint immediately, replacing the pending live frame.
    clearTimeout(liveFrame);
    liveFrame = 0;
    const s = scene(), now = clock(), g = geometry(), ctx = lctx, c = s.colors || {};
    const accent = c.accent || '#9fc3ff', warn = c.warn || '#f2c98f';
    const tone = s.mode === 'waiting' ? warn : accent;
    ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);
    const moving=!reduced()&&visible;let animate=false;
    if(g.style==='visor')animate=drawVisorLive(ctx,g,layout,now,s,accent,c.danger||'#ff9d9d',moving);
    else if(g.style==='reflections')animate=drawReflectionLive(ctx,g,layout,now,s,accent,c.danger||'#ff9d9d',moving);
    else if(g.style==='avenue')animate=drawAvenueLive(ctx,g,layout,now,s,tone,accent,c.danger||'#ff9d9d',moving);else{
    // The hand: now, pointing at the line it is writing.
    const h=g.now,hx=Math.cos(h),hy=Math.sin(h);
    ctx.strokeStyle=rgba(tone,.7);ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(g.cx+hx*(g.inner-14),g.cy+hy*(g.inner-14));ctx.lineTo(g.cx+hx*(g.outer+30),g.cy+hy*(g.outer+30));ctx.stroke();
    ctx.fillStyle=rgba(tone,.9);ctx.fillRect(g.cx+hx*(g.outer+30)-2,g.cy+hy*(g.outer+30)-2,4,4);
    // While work runs a scanner sweeps back through the hour, one turn every six seconds. Decoration only.
    if(s.mode!=='idle'&&moving){
      const a=g.now+g.dir*((now/6000)%1)*TAU,span=.6,steps=14;
      for(let i=0;i<steps;i++){const a0=a-g.dir*span*i/steps,a1=a-g.dir*span*(i+1)/steps,lo=Math.min(a0,a1),hi=Math.max(a0,a1);ctx.fillStyle=rgba(tone,.08*(1-i/steps));ctx.beginPath();ctx.arc(g.cx,g.cy,g.outer,lo,hi);ctx.arc(g.cx,g.cy,g.inner,hi,lo,true);ctx.closePath();ctx.fill();}
      ctx.strokeStyle=rgba(tone,.4);ctx.beginPath();ctx.moveTo(g.cx+Math.cos(a)*g.inner,g.cy+Math.sin(a)*g.inner);ctx.lineTo(g.cx+Math.cos(a)*g.outer,g.cy+Math.sin(a)*g.outer);ctx.stroke();
      animate=true;
    }
    // Running tasks: a pulsing head where their ring meets the hand.
    for(const ring of layout?.rings||[]){
      if(!ring.running)continue;const col=s.laneColors?.get(ring.lane)||accent,x=g.cx+hx*ring.r,y=g.cy+hy*ring.r,p=moving?(now%1600)/1600:0;
      ctx.fillStyle=rgba(col,ring.dim?.3:.95);ctx.beginPath();ctx.arc(x,y,2.8,0,TAU);ctx.fill();
      if(moving){ctx.strokeStyle=rgba(col,(1-p)*.6*(ring.dim?.3:1));ctx.beginPath();ctx.arc(x,y,3+p*11,0,TAU);ctx.stroke();animate=true;}
    }
    // A fresh completion: its ring flashes outward once.
    const flash=s.flash;
    if(flash&&moving){const t=(now-flash.at)/1600;if(t>=0&&t<1){const ring=layout?.rings.find(item=>item.lane===flash.lane),r=(ring?.r||g.inner)+t*g.outer*.6,col=flash.status==='error'?(c.danger||'#ff9d9d'):(s.laneColors?.get(flash.lane)||accent);ctx.strokeStyle=rgba(col,(1-t)*.8);ctx.lineWidth=2-t*1.4;ctx.beginPath();ctx.arc(g.cx,g.cy,r,0,TAU);ctx.stroke();ctx.lineWidth=1;animate=true;}}
    }
    if(animate)liveFrame=setTimeout(drawLive,g.style==='reflections'?66:33);
  }
  return {
    size,
    refresh(){drawBase();if(!liveFrame)drawLive();},
    visibility(value){visible=value;if(visible){drawBase();drawLive();}else{clearTimeout(baseTimer);clearTimeout(liveFrame);baseTimer=liveFrame=0;}},
    layout:()=>layout,
    stop(){stopped=true;clearTimeout(baseTimer);clearTimeout(liveFrame);},
  };
}

/** Which callout or blip is under a point, by id. */
export function signalHit(layout,x,y){
  if(!layout)return null;
  for(const call of layout.callouts)if(call.box&&x>=call.box.x-6&&x<=call.box.x+call.box.w+6&&y>=call.box.y-4&&y<=call.box.y+call.box.h+4)return call.id;
  let best=null,dist=10;
  for(const blip of layout.blips){const d=Math.hypot(blip.x-x,blip.y-y);if(d<dist&&!blip.dim){dist=d;best=blip.id;}}
  return best;
}
