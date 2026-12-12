// Penumbra: something large hangs in the dark, and work is the only light.
// The body is a decoration. Its light is not: every wave that crosses it is one
// visible step of real work, and it stays as bright as the last minutes were busy.
defineScene((()=>{
  const LEVELS=14,HUES=4,TAU=Math.PI*2,SLICES=18;
  let count=0,X,Y,Z,NX,NY,NZ,R,KIND,sx,sy,sz,bucket,order,level=0,lastTime=0,palette=null,paletteKey='';
  function build(){
    let seed=0x2f6e2b1;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
    const points=[],k=6.6,cut=[.55,.42,-.72],cutLength=Math.hypot(...cut);
    const push=(x,y,z,nx,ny,nz,kind)=>points.push(x,y,z,nx,ny,nz,Math.hypot(x,y,z),kind);
    // A labyrinth folded into a sphere, hollow at the heart, with one side sheared away.
    // It is drawn the way a scanner would see it: as thin level slices.
    while(points.length<52000*8){
      const x=rand()*2-1,y=Math.round((rand()*2-1)*SLICES)/SLICES,z=rand()*2-1,r=Math.hypot(x,y,z);if(r>1||r<.3)continue;
      if((x*cut[0]+y*cut[1]+z*cut[2])/cutLength>.46)continue;
      const a=x*k,b=y*k,c=z*k,g=Math.sin(a)*Math.cos(b)+Math.sin(b)*Math.cos(c)+Math.sin(c)*Math.cos(a);
      if(Math.abs(g)>.034)continue;
      let nx=Math.cos(a)*Math.cos(b)-Math.sin(c)*Math.sin(a),ny=Math.cos(b)*Math.cos(c)-Math.sin(a)*Math.sin(b),nz=Math.cos(c)*Math.cos(a)-Math.sin(b)*Math.sin(c);
      const n=Math.hypot(nx,ny,nz)||1;push(x,y,z,nx/n,ny/n,nz/n,0);
    }
    // Plates of a broken casing, still holding their places around it.
    let plates=0;while(plates<5200){
      const u=Math.round((rand()*2-1)*SLICES)/SLICES,t=rand()*TAU,q=Math.sqrt(1-u*u),x=q*Math.cos(t),y=u,z=q*Math.sin(t);
      if(Math.sin(x*3.1+1)+Math.sin(y*3.7+2)+Math.sin(z*2.9)<1.02)continue;
      const r=1.13+.012*rand();push(x*r,y*r,z*r,x,y,z,1);plates++;
    }
    // The heart, and dust far out that only a passing wave shows.
    for(let i=0;i<260;i++){const u=rand()*2-1,t=rand()*TAU,q=Math.sqrt(1-u*u),r=.045*rand()**.5;push(q*Math.cos(t)*r,u*r,q*Math.sin(t)*r,q*Math.cos(t),u,q*Math.sin(t),2);}
    for(let i=0;i<420;i++){const u=rand()*2-1,t=rand()*TAU,q=Math.sqrt(1-u*u),r=1.35+1.25*rand()**1.6;push(q*Math.cos(t)*r,u*r*.55,q*Math.sin(t)*r,0,1,0,3);}
    count=points.length/8;
    X=new Float32Array(count);Y=new Float32Array(count);Z=new Float32Array(count);NX=new Float32Array(count);NY=new Float32Array(count);NZ=new Float32Array(count);R=new Float32Array(count);KIND=new Uint8Array(count);
    for(let i=0;i<count;i++){X[i]=points[i*8];Y[i]=points[i*8+1];Z[i]=points[i*8+2];NX[i]=points[i*8+3];NY[i]=points[i*8+4];NZ[i]=points[i*8+5];R[i]=points[i*8+6];KIND[i]=points[i*8+7];}
    sx=new Float32Array(count);sy=new Float32Array(count);sz=new Float32Array(count);bucket=new Uint8Array(count);order=new Uint32Array(count);
  }
  const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  const mix=(a,b,t)=>a.map((value,i)=>Math.round(value+(b[i]-value)*t));
  function colours(c){
    const key=JSON.stringify(c);if(key===paletteKey)return;paletteKey=key;
    const ground=rgb(c.ground),ink=rgb(c.ink),tints=[rgb(c.accent),rgb(c.leaf),rgb(c.danger),rgb(c.warn)];
    palette={ground,ink,tints,fill:[]};
    for(const tint of tints){const deep=mix(ground,tint,.5);for(let l=0;l<LEVELS;l++){const t=l/(LEVELS-1),colour=t<.62?mix(deep,tint,t/.62):mix(tint,ink,(t-.62)/.38);palette.fill.push(`rgb(${colour.join(',')})`);}}
  }
  const rgba=(colour,alpha)=>`rgba(${colour.join(',')},${alpha})`;
  function draw(ctx,env){
    if(!count)build();colours(env.colors);
    const {width,height,now}=env,t=env.time,dt=Math.min(1,Math.max(0,t-lastTime));lastTime=t;
    const wide=width>=1100,full=env.full===true;
    const cx=width*(!wide?.5:full?.335:.73),cy=height*(!wide?.33:full?.45:.37),s=!wide?Math.min(width*.34,height*.22):full?Math.min(height*.37,width*.205):Math.min(height*.28,width*.17);
    const quiet=full&&wide?1:.6,waiting=env.mode==='waiting',working=env.mode==='working';
    // How lit it is: recent work, fading over a few minutes. No work, no light.
    let recent=0;const waves=[];
    for(const pulse of env.pulses){
      const age=now-pulse.at;if(age>=0)recent+=Math.exp(-age/200000)*(pulse.kind==='note'?1.4:pulse.kind==='tool'?1:.5);
      const fresh=now-pulse.seen;if(fresh>=0&&fresh<3600)waves.push({radius:fresh*.00078,gain:(1-fresh/3600)*(pulse.kind==='note'?1.25:.85),hue:pulse.status==='error'||pulse.status==='denied'?2:pulse.source==='research'?1:0});
    }
    if(waiting){const beat=(now%4200);waves.push({radius:beat*.00062,gain:.7*(1-beat/4200),hue:3});}
    waves.sort((a,b)=>b.gain-a.gain);waves.length=Math.min(waves.length,6);
    const aim=Math.min(1,.16*recent+(working?.3:0));level=env.reduced?aim:level+(aim-level)*Math.min(1,dt*1.4+.02);
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.clearRect(0,0,width,height);
    const halo=ctx.createRadialGradient(cx,cy,0,cx,cy,s*2.6),tint=palette.tints[waiting?3:0];
    halo.addColorStop(0,rgba(tint,(.05+.1*level)*quiet));halo.addColorStop(.45,rgba(tint,(.018+.035*level)*quiet));halo.addColorStop(1,rgba(tint,0));
    ctx.fillStyle=halo;ctx.fillRect(0,0,width,height);
    // One slow turn about a leaning axis.
    const spin=t*.05+.6,lean=.38+.05*Math.sin(t*.021),ca=Math.cos(spin),sa=Math.sin(spin),cl=Math.cos(lean),sl=Math.sin(lean);
    const lx=-.52,ly=.62,lz=-.59,ambient=.05+.07*level,lamp=env.pointer&&full?env.pointer:null,reach=1/(2*(s*.3)**2);
    const counts=new Uint32Array(LEVELS*HUES+1);
    for(let i=0;i<count;i++){
      const kind=KIND[i],x=X[i]*ca-Z[i]*sa,z0=X[i]*sa+Z[i]*ca,y=Y[i]*cl-z0*sl,z=Y[i]*sl+z0*cl;
      const nx=NX[i]*ca-NZ[i]*sa,nz0=NX[i]*sa+NZ[i]*ca,ny=NY[i]*cl-nz0*sl,nz=NY[i]*sl+nz0*cl;
      const f=3.6/(3.6+z),px=cx+x*s*f,py=cy-y*s*f;sx[i]=px;sy[i]=py;sz[i]=f;
      const facing=nx*lx+ny*ly+nz*lz,rim=1-Math.abs(nz);
      let light=kind===3?.02:kind===2?.16+.5*level:ambient+level*(.1*Math.abs(facing)+.36*Math.max(0,facing))+rim*rim*(.04+.06*level),hue=waiting&&kind===2?3:0,best=0;
      for(const wave of waves){const d=R[i]-wave.radius,front=wave.gain*.8*Math.exp(-d*d*150),glow=d<0?wave.gain*.16*Math.exp(d*2.4):0,add=front+glow;light+=add*(kind===3?.8:1);if(add>best){best=add;if(add>.12)hue=wave.hue;}}
      if(lamp){const dx=px-lamp.x,dy=py-lamp.y;light+=.55*Math.exp(-(dx*dx+dy*dy)*reach)*(kind===3?.4:1);}
      light*=(1.12-.42*(z+1.2)/2.4)*quiet;
      const l=light<=0?0:light>=1.25?LEVELS-1:Math.floor(Math.sqrt(light/1.25)*(LEVELS-1)+.5),index=hue*LEVELS+l;bucket[i]=index;counts[index+1]++;
    }
    for(let i=1;i<counts.length;i++)counts[i]+=counts[i-1];
    const cursor=counts.slice(0,-1);for(let i=0;i<count;i++)order[cursor[bucket[i]]++]=i;
    ctx.globalCompositeOperation='lighter';
    const water=cy+s*1.34,mirror=wide&&full&&water<height-20;
    for(let index=0;index<LEVELS*HUES;index++){
      const from=counts[index],to=counts[index+1],l=index%LEVELS;if(from===to||l===0)continue;
      const strength=l/(LEVELS-1),size=l>10?1.3:1.1;
      ctx.fillStyle=palette.fill[index];ctx.globalAlpha=.07+.93*strength**1.5;ctx.beginPath();
      for(let n=from;n<to;n++){const i=order[n],d=size*(.55+.55*sz[i]);ctx.rect(sx[i]-d/2,sy[i]-d/2,d,d);}
      ctx.fill();
      if(l>9){ctx.globalAlpha=.03+.03*(l-9);ctx.beginPath();for(let n=from;n<to;n++){const i=order[n];ctx.rect(sx[i]-2.6,sy[i]-2.6,5.2,5.2);}ctx.fill();}
      // Black water under it keeps a broken copy of whatever light there is.
      if(mirror&&l>2){ctx.globalAlpha=(.02+.2*strength**1.5);ctx.beginPath();for(let n=from;n<to;n+=2){const i=order[n],depth=(water-sy[i])*.5;if(depth<0)continue;const y=water+depth,x=sx[i]+Math.sin(y*.085+t*.7+i)*(1.5+depth*.035);if(y<height)ctx.rect(x-1.6,y,3.2,1);}ctx.fill();}
    }
    const heart=ctx.createRadialGradient(cx,cy,0,cx,cy,s*.42*(1+(working?.05*Math.sin(t*1.7):0)));
    heart.addColorStop(0,rgba(palette.ink,.5));heart.addColorStop(.07,rgba(tint,.4));heart.addColorStop(.3,rgba(tint,.07));heart.addColorStop(1,rgba(tint,0));
    ctx.globalAlpha=(.2+.8*Math.min(1,level+(waiting?.5:0)))*quiet;ctx.fillStyle=heart;ctx.fillRect(cx-s,cy-s,s*2,s*2);
    if(mirror){const line=ctx.createLinearGradient(cx-s*2.4,0,cx+s*2.4,0);line.addColorStop(0,rgba(tint,0));line.addColorStop(.5,rgba(tint,.1+.3*level));line.addColorStop(1,rgba(tint,0));ctx.globalAlpha=1;ctx.fillStyle=line;ctx.fillRect(cx-s*2.4,water,s*4.8,1);}
    ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
  }
  return {draw,points:()=>count,level:()=>level};
})());
