// Fathom: an abyss where depth is time. Each piece of work is a light that
// enters under the surface and sinks for an hour, dimming as it goes. Reports
// are medusae, steps are sparks, failures flicker in coral. The water keeps its
// words to itself: they show for the newest reports, where a sounding touches
// them, and wherever the pointer's lamp falls. While work is running something
// large crosses the deep, carrying the last five minutes of steps as lights
// along its flank. The bed is today, hour by hour. Every light is a real
// work-stream row; the drifting snow is the only thing here that means nothing.
import {helioClock,helioLine} from './heliograph.js';

const HOUR=3600000,TAU=Math.PI*2,PROSE=96,TOOL=46,MOST=360,PING=60000,SWEEP=8000,LAMP=190;
const MONO='ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace';

/** One composition for every window size: light above, an hour of water, today's bed, then rock. */
export function fathomGeometry(width,height){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const wide=width>=1100,top=Math.round(height*(wide?.3:.34)),floor=Math.round(wide?height-Math.max(104,height*.14):height*.72);
  const bed=Math.max(14,Math.min(90,height*.065)),left=wide?Math.round(width*.06):38,right=width-left;
  const font=Math.max(9,Math.min(15,height/98,width/70)),lead=20;
  const H=Math.max(font*6,floor-bed-top-lead-font*1.5);
  return {wide,width,height,top,floor,bed,left,right,font,lead,H,char:font*.6};
}

const rank=row=>['error','denied'].includes(row.status)?4:row.text?3:row.kind==='plan'?2:row.kind==='tool'?1:0;
const clip=(text,max)=>text.length>max?text.slice(0,Math.max(1,max-1))+'…':text;
const frac=value=>value-Math.floor(value);
// A well-mixed number in [0,1) from an id, so neighbouring ids land far apart.
const seed=id=>{let h=2166136261;for(const c of String(id)){h^=c.codePointAt(0);h=Math.imul(h,16777619);}h^=h>>>16;h=Math.imul(h,0x85ebca6b);h^=h>>>13;h=Math.imul(h,0xc2b2ae35);h^=h>>>16;return (h>>>0)/4294967296;};

/** Rows of the last hour as lights, newest first. Depth is age; where a light
 * hangs across the water is fixed by its id, so it never jumps. When an hour
 * holds more than the water can carry, the most telling lights stay. */
export function fathomLights(rows,now,g){
  const out=[],pad=g.wide?28:12;
  for(const row of rows||[]){
    const at=Date.parse(row?.at);if(!Number.isFinite(at)||at>now+1000)continue;
    const age=Math.max(0,(now-at)/HOUR);if(age>=.97)continue;
    const prose=!!row.text,full=prose?helioLine(row.text,240):[row.label,row.target].filter(Boolean).join('  ');if(!full)continue;
    const level=rank(row),s=seed(row.id??full+at);
    out.push({id:row.id,at,age,full,text:clip(prose?helioLine(row.text,PROSE):full,prose?PROSE:TOOL),rank:level,tone:level===4?'fail':row.source==='R&D'?'rnd':'chat',prose,plan:row.kind==='plan',live:row.live===true,source:row.source||'',seed:s,
      x:g.left+pad+s*(g.right-g.left-pad*2),y:g.top+g.lead+age*g.H,r:prose?6+Math.min(9,full.length/20):level===4?4.5:2.4});
  }
  const kept=out.length>MOST?[...out].sort((a,b)=>b.rank-a.rank||b.at-a.at).slice(0,MOST):out;
  return kept.sort((a,b)=>b.at-a.at);
}

/** How far a light has drifted sideways at a moment; deeper lights wander further. */
export const fathomSway=(light,t)=>t?Math.sin(t*.00021+light.seed*40)*(4+7*light.age):0;

/** The light nearest a point of the canvas, or null over open water. */
export function fathomAt(x,y,lights,t=0){
  let best=null,near=Infinity;
  for(const light of lights||[]){const d=Math.hypot(x-light.x-fathomSway(light,t),y-light.y);if(d<=light.r+20&&d<near){near=d;best=light;}}
  return best;
}

