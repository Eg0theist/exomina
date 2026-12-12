// Heliograph: sun-writing. A clock whose hand turns once an hour and writes the
// visible work as rays of text at the minute it happened. A ray fades for an
// hour and is gone before the hand returns to write over it. Every ray is a
// real work-stream row; idle hours leave the dial dark. The outer ring is the
// day, hour by hour. Nothing here is a progress meter and nothing is invented.
const HOUR=3600000,TAU=Math.PI*2,TOP=-Math.PI/2;
const MONO='ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace';
const pad=value=>String(value).padStart(2,'0');
export const helioClock=ms=>{const d=new Date(ms);return Number.isFinite(d.getTime())?pad(d.getHours())+':'+pad(d.getMinutes()):'';};
const hourMs=ms=>{const d=new Date(ms);return (d.getMinutes()*60+d.getSeconds())*1000+d.getMilliseconds();};
/** Angle of a moment on the hour dial, clockwise from twelve o'clock. */
export const helioAngle=ms=>hourMs(ms)/HOUR*TAU+TOP;

/** One composition for every window size: a centred dial that always fits. */
export function helioGeometry(width,height){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const wide=width>=1100,outer=Math.max(80,Math.min(height*(wide?.43:.33),width*(wide?.3:.44))),R=outer*.54;
  const slots=R>=240?180:R>=160?120:R>=110?90:60;
  return {wide,cx:width/2,cy:height*(wide?.5:.39),R,outer,ray:outer-R-14,slots,font:Math.min(11,TAU*R/slots*.98)};
}

/** The last paragraph of a report as one plain line, cut at a sentence when long. */
export function helioLine(value,max=240){
  const paragraphs=String(value||'').replace(/```[\s\S]*?(```|$)/g,' ').split(/\n{2,}/)
    .map(part=>part.replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/^[#>\s]+/gm,'').replace(/^[-*]\s+/gm,'').replace(/[*`]/g,'').replace(/\s+/g,' ').trim()).filter(Boolean);
  const line=paragraphs.at(-1)||'';if(line.length<=max)return line;
  const sentences=line.split(/(?<=[.!?])\s+/);let out='';
  for(let i=sentences.length-1;i>=0;i--){const next=sentences[i]+(out?' '+out:'');if(next.length>max)break;out=next;}
  return out||line.slice(0,max-1).trimEnd()+'…';
}

// What kind of work a row is, said the way a person would say it.
const DOING={read:'Reading',write:'Editing',execute:'Running a command',search:'Searching',web:'Reading the web',browser:'Browsing',desktop:'Using the desktop',memory:'Remembering',image:'Making an image',agent:'Asking another model',app:'Checking the app'};
const COUNTED=[['read','read','reads'],['write','edit','edits'],['execute','command','commands'],['search','search','searches'],['page','page','pages'],['memory','memory step','memory steps'],['agent','helper','helpers'],['other','other step','other steps']];
const bucket=category=>['web','browser'].includes(category)?'page':['read','write','execute','search','memory','agent'].includes(category)?category:'other';
/** The work in words: what is happening at this moment, and what the kept hour consisted of.
 * Both come only from real rows; an hour without tool steps has no tally. */
export function helioWork(rows,{working=false}={}){
  const list=rows||[],live=list.findLast(row=>row?.live===true&&row.kind!=="note"&&row.kind!=="status");
  const doing=!working?'':live?.kind==='tool'?DOING[live.category]||'Using a tool':live?.kind==='thinking'?'Thinking':live?.kind==='plan'?'Following the plan':'Writing';
  const counts=new Map();let failed=0;
  for(const row of list){if(row?.kind!=='tool')continue;const key=bucket(row.category);counts.set(key,(counts.get(key)||0)+1);if(['error','denied'].includes(row.status))failed++;}
  const parts=COUNTED.filter(([key])=>counts.has(key)).map(([key,one,many])=>counts.get(key)+' '+(counts.get(key)===1?one:many));
  if(failed)parts.push(failed+' failed');
  return {doing,tally:parts.join(' · ')};
}

const rank=row=>['error','denied'].includes(row.status)?4:row.text?3:row.kind==='plan'?2:row.kind==='tool'?1:0;
// Row identities survive canvas paints. Weak keys let prepared text go with each row.
const rayData = new WeakMap();

/** Rows of the last hour. A busy slot keeps its most telling row and a count. */
export function helioRays(rows, now, slots) {
  const span = HOUR / slots, held = new Map();
  for (const row of rows || []) {
    const stamp = row?.at;
    let data = rayData.get(row);
    if (!data || data.stamp !== stamp) {
      const at = Date.parse(stamp);
      if (!Number.isFinite(at)) {
        continue;
      }
      data = {stamp, at};
      rayData.set(row, data);
    }
    const {at} = data;
    const age = Math.max(0, (now - at) / HOUR);
    if (at > now + 1000 || age >= .95) {
      continue;
    }
    let text;
    if (row.text) {
      const note = String(row.text);
      if (data.note !== note) {
        data.note = note;
        data.line = helioLine(note, 200);
      }
      text = data.line;
    } else {
      text = [row.label, row.target].filter(Boolean).join('  ');
    }
    if (!text) {
      continue;
    }
    const level = rank(row), slot = Math.floor(hourMs(at) / span) % slots;
    const ray = {
      id: row.id, lane: row.lane || null, slot, at, age, text, rank: level,
      tone: level === 4 ? 'fail' : row.source === 'R&D' ? 'rnd' : 'chat',
      prose: !!row.text, live: row.live === true, source: row.source || '', count: 1,
    };
    const before = held.get(slot);
    if (!before) {
      held.set(slot, ray);
      continue;
    }
    const lead = level > before.rank || (level === before.rank && at >= before.at)
      ? ray : before;
    held.set(slot, {...lead, count: before.count + 1, age: Math.min(age, before.age)});
  }
  return [...held.values()].sort((a,b)=>a.at-b.at);
}

/** A task's colour on the dial: the same turn of the accent the work stream uses, with the same
 * lightness and chroma floor, so a task looks alike in every view. */
export function helioLaneColor(hex,turn=0){
  const m=/^#([0-9a-f]{6})$/i.exec(hex||'');if(!m)return 'oklch(0.8 0.13 '+((turn%360)+360)%360+')';
  const n=parseInt(m[1],16),lin=v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4);};
  const r=lin(n>>16),g=lin(n>>8&255),b=lin(n&255);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b),mm=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b),s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  const L=.2104542553*l+.793617785*mm-.0040720468*s,A=1.9779984951*l-2.428592205*mm+.4505937099*s,B=.0259040371*l+.7827717662*mm-.808675766*s;
  const hue=((Math.atan2(B,A)*180/Math.PI+turn)%360+360)%360;
  return `oklch(${Math.max(L,.72).toFixed(3)} ${Math.max(Math.hypot(A,B),.13).toFixed(3)} ${hue.toFixed(1)})`;
}

