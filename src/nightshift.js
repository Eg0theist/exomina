// A procedural signal sculpture, not a progress meter. Only the colour and pulse
// respond to real work. Geometry, stars and grid are ambient decoration.
export function nightshiftSize(width,height,dpr=1){
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const ratio=Math.min(1.5,Math.max(1,Number(dpr)||1),Math.sqrt(3000000/(width*height)));
  return {width:Math.round(width*ratio),height:Math.round(height*ratio),ratio};
}

export function startNightshift(canvas,{motion='system',accent='#99e9ee',violet='#b7a0ff',ink='#edf4ff',mode=()=> 'idle',subscribeVisibility}={}){
  const ctx=canvas.getContext('2d',{alpha:true});if(!ctx)return {stop(){},refresh(){}};
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  let width=1,height=1,raf=0,last=0,phase=0,visible=true,dead=false;
  const tiltCos = Math.cos(.55);
  const tiltSin = Math.sin(.55);
  const stroke=(points,color,alpha=1,lineWidth=.6)=>{ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.strokeStyle=color;ctx.globalAlpha=alpha;ctx.lineWidth=lineWidth;ctx.stroke();};
  function draw(){
    const state=mode(),working=state==='working',waiting=state==='waiting';
    ctx.clearRect(0,0,width,height);
    const wide=width>=1000,cx=width*(wide ? .76 : .66),cy=height*.32,s=Math.min(height*.20,width*(wide ? .21 : .32));
    const color=waiting?'#f5cd9b':accent;
    const halo=ctx.createRadialGradient(cx,cy,0,cx,cy,s*2.7);halo.addColorStop(0,violet+'1c');halo.addColorStop(.42,violet+'0c');halo.addColorStop(1,violet+'00');
    ctx.globalAlpha=1;ctx.fillStyle=halo;ctx.fillRect(0,0,width,height);
    // Perspective floor and its distant horizon. Stationary, to keep reading calm.
    const horizon=height*.76;
    for(let i=-12;i<=12;i++)stroke([[cx+i*14,horizon],[cx+i*width*.13,height]],violet,.10);
    for(let i=1;i<=9;i++){const y=horizon+(height-horizon)*(i/9)**2;stroke([[0,y],[width,y]],color,.06+i*.004);}
    // Concentric torn orbits, with depth, give the sculpture a clear silhouette.
    const spinCos = Math.cos(phase * .07);
    const spinSin = Math.sin(phase * .07);
    const transform = (x, y, z) => {
      const a = x * spinCos - z * spinSin;
      const b = x * spinSin + z * spinCos;
      const tiltedY = y * tiltCos - b * tiltSin;
      const depth = y * tiltSin + b * tiltCos;
      const perspective = 3.8 / (3.8 + depth);
      return [cx + a * s * perspective, cy + tiltedY * s * perspective];
    };
    for (let ring = 0; ring < 22; ring++) {
      const v = ring / 22 * Math.PI * 2;
      const radius = 1.03 + .27 * Math.cos(v);
      const y = .38 * Math.sin(v);
      const points = [];
      for (let segment = 0; segment <= 110; segment++) {
        const u = segment / 110 * Math.PI * 1.87 + phase * .035 + (ring % 3) * .12;
        const ripple = .025 * Math.sin(u * 5 + phase * .3 + v * 2);
        points.push(transform((radius + ripple) * Math.cos(u), y, radius * Math.sin(u)));
      }
      const highlight = ring % 5 === 0;
      stroke(points, highlight ? color : violet, highlight ? .68 : .25, highlight ? 1 : .55);
    }
    for (let rib = 0; rib < 26; rib++) {
      const u = rib / 26 * Math.PI * 2 + phase * .035;
      const cos = Math.cos(u);
      const sin = Math.sin(u);
      const points = [];
      for (let i = 0; i <= 20; i++) {
        const v = i / 20 * Math.PI * 2;
        const r = 1.03 + .27 * Math.cos(v);
        points.push(transform(r * cos, .38 * Math.sin(v), r * sin));
      }
      stroke(points, color, .13, .5);
    }
    // A second tilted axis and a quiet, concentrated nucleus.
    for (let axis = 0; axis < 3; axis++) {
      const points = [];
      for (let i = 0; i <= 100; i++) {
        const a = i / 100 * Math.PI * 1.65 + phase * (axis % 2 ? .06 : -.04) + axis * 2;
        const sin = Math.sin(a);
        points.push(transform(Math.cos(a) * 1.55, sin * (.75 + axis * .15), sin * .3));
      }
      stroke(points, axis === 1 ? color : violet, .3, .8);
    }
    const breath=working?1+Math.sin(phase*1.8)*.09:1;
    const core=ctx.createRadialGradient(cx,cy,0,cx,cy,s*.4*breath);core.addColorStop(0,ink+'b3');core.addColorStop(.04,color+'a0');core.addColorStop(.15,violet+'38');core.addColorStop(1,violet+'00');
    ctx.globalAlpha=working ? .9 : .45;ctx.fillStyle=core;ctx.fillRect(cx-s,cy-s,s*2,s*2);
    // Sparse fixed stars and moving orbit nodes. No random-frame noise or fake logs.
    for(let i=0;i<60;i++){
      const x=((i*7919+137)%10000)/10000*width,y=((i*3571+419)%10000)/10000*height;
      ctx.globalAlpha=.08+(i%4)*.035;ctx.fillStyle=ink;ctx.fillRect(x,y,i%9===0?2:1,1);
    }
    for (let i = 0; i < 7; i++) {
      const a = i / 7 * Math.PI * 2 + phase * (working ? .16 : .045);
      const sin = Math.sin(a);
      const [x, y] = transform(Math.cos(a) * 1.4, sin * .65, sin * .4);
      ctx.globalAlpha = .65;
      ctx.fillStyle = i % 3 ? color : ink;
      ctx.beginPath();
      ctx.arc(x, y, i % 3 ? 1.5 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha=1;
  }
  const animated=()=>!dead&&visible&&!document.hidden&&motion!=='reduced'&&!reduced.matches;
  function frame(time){raf=0;if(!animated())return;const interval=mode()==='working'?1000/24:1000/12;if(time-last>=interval){phase+=Math.min((time-last)/1000,.2);last=time;draw();}raf=requestAnimationFrame(frame);}
  function refresh(){if(dead)return;cancelAnimationFrame(raf);raf=0;draw();last=performance.now();if(animated())raf=requestAnimationFrame(frame);}
  const resize=()=>{const box=canvas.getBoundingClientRect();width=box.width||1;height=box.height||1;const size=nightshiftSize(width,height,window.devicePixelRatio);canvas.width=size.width;canvas.height=size.height;ctx.setTransform(size.ratio,0,0,size.ratio,0,0);refresh();};
  const observer=new ResizeObserver(resize);observer.observe(canvas);
  document.addEventListener('visibilitychange',refresh);reduced.addEventListener('change',refresh);
  const unsubscribe=subscribeVisibility?.(value=>{visible=value;refresh();});resize();
  return {refresh,stop(){dead=true;cancelAnimationFrame(raf);observer.disconnect();document.removeEventListener('visibilitychange',refresh);reduced.removeEventListener('change',refresh);unsubscribe?.();}};
}