const tint=(hex,alpha)=>{const m=/^#([0-9a-f]{6})$/i.exec(hex||'');if(!m)return `rgba(255,255,255,${alpha})`;const n=parseInt(m[1],16);return `rgba(${n>>16},${n>>8&255},${n&255},${alpha})`;};

export function startFathom(canvas,{motion='system',colors={},scene=()=>({}),subscribeVisibility,onGeometry,clock=()=>Date.now()}={}){
  const ctx=canvas.getContext('2d',{alpha:true});if(!ctx)return {stop(){},refresh(){}};
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  const ink=colors.ink||'#e9f1f7',water=colors.accent||'#7db9ff',other=colors.leaf||'#8fe3d6',fail=colors.danger||'#ff8f8a',warn=colors.warn||'#ffc27a';
  let width=1,height=1,g=fathomGeometry(1,1),raf=0,timer=0,last=0,visible=true,dead=false,presence=0,drawn=0;const born=new Map(),sprites=new Map();
  const toneOf=light=>light.tone==='fail'?fail:light.tone==='rnd'?other:ink;
  // One soft disc per colour, drawn once and stamped for every glow.
  const sprite=color=>{
    if(sprites.has(color))return sprites.get(color);let made=null;
    try{const c=globalThis.document?.createElement?.('canvas');if(c){c.width=c.height=64;const p=c.getContext('2d'),soft=p.createRadialGradient(32,32,0,32,32,32);soft.addColorStop(0,tint(color,1));soft.addColorStop(.22,tint(color,.42));soft.addColorStop(.55,tint(color,.1));soft.addColorStop(1,tint(color,0));p.fillStyle=soft;p.fillRect(0,0,64,64);made=c;}}catch{made=null;}
    sprites.set(color,made);return made;
  };
  const glow=(x,y,r,color,alpha)=>{
    if(!(alpha>.004)||!(r>0))return;const stamp=sprite(color);ctx.globalAlpha=Math.min(1,alpha);
    if(stamp)ctx.drawImage(stamp,x-r,y-r,r*2,r*2);
    else{const soft=ctx.createRadialGradient(x,y,0,x,y,r);soft.addColorStop(0,tint(color,1));soft.addColorStop(1,tint(color,0));ctx.fillStyle=soft;ctx.fillRect(x-r,y-r,r*2,r*2);}
  };
  // A report: a small bell that beats, trailing four threads.
  function medusa(x,y,r,color,alpha,phase,s){
    const beat=phase?.5+.5*Math.sin(phase*.003+s*20):.5,bw=r*(1-.14*beat),bh=r*(.74+.16*beat);
    glow(x,y-bh*.3,r*4,color,.6*alpha);
    ctx.globalAlpha=Math.min(1,alpha);ctx.strokeStyle=color;ctx.lineWidth=1;ctx.fillStyle=tint(color,.14);
    ctx.beginPath();ctx.moveTo(x-bw,y);ctx.bezierCurveTo(x-bw,y-bh*1.5,x+bw,y-bh*1.5,x+bw,y);ctx.quadraticCurveTo(x,y+bh*.3,x-bw,y);ctx.fill();ctx.stroke();
    ctx.globalAlpha=Math.min(1,alpha)*.45;
    for(let k=0;k<4;k++){const tx=x+(k-1.5)*bw*.5,a=phase?Math.sin(phase*.002+k+s*9):.3,b=phase?Math.sin(phase*.0016+k*2+s*5):-.3;ctx.beginPath();ctx.moveTo(tx,y+1);ctx.quadraticCurveTo(tx+a*r*.6,y+r*1.2,tx+b*r*.9,y+r*(2.1+.35*(k%2)));ctx.stroke();}
  }
  // A step: a point of light. A plan is a small diamond, a failure a jagged star, a running step wears a ring.
  function spark(x,y,light,color,alpha,phase){
    glow(x,y,light.tone==='fail'?15:7+9*frac(light.seed*7.13),color,.8*alpha);ctx.globalAlpha=Math.min(1,alpha+.15);ctx.fillStyle=color;ctx.beginPath();
    if(light.tone==='fail'){for(let k=0;k<8;k++){const a=k*TAU/8,d=k%2?1.6:light.r;ctx[k?'lineTo':'moveTo'](x+Math.cos(a)*d,y+Math.sin(a)*d);}ctx.closePath();}
    else if(light.plan){ctx.moveTo(x,y-3.4);ctx.lineTo(x+3.4,y);ctx.lineTo(x,y+3.4);ctx.lineTo(x-3.4,y);ctx.closePath();}
    else ctx.arc(x,y,1.4,0,TAU);
    ctx.fill();
    if(light.live){const open=phase?.5+.5*Math.sin(phase*.005):.5;ctx.strokeStyle=color;ctx.lineWidth=1;ctx.globalAlpha=.3+.5*open;ctx.beginPath();ctx.arc(x,y,5+3*open,0,TAU);ctx.stroke();}
  }
  // Something large: seen mostly as the water it blocks, a lit rim and the lights it carries.
  function beast(t,phase,p,lights,depth){
    const L=Math.min(width*.82,1800),lap=230000,dir=Math.floor(t/lap)%2?-1:1,u=(t%lap)/lap,travel=width*.8+L*.2,N=30,pts=[];
    const head=dir>0?width*.25+u*travel:width*.75-u*travel,cy=g.top+depth*(.56+.1*Math.sin(t*.00005));
    const half=s=>L*.042*(s<.07?Math.sqrt(s/.07):s<.28?1:Math.pow(1-(s-.28)/.72,1.35));
    for(let i=0;i<=N;i++){const s=i/N;pts.push([head-dir*s*L,cy+Math.sin(phase*.0009-s*5.4)*L*.028*s]);}
    const upper=()=>{ctx.beginPath();pts.forEach(([x,y],i)=>ctx[i?'lineTo':'moveTo'](x,y-half(i/N)));};
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;upper();for(let i=N;i>=0;i--)ctx.lineTo(pts[i][0],pts[i][1]+half(i/N)*.8);
    ctx.closePath();const hide=ctx.createLinearGradient(0,cy-L*.06,0,cy+L*.06);hide.addColorStop(0,`rgba(1,4,10,${.86*p})`);hide.addColorStop(.55,`rgba(1,4,10,${.6*p})`);hide.addColorStop(1,`rgba(1,4,10,${.08*p})`);ctx.fillStyle=hide;ctx.fill();
    upper();ctx.strokeStyle=water;ctx.globalAlpha=.34*p;ctx.lineWidth=1;ctx.stroke();
    ctx.globalCompositeOperation='lighter';
    const recent=lights.filter(light=>light.age<5/60).slice(0,18),n=Math.max(3,recent.length);
    for(let j=0;j<n;j++){
      const s=.1+.6*j/Math.max(1,n-1),[x,y]=pts[Math.round(s*N)],light=recent[j],twinkle=phase?.55+.45*Math.sin(phase*.002+j*1.9):.8;
      glow(x,y+half(s)*.2,light?11:6,light?toneOf(light):water,(light?.95:.45)*p*twinkle);
    }
    glow(pts[1][0],pts[1][1]-half(1/N)*.25,7,ink,.9*p);
  }
  function draw(moving){
    const t=clock(),phase=moving?t:0,{mode='idle',rows=[],day=null,quiet=false,focus=null,lamp=null,deep=false}=scene()||{},waiting=mode==='waiting',working=mode==='working';
    const lights=fathomLights(rows,t,g),depth=g.floor-g.bed-g.top,sky=waiting?warn:water;
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.clearRect(0,0,width,height);
    // The water: a blue haze under the surface that gives out long before the bottom.
    const body=ctx.createLinearGradient(0,0,0,g.floor);body.addColorStop(0,tint(water,working?.3:.2));body.addColorStop(.4,tint(water,.07));body.addColorStop(1,tint(water,0));
    ctx.fillStyle=body;ctx.fillRect(0,0,width,g.floor);
    const pit=ctx.createLinearGradient(0,g.top,0,g.floor);pit.addColorStop(0,'rgba(0,1,4,0)');pit.addColorStop(1,'rgba(0,1,4,.62)');ctx.fillStyle=pit;ctx.fillRect(0,g.top,width,g.floor-g.top);
    ctx.globalCompositeOperation='lighter';
    // Light from far above: more of it while work is happening, amber when the owner is awaited.
    glow(width/2,-height*.12,Math.max(width*.5,height*.72),sky,working?.3:waiting?.24:.16);
    const shafts=quiet?2:working?6:3,reach=depth*(working?.95:.6);
    for(let i=0;i<shafts;i++){
      const x=width*(.12+.76*i/Math.max(1,shafts-1))+Math.sin(phase*.00023+i*2.1)*width*.02,w=width*(.03+.014*(i%3)),lean=reach*.2,breathe=.6+.4*Math.sin(phase*.0004+i*1.7);
      const beam=ctx.createLinearGradient(0,0,0,g.top*.4+reach);beam.addColorStop(0,tint(sky,(working?.03:.013)*breathe));beam.addColorStop(1,tint(sky,0));
      // Nested slivers, each narrower than the last, give the shaft a soft edge without a blur.
      ctx.globalAlpha=1;ctx.fillStyle=beam;for(let j=0;j<6;j++){const inset=w*j/12;ctx.beginPath();ctx.moveTo(x+inset,0);ctx.lineTo(x+w-inset,0);ctx.lineTo(x+w*1.5-lean-inset*2,g.top*.4+reach);ctx.lineTo(x-w*.5-lean+inset*2,g.top*.4+reach);ctx.closePath();ctx.fill();}
    }
    // Snow: the only thing in the water that stands for nothing. It gives the dark its depth.
    ctx.fillStyle=ink;const flakes=Math.round(Math.min(150,width*height/15000));
    for(let i=0;i<flakes;i++){
      const near=.3+.7*frac(i*.569840291),x=frac(i*.6180339887+Math.sin(phase*.00009*near+i)*30*near/width+1)*width,y=(frac(i*.7548776662)*g.floor+phase*.0035*near)%g.floor,size=near>.75?1.6:1;
      ctx.globalAlpha=(.05+.16*near)*(1-.6*y/g.floor);ctx.fillRect(x,y,size,size);
    }
    // The large thing comes when work starts and leaves when it ends; it never keeps a question company.
    const wanted=deep&&!waiting?1:0;
    if(moving){const dt=Math.min(200,drawn?Math.max(0,t-drawn):0);presence+=Math.sign(wanted-presence)*Math.min(Math.abs(wanted-presence),dt/5000);}else presence=wanted;
    drawn=t;if(presence>.01)beast(t,phase,presence,lights,depth);
    // Rock under the floor, and on it the bed: today's 24 hours, higher where more happened.
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.fillStyle='rgba(0,0,0,.42)';ctx.fillRect(0,g.floor,width,height-g.floor);
    const counts=day?.counts||[],most=Math.max(1,...counts),hour=new Date(t).getHours(),step=(g.right-g.left)/24;
    const rise=h=>{const n=counts[h]||0;return g.floor-g.bed*(n?.16+.84*n/most:.05);},mid=h=>g.left+(h+.5)*step;
    const profile=()=>{ctx.moveTo(0,rise(0));ctx.lineTo(mid(0),rise(0));for(let h=1;h<24;h++){const xm=(mid(h-1)+mid(h))/2;ctx.bezierCurveTo(xm,rise(h-1),xm,rise(h),mid(h),rise(h));}ctx.lineTo(width,rise(23));};
    ctx.beginPath();profile();ctx.lineTo(width,g.floor);ctx.lineTo(0,g.floor);ctx.closePath();
    const silt=ctx.createLinearGradient(0,g.floor-g.bed,0,g.floor);silt.addColorStop(0,'rgba(2,8,18,.92)');silt.addColorStop(1,'rgba(0,0,0,.6)');ctx.fillStyle=silt;ctx.fill();
    ctx.beginPath();profile();ctx.strokeStyle=water;ctx.globalAlpha=.4;ctx.lineWidth=1;ctx.stroke();
    // Each hour that held work has grown a lit stalk; the current hour's is the brightest and still giving off light.
    ctx.globalCompositeOperation='lighter';
    for(let h=0;h<24;h++){
      const n=counts[h]||0;if(!n&&h!==hour)continue;
      const now=h===hour,tall=5+g.bed*.5*n/most,x=mid(h),y=rise(h),bend=Math.sin(phase*.0007+h)*3;
      ctx.strokeStyle=now?ink:water;ctx.globalAlpha=now?.8:.4;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,y);ctx.quadraticCurveTo(x,y-tall*.6,x+bend,y-tall);ctx.stroke();
      glow(x+bend,y-tall,now?10:5,now?ink:water,now?.95:.5);
      if(now&&moving&&!quiet)for(let k=0;k<5;k++){const q=frac(phase*.00012+k/5);glow(x+Math.sin(q*9+k)*6,y-tall-q*70,3,ink,.5*(1-q));}
    }
    ctx.globalCompositeOperation='source-over';ctx.font=`${g.font}px ${MONO}`;ctx.textBaseline='middle';
    if(!quiet){
      ctx.fillStyle=ink;ctx.globalAlpha=.34;ctx.textAlign='center';for(const h of [0,6,12,18])ctx.fillText(String(h).padStart(2,'0'),mid(h),g.floor+g.font*1.1);
      // The depth gauge: minutes down on the left, the clock at that depth on the right.
      for(let m=0;m<60;m+=10){
        const y=Math.round(g.top+g.lead+m/60*g.H);ctx.strokeStyle=ink;ctx.globalAlpha=.22;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(g.left-12,y);ctx.lineTo(g.left-5,y);ctx.moveTo(g.right+5,y);ctx.lineTo(g.right+12,y);ctx.stroke();
        ctx.fillStyle=ink;ctx.globalAlpha=m?.3:.7;ctx.textAlign='right';ctx.fillText(m?m+'′':'now',g.left-17,y);
        // A narrow window has no room for the clock beside the water.
        if(g.wide){ctx.textAlign='left';ctx.fillText(helioClock(t-m*60000),g.right+17,y);}
      }
    }
    // Once a minute a sounding spreads from the current hour. What it touches brightens and, for a moment, speaks.
    const sounding=moving&&!quiet&&t%PING<SWEEP,q=(t%PING)/SWEEP,ox=mid(hour),oy=rise(hour),R=q*Math.hypot(Math.max(ox,width-ox),oy);
    ctx.globalCompositeOperation='lighter';
    if(sounding)for(const [back,strength] of [[0,.32],[26,.12]]){if(R<=back)continue;ctx.strokeStyle=water;ctx.globalAlpha=strength*(1-q);ctx.lineWidth=1.2;ctx.beginPath();ctx.arc(ox,oy,R-back,Math.PI,TAU);ctx.stroke();}
    if(lamp&&!quiet){glow(lamp.x,lamp.y,LAMP*1.25,water,.3);glow(lamp.x,lamp.y,LAMP*.5,ink,.12);ctx.strokeStyle=ink;ctx.globalAlpha=.1;ctx.lineWidth=1;ctx.beginPath();ctx.arc(lamp.x,lamp.y,LAMP,0,TAU);ctx.stroke();}
    const said=[];let whispers=0;
    for(const light of lights){
      const x=light.x+fathomSway(light,phase),y=light.y,color=toneOf(light),fade=light.age>.87?Math.max(0,(.97-light.age)/.1):1;
      let alpha=(.1+.9*Math.pow(1-light.age,1.9))*fade;
      if(light.tone==='fail'&&moving)alpha*=.7+.3*Math.sin(phase*.013+light.seed*30);
      const touch=sounding?Math.max(0,1-Math.abs(Math.hypot(x-ox,y-oy)-R)/70)*(1-q*.5):0,lit=lamp&&!quiet?Math.max(0,1-Math.hypot(x-lamp.x,y-lamp.y)/LAMP):0,held=focus===light.id;
      // New work arrives with a ring spreading from where it entered.
      if(!born.has(light.id))born.set(light.id,moving&&light.age<.004?t:0);
      const start=born.get(light.id);
      if(moving&&start){const grown=(t-start)/1800;if(grown>=1)born.set(light.id,0);else if(!quiet){ctx.strokeStyle=color;ctx.lineWidth=1;ctx.globalAlpha=.7*(1-grown);ctx.beginPath();ctx.arc(x,y,light.r+grown*44,0,TAU);ctx.stroke();alpha=Math.min(1,alpha+.4*(1-grown));}}
      const bright=Math.min(1,alpha+touch*.6+lit*.6+(held?1:0));
      if(light.prose)medusa(x,y,light.r,color,bright,phase,light.seed);else spark(x,y,light,color,bright,phase);
      if(quiet)continue;
      // Who gets words: the light under the pointer, those inside the lamp, reports a sounding touches, and the newest reports.
      const near=light.prose&&whispers<(moving?4:6)&&light.age<(moving?.25:.5)?(whispers++,.62*(1-light.age/(moving?.25:.5))*fade):0;
      const voice=held?1:Math.max(lit>.15?lit:0,light.prose&&touch>.25?touch*.85:0,near);
      if(voice>.04)said.push([light,x,y,voice,held]);
    }
    if(born.size>1200)born.clear();
    ctx.globalCompositeOperation='source-over';ctx.textAlign='left';
    const placed=[];
    for(const [light,x,y,voice,held] of said.sort((a,b)=>b[3]-a[3]).slice(0,16)){
      const text=clip(light.text,held?PROSE:60),w=text.length*g.char,after=x+light.r+10+w<=width-12,x0=after?x+light.r+10:x-light.r-10-w;if(x0<8)continue;
      const box=[x0,y-g.font*.8,x0+w,y+g.font*.8];if(placed.some(b=>box[0]<b[2]+10&&box[2]>b[0]-10&&box[1]<b[3]&&box[3]>b[1]))continue;placed.push(box);
      const color=toneOf(light);ctx.fillStyle=color;ctx.globalAlpha=Math.min(1,voice);ctx.fillText(text,x0,y);
      ctx.strokeStyle=color;ctx.lineWidth=1;ctx.globalAlpha=Math.min(1,voice)*(held?.8:.35);ctx.beginPath();ctx.moveTo(after?x+light.r+2:x-light.r-2,y);ctx.lineTo(after?x0-3:x0+w+3,y);ctx.stroke();
    }
    if(waiting){
      // An amber light let down from above: something is waiting for the owner.
      const x=width/2,y=g.top+4,open=moving?.5+.5*Math.sin(phase*.0025):.6;ctx.globalCompositeOperation='lighter';glow(x,y,g.font*(5+1.5*open),warn,.55);
      ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.fillStyle=warn;ctx.beginPath();ctx.arc(x,y,3.2,0,TAU);ctx.fill();
    }
    // The dark closes in at the edges.
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
    const edge=ctx.createRadialGradient(width/2,height*.45,Math.min(width,height)*.42,width/2,height*.45,Math.hypot(width,height)*.56);edge.addColorStop(0,'rgba(0,2,6,0)');edge.addColorStop(1,'rgba(0,2,6,.6)');
    ctx.fillStyle=edge;ctx.fillRect(0,0,width,height);ctx.globalAlpha=1;
  }
  const animated=()=>!dead&&visible&&!document.hidden&&motion!=='reduced'&&!reduced.matches;
  function frame(time){raf=0;if(!animated())return;const interval=scene()?.mode==='working'?33:50;if(time-last>=interval){draw(true);last=time;}raf=requestAnimationFrame(frame);}
  function refresh(){
    if(dead)return;cancelAnimationFrame(raf);raf=0;clearTimeout(timer);timer=0;
    if(animated()){draw(true);last=performance.now();raf=requestAnimationFrame(frame);}
    // Without motion the water is redrawn as a still frame, often enough to keep its depths true.
    else{draw(false);if(visible&&!document.hidden)timer=setTimeout(refresh,20000);}
  }
  const resize=()=>{
    const box=canvas.getBoundingClientRect();width=box.width||1;height=box.height||1;g=fathomGeometry(width,height);
    const ratio=Math.min(2,Math.max(1,Number(window.devicePixelRatio)||1),Math.max(1,Math.sqrt(6000000/(width*height))));
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);ctx.setTransform(ratio,0,0,ratio,0,0);
    // Words are laid out in whole characters, so the real character width is measured once per size.
    ctx.font=`${g.font}px ${MONO}`;const char=ctx.measureText('M').width;if(char>0)g={...g,char};
    onGeometry?.(g);refresh();
  };
  const observer=new ResizeObserver(resize);observer.observe(canvas);
  document.addEventListener('visibilitychange',refresh);reduced.addEventListener('change',refresh);
  const unsubscribe=subscribeVisibility?.(value=>{visible=value;refresh();});resize();
  return {refresh,moving:animated,stop(){dead=true;cancelAnimationFrame(raf);clearTimeout(timer);observer.disconnect();document.removeEventListener('visibilitychange',refresh);reduced.removeEventListener('change',refresh);unsubscribe?.();}};
}