/** Each task's hour on the dial: when it was active, its steps, and how it ended. At most six, in lane order. */
export function helioOrbits(rows,tasks,lanes,now,{max=6}={}){
  const from=now-HOUR*.95,running=new Map((tasks||[]).map(task=>[task.id,task])),own=new Map();
  for(const row of rows||[]){const at=Date.parse(row?.at);if(!row?.lane||!Number.isFinite(at)||at<from||at>now+1000)continue;if(!own.has(row.lane))own.set(row.lane,[]);own.get(row.lane).push({...row,ms:at});}
  const ids=[...new Set([...running.keys(),...own.keys()])].filter(id=>lanes?.has(id)).sort((a,b)=>lanes.get(a)-lanes.get(b)).slice(0,max);
  return ids.map(id=>{
    const list=(own.get(id)||[]).sort((a,b)=>a.ms-b.ms),task=running.get(id),started=Date.parse(task?.startedAt);
    const done=[...list].reverse().find(row=>row.kind==='done');
    const live=!!task,first=list[0]?.ms??now,start=Math.max(from,Number.isFinite(started)?Math.min(started,first):first);
    const steps=list.filter(row=>row.kind!=='done').map(row=>({at:row.ms,prose:!!row.text,fail:['error','denied'].includes(row.status)}));
    return {lane:id,index:lanes.get(id),title:task?.title||list.at(-1)?.title||list.at(-1)?.source||'Task',running:live,start,end:live?now:(list.at(-1)?.ms??start),steps,
      done:!live&&done?{at:done.ms,status:done.status==='error'?'error':'done',took:done.took??null}:null};
  });
}

/** Which slot a point on the canvas lies over, or null outside the band of rays. */
export function helioSlotAt(x,y,g){
  const dx=x-g.cx,dy=y-g.cy,r=Math.hypot(dx,dy);if(r<g.R+2||r>g.outer+8)return null;
  return Math.floor(((Math.atan2(dy,dx)-TOP)%TAU+TAU)%TAU/TAU*g.slots)%g.slots;
}

