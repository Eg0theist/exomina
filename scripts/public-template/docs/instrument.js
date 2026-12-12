// The audio buffer is also the export master. One sixteen-step phrase per loop.
(()=>{
'use strict'
const $=s=>document.querySelector(s), de=document.documentElement.lang==='de'
const canvas=$('#ocean'), ctx=canvas.getContext('2d'), play=$('#play'), mix=$('#mix')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const {sin,cos,exp,abs,PI}=Math
const scenes=[
 ['Afterglow',146.83,[0,7,12,16,19,16,14,7,5,12,16,19,24,19,16,12]],
 ['Blue Hour',110,[0,12,15,19,22,15,10,7,8,15,19,22,27,19,15,10]],
 ['Solstice',174.61,[0,7,11,14,16,23,19,11,9,16,21,24,19,16,12,7]]
]
const rate=32000
let scene=0, audio, source, started, timer, samples, running=false, visible=true, frame=0
let energy=0, tick=0
function synth(){
 const [,base,steps]=scenes[scene], beat=30/Number($('#speed').value), delay=Number($('#echo').value)/100
 const s=new Float32Array(Math.round(16*beat*rate))
 // Wrap the tails of the struck partials and the delayed notes over the loop boundary.
 steps.forEach((note,n)=>{
  const w=2*PI*base*2**(note/12), offset=Math.round(n*beat*rate)
  for(let i=0;i<rate*2.7;i++){
   const t=i/rate, a=(1-exp(-t*95))*exp(-t*3.1)
   const v=(sin(w*t)+.26*sin(w*2.003*t)+.14*sin(w*3*t)*exp(-t*7))*a*(n%4?.16:.23)
   s[(i+offset)%s.length]+=v
   if(n%4===0)s[(i+offset)%s.length]+=.23*sin(w*t/2)*(1-exp(-t*18))*exp(-t*2.4)
  }
 })
 for(let j=0;j<3;j++){
  const d=Math.round((j+1)*1.5*beat*rate)
  for(let i=0;i<s.length;i++)s[i]+=.45*delay**(j+1)*s[(i+s.length-d)%s.length]
 }
 return s
}
function download(){
 const data=samples||synth(), b=new ArrayBuffer(44+data.length*2), dv=new DataView(b)
 const word=(p,v)=>dv.setUint16(p,v,true), long=(p,v)=>dv.setUint32(p,v,true)
 const str=(i,s)=>[...s].forEach((ch,j)=>dv.setUint8(i+j,ch.charCodeAt(0)))
 str(0,'RIFF');long(4,b.byteLength-8);str(8,'WAVEfmt ');long(16,16);word(20,1);word(22,1)
 long(24,rate);long(28,rate*2);word(32,2);word(34,16);str(36,'data');long(40,data.length*2)
 data.forEach((v,i)=>dv.setInt16(44+2*i,Math.max(-1,Math.min(v,1))*32767,true))
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([b],{type:'audio/wav'}));a.download=scenes[scene][0]+'.wav'
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
function render(){
 const w=canvas.width,h=canvas.height, narrow=innerWidth<=760
 // Project successive strips of a displaced water surface from the horizon towards the camera.
 const scale=narrow?1.667:1, left=narrow?.667:0
 const {width}=canvas.getBoundingClientRect()
 const x0=narrow?.399:0, sun=(.744*scale-left)*w, y0=h*.409
 ctx.clearRect(0,0,w,h)
 const norm=w*scale/1440
 ctx.lineWidth=Math.max(.7,norm*.8)
 for(let j=0;j<3;j++){
  ctx.beginPath();ctx.strokeStyle=['#ffe9d855','#ffe9d825','#bbbcff35'][j]
  ctx.arc(sun,y0,h*[.113,.121,.248][j],0,PI*2);ctx.stroke()
 }
 let seed=814
 const rand=()=>{seed=seed*16807%2147483647;return seed/2147483647}
 const colors=[['#314fea','#63c7ff','#c79aff','#ffc295','#a578ff','#4c7eff'],['#355be8','#69f2ff','#358cff','#ffe9d0','#54c7ff','#6860ff'],['#6d43df','#fa8dfe','#ee61c7','#ffe597','#fe946e','#954fff']][scene]
 const grad=ctx.createLinearGradient(-left*w,0,w,0)
 ;[0,.448,.62,.744,.815,1].forEach((n,j)=>grad.addColorStop(n,colors[j]))
 const rows=running?90:135, cols=Math.min(560,Math.round(width*.48))
 const t=tick*.7+scene*1.6, gain=.8+Number($('#echo').value)*.004+energy*.32
 const points=[]
 for(let k=0;k<=rows;k++){
  const z=k/rows, depth=1/(1.57-z), band=exp(-((z-.48)**2)*14)
  const strip=new Path2D()
  let prev
  for(let i=0;i<=cols;i++){
   const u=x0+(1-x0)*i/cols, x=(u*scale-left)*w, dx=u-.744
   const a=dx/depth, phase=a*17+z*6-t
   const ridge=sin(phase)+.46*sin(phase*1.81+z*5+t*.64)+.22*cos(a*44-z*11-t)
   const chop=sin(a*78+z*14+t)*.007+sin(a*154+z*24-t*.81)*.002
   const height=(.022+band*.081)*ridge+chop+.088*band
   const y=h*(.559+.48*z*depth-height*gain*(1-.66*exp(-dx*dx*100))-.165*band*exp(-((dx-.215)**2)*85))
   if(i===0)strip.moveTo(x,y)
   else strip.lineTo(x,y)
   if(prev!==undefined&&rand()<.22){
    const l=rand(), sparkle=rand()**5
    points.push(x-l*w/cols,(y*(1-l)+prev*l)+(rand()-.5)*h*(.015+.06*sparkle),sparkle,dx)
   }
   prev=y
  }
  ctx.globalAlpha=.21
  ctx.fillStyle='#070921'
  const fill=new Path2D(strip);fill.lineTo(w,h*1.3);fill.lineTo(0,h*1.3);fill.closePath();ctx.fill(fill)
  ctx.globalAlpha=.28+band*.45
  ctx.strokeStyle=grad
  ctx.stroke(strip)
  if(k%6===0){
   ctx.globalAlpha=.065;ctx.lineWidth=9*norm;ctx.stroke(strip);ctx.lineWidth=Math.max(.7,norm*.8)
  }
 }
 ctx.globalCompositeOperation='lighter'
 for(let i=0;i<points.length;i+=4){
  const [x,y,s,d]=[points[i],points[i+1],points[i+2],points[i+3]]
  const gold=abs(d)<.09*rand()||rand()<.055
  ctx.globalAlpha=.22+s*.77
  ctx.fillStyle=gold?'#ffac54':s>.6?'#aaaaff':'#5d6bff'
  const size=Math.max(.75,(.8+s*1.9)*norm)
  ctx.fillRect(x,y,size,size)
  if(s>.89){ctx.globalAlpha=.09;ctx.fillRect(x-size,y-size,size*3,size*3)}
 }
 ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over'
}
function resize(){
 const dpi=Math.min(devicePixelRatio,2,2050/canvas.clientWidth)
 canvas.width=Math.round(canvas.clientWidth*dpi);canvas.height=Math.round(canvas.clientHeight*dpi)
 render()
}
const bars=Array.from({length:25},(_,i)=>{
 const b=document.createElement('i');$('.wave').append(b);b.style.height=5+abs(sin(i*.81)*sin(i*.15))*26+'px';return b
})
function animate(now){
 if(!running||!visible||reduced.matches)return
 if(now-frame>40){
  frame=now;tick=audio.currentTime-started
  const p=Math.floor(tick*rate)
  energy=0
  bars.forEach((b,j)=>{
   const a=abs(samples[(p+j*17)%samples.length])
   b.style.height=Math.min(32,4+95*a)+'px';energy+=a/5
  })
  render()
 }
 timer=requestAnimationFrame(animate)
}
function refresh(){
 cancelAnimationFrame(timer)
 if(running&&visible&&!reduced.matches)timer=requestAnimationFrame(animate)
 else render()
}
function transport(on){
 if(source){source.stop();source.disconnect();source=null}
 running=on
 play.setAttribute('aria-pressed',String(on))
 if(on){
  audio??=new AudioContext()
  audio.resume()
  samples??=synth()
  const b=audio.createBuffer(1,samples.length,rate);b.copyToChannel(samples,0)
  source=audio.createBufferSource();source.buffer=b;source.loop=true;source.connect(audio.destination)
  started=audio.currentTime;source.start()
 }
 play.setAttribute('aria-label',on?(de?'Stopp':'Stop'):(de?'Abspielen':'Play'))
 play.querySelector('path').setAttribute('d',on?'M4 4h12v12H4Z':'M5 2.8v14.4L17 10Z')
 tick=energy=0;refresh()
}
function values(){
 $('#bpm').textContent=$('#speed').value+' BPM'
 $('#depth').textContent=$('#echo').value+'%'
 samples=null
}
play.onclick=()=>transport(!running)
$('#next').onclick=()=>{
 scene=(scene+1)%3;$('#track').textContent='0'+(scene+1)+' · '+scenes[scene][0]
 values();transport(running)
}
for(const input of [$('#speed'),$('#echo')]){
 input.oninput=values;input.onchange=()=>transport(running)
}
$('#wav').onclick=download
const panel=$('#studio')
function toggle(on){panel.hidden=!on;mix.setAttribute('aria-expanded',String(on))}
mix.onclick=()=>toggle(panel.hidden)
$('#replay').onclick=()=>{toggle(true);mix.focus({preventScroll:true})}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){toggle(false);mix.focus()}})
document.addEventListener('click',e=>{if(!e.target.closest('#sound,#replay'))toggle(false)})
new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(!visible&&running)transport(false);else refresh()}).observe(canvas)
window.addEventListener('pagehide',()=>transport(false))
reduced.addEventListener('change',refresh)
new ResizeObserver(resize).observe(canvas)
values();$('#sound').hidden=false
})()