/** Count each newly seen row once into today's 24 hours. Counts only, never text. */
export function helioDay(store,rows,now,seen,floor=0){
  const day=new Date(now).toDateString(),same=store?.day===day&&Array.isArray(store.counts)&&store.counts.length===24;
  const next={day,counts:same?[...store.counts]:Array(24).fill(0),last:Number(store?.last)||0};let changed=!same;
  for(const row of rows||[]){
    const at=Date.parse(row?.at);if(!row?.id||!Number.isFinite(at)||at>now+1000||seen.has(row.id))continue;
    seen.add(row.id);if(at<=floor||new Date(at).toDateString()!==day)continue;
    next.counts[new Date(at).getHours()]++;next.last=Math.max(next.last,at);changed=true;
  }
  return changed?next:store;
}

const tint=(hex,alpha)=>{const m=/^#([0-9a-f]{6})$/i.exec(hex||'');if(!m)return `rgba(255,255,255,${alpha})`;const n=parseInt(m[1],16);return `rgba(${n>>16},${n>>8&255},${n&255},${alpha})`;};

export function startHeliograph(canvas,{motion='system',colors={},scene=()=>({}),subscribeVisibility,onGeometry,clock=()=>Date.now()}={}){
  const ctx=canvas.getContext('2d',{alpha:true});if(!ctx)return {stop(){},refresh(){}};
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  const ink=colors.ink||'#efe6d2',sun=colors.accent||'#d7ff3a',fail=colors.danger||'#ff5f7a',warn=colors.warn||'#ffb454';
  let width=1,height=1,g=helioGeometry(1,1),raf=0,timer=0,last=0,visible=true,dead=false;const born=new Map();
  const at=(angle,r)=>[g.cx+Math.cos(angle)*r,g.cy+Math.sin(angle)*r];
  function draw(moving){
    const t=clock(),{mode='idle',rows=[],day=null,quiet=false,focus=null,orbits=[],laneColors=new Map(),laneFocus=null}=scene()||{},waiting=mode==='waiting',working=mode==='working';
    const rays=helioRays(rows,t,g.slots),lead=waiting?warn:sun;
    // The hand rests on the leading edge of the slot being written, so it never crosses a line of text.
    const hand=(Math.floor((helioAngle(t)-TOP)/TAU*g.slots)+1)/g.slots*TAU+TOP;
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.clearRect(0,0,width,height);
    // The heart is lit only by what is actually happening.
    const glow=ctx.createRadialGradient(g.cx,g.cy,0,g.cx,g.cy,g.R);glow.addColorStop(0,tint(lead,working?.1:waiting?.12:.03));glow.addColorStop(1,tint(lead,0));
    ctx.fillStyle=glow;ctx.fillRect(g.cx-g.R,g.cy-g.R,g.R*2,g.R*2);
    ctx.lineWidth=1;ctx.strokeStyle=waiting?warn:ink;ctx.globalAlpha=waiting?.6:.28;ctx.beginPath();ctx.arc(g.cx,g.cy,g.R,0,TAU);ctx.stroke();
    ctx.globalAlpha=.32;ctx.beginPath();
    for(let m=0;m<60;m++){const a=m/60*TAU+TOP,[x0,y0]=at(a,g.R-(m%5?3:8)),[x1,y1]=at(a,g.R);ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);}
    ctx.stroke();
    ctx.font=`${g.font}px ${MONO}`;ctx.textBaseline='middle';
    const char=ctx.measureText('M').width||g.font*.6,fit=Math.max(4,Math.floor(g.ray/char));
    for(const ray of rays){
      if(!born.has(ray.id))born.set(ray.id,moving&&ray.age<.004?t:0);
      const a=(ray.slot+.5)/g.slots*TAU+TOP,cos=Math.cos(a);
      const dim=laneFocus&&ray.lane!==laneFocus&&focus!==ray.slot?.16:1;
      const fade=ray.age>.85?(.95-ray.age)/.1:1,alpha=focus===ray.slot?1:(ray.prose?1:.6)*(.14+.86*Math.pow(1-ray.age,1.6))*fade*dim;
      // Several tasks at once: each writes in its own colour. Alone, the dial keeps its calm ink.
      const color=ray.tone==='fail'?fail:orbits.length>1&&laneColors.get(ray.lane)||(ray.tone==='rnd'?sun:ink);
      let text=ray.text.length>fit?ray.text.slice(0,fit-1)+'…':ray.text;const full=text.length,start=born.get(ray.id);
      // A new line is written out by the hand, one character at a time.
      if(moving&&start){const shown=Math.floor((t-start)/22);if(shown<full)text=text.slice(0,shown);else born.set(ray.id,0);}
      const root=Math.min(9,2+ray.count*1.5),[x0,y0]=at(a,g.R+2),[x1,y1]=at(a,g.R+2+root);
      ctx.strokeStyle=color;ctx.globalAlpha=Math.min(1,alpha+.18);ctx.lineWidth=ray.count>1?2:1;ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);
      if(quiet){const [x2,y2]=at(a,g.R+14),[x3,y3]=at(a,g.R+14+Math.min(g.ray,full*char));ctx.moveTo(x2,y2);ctx.lineTo(x3,y3);}
      ctx.stroke();if(quiet)continue;
      ctx.save();ctx.translate(g.cx,g.cy);ctx.fillStyle=color;ctx.globalAlpha=alpha;ctx.textAlign='left';
      // Left-hand rays are turned to stay upright; they still begin at the same outer edge.
      if(cos<0){ctx.rotate(a+Math.PI);ctx.fillText(text,-(g.R+14)-full*char,0);}else{ctx.rotate(a);ctx.fillText(text,g.R+14,0);}
      ctx.restore();
    }
    if(born.size>800)born.clear();
    // Orbits: one thin ring per task inside the dial. Its arc is when the task worked this hour,
    // its dots are its steps at their minute, and its end is the hand (running) or a mark (finished).
    if(orbits.length>1||orbits.some(orbit=>orbit.done)){
      const gap=Math.max(5,Math.min(9,g.R*.035));
      orbits.forEach((orbit,i)=>{
        const r=g.R-16-i*gap,color=orbit.done?.status==='error'?fail:laneColors.get(orbit.lane)||ink,dim=laneFocus&&orbit.lane!==laneFocus?.22:1;
        const a0=helioAngle(orbit.start),span=Math.max(.012,Math.min(.95,(orbit.end-orbit.start)/HOUR))*TAU;
        ctx.strokeStyle=color;ctx.lineWidth=1;ctx.globalAlpha=.08*dim;ctx.beginPath();ctx.arc(g.cx,g.cy,r,0,TAU);ctx.stroke();
        ctx.lineWidth=laneFocus===orbit.lane?2.6:1.8;ctx.globalAlpha=(orbit.running?.7:.42)*dim;ctx.beginPath();ctx.arc(g.cx,g.cy,r,a0,a0+span);ctx.stroke();
        ctx.fillStyle=color;
        for(const step of orbit.steps){const [x,y]=at(helioAngle(step.at),r);ctx.globalAlpha=(step.prose?1:.75)*dim;ctx.fillStyle=step.fail?fail:color;ctx.beginPath();ctx.arc(x,y,step.prose?2.4:1.4,0,TAU);ctx.fill();}
        ctx.fillStyle=color;
        if(orbit.running){
          // The glow is stacked translucent discs: canvas gradients do not fade from every CSS colour form.
          const [x,y]=at(helioAngle(t),r),pulse=moving?.5+.5*Math.sin(t/320+i):1;
          for(const [radius,alpha] of [[9,.07],[6.5,.12],[4.5,.2]]){ctx.globalAlpha=alpha*(.6+.6*pulse)*dim;ctx.beginPath();ctx.arc(x,y,radius,0,TAU);ctx.fill();}
          ctx.globalAlpha=dim;ctx.beginPath();ctx.arc(x,y,2.6,0,TAU);ctx.fill();
        }else if(orbit.done){
          const [x,y]=at(helioAngle(orbit.done.at),r),since=t-orbit.done.at;
          ctx.globalAlpha=dim;ctx.lineWidth=1.4;ctx.beginPath();ctx.arc(x,y,4,0,TAU);ctx.stroke();ctx.beginPath();ctx.arc(x,y,1.8,0,TAU);ctx.fill();
          // A task that just finished sends one ring out from its mark and lights its whole arc once.
          if(moving&&since>=0&&since<6000){const k=since/6000;ctx.globalAlpha=(1-k)*dim;ctx.lineWidth=1.2;ctx.beginPath();ctx.arc(x,y,4+k*22,0,TAU);ctx.stroke();
            ctx.globalAlpha=(1-k)*.9*dim;ctx.lineWidth=3;ctx.beginPath();ctx.arc(g.cx,g.cy,r,a0,a0+span*Math.min(1,k*2.2));ctx.stroke();}
        }
      });
    }
    const [hx0,hy0]=at(hand,g.R-12),[hx1,hy1]=at(hand,g.outer+4);
    ctx.globalAlpha=working?.95:.5;ctx.strokeStyle=waiting?warn:ink;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(hx0,hy0);ctx.lineTo(hx1,hy1);ctx.stroke();
    if(working&&!quiet){const [x,y]=at(hand,g.R+8),r=g.font*3.4,head=ctx.createRadialGradient(x,y,0,x,y,r);head.addColorStop(0,tint(sun,.42));head.addColorStop(1,tint(sun,0));ctx.globalAlpha=1;ctx.fillStyle=head;ctx.fillRect(x-r,y-r,r*2,r*2);}
    if(moving){
      // One orbit a minute: the only part that moves when nothing is happening.
      const sa=(t%60000)/60000*TAU+TOP;ctx.strokeStyle=waiting?warn:working?sun:ink;ctx.lineWidth=1.6;
      for(let i=0;i<10;i++){ctx.globalAlpha=(working?.8:.35)*(1-i/10);ctx.beginPath();ctx.arc(g.cx,g.cy,g.R,sa-(i+1)*.05,sa-i*.05);ctx.stroke();}
      const [sx,sy]=at(sa,g.R);ctx.globalAlpha=1;ctx.fillStyle=ink;ctx.beginPath();ctx.arc(sx,sy,2.2,0,TAU);ctx.fill();
    }
    const counts=day?.counts||[],most=Math.max(1,...counts),hour=new Date(t).getHours();
    for(let h=0;h<24;h++){
      const n=counts[h]||0,current=h===hour;ctx.strokeStyle=current?ink:sun;ctx.globalAlpha=current?.9:n?.16+.6*n/most:.08;ctx.lineWidth=current||n?2:1;
      ctx.beginPath();ctx.arc(g.cx,g.cy,g.outer+14,h/24*TAU+TOP+.014,(h+1)/24*TAU+TOP-.014);ctx.stroke();
    }
    if(!quiet){
      const cos=Math.cos(hand),sin=Math.sin(hand),[x,y]=at(hand,g.outer+24);
      ctx.font=`${Math.max(11,g.font*1.35)}px ${MONO}`;ctx.fillStyle=ink;ctx.globalAlpha=.85;
      ctx.textAlign=cos>.35?'left':cos<-.35?'right':'center';ctx.textBaseline=sin>.35?'top':sin<-.35?'bottom':'middle';ctx.fillText(helioClock(t),x,y);
    }
    ctx.globalAlpha=1;
  }
  const animated=()=>!dead&&visible&&!document.hidden&&motion!=='reduced'&&!reduced.matches;
  function frame(time){raf=0;if(!animated())return;const interval=scene()?.mode==='working'?50:100;if(time-last>=interval){draw(true);last=time;}raf=requestAnimationFrame(frame);}
  function refresh(){
    if(dead)return;cancelAnimationFrame(raf);raf=0;clearTimeout(timer);timer=0;
    if(animated()){draw(true);last=performance.now();raf=requestAnimationFrame(frame);}
    // Without motion the dial is redrawn as a still frame, often enough to stay a correct clock.
    else{draw(false);if(visible&&!document.hidden)timer=setTimeout(refresh,20000);}
  }
  const resize=()=>{
    const box=canvas.getBoundingClientRect();width=box.width||1;height=box.height||1;g=helioGeometry(width,height);
    const ratio=Math.min(2,Math.max(1,Number(window.devicePixelRatio)||1),Math.max(1,Math.sqrt(6000000/(width*height))));
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);ctx.setTransform(ratio,0,0,ratio,0,0);onGeometry?.(g);refresh();
  };
  const observer=new ResizeObserver(resize);observer.observe(canvas);
  document.addEventListener('visibilitychange',refresh);reduced.addEventListener('change',refresh);
  const unsubscribe=subscribeVisibility?.(value=>{visible=value;refresh();});resize();
  return {refresh,stop(){dead=true;cancelAnimationFrame(raf);clearTimeout(timer);observer.disconnect();document.removeEventListener('visibilitychange',refresh);reduced.removeEventListener('change',refresh);unsubscribe?.();}};
}
