import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {MERIDIAN_DECK_KEYS,MERIDIAN_RENDERED_DECK,gornergratSidereal,mapKeyToDeckCap,meridianBayGeometry,meridianBayType,meridianDeckType,meridianKeydeckGeometry,meridianOrbitLayout} from '../src/meridian-signal.js';

test('gornergratSidereal returns accurate local sidereal time for 7.7833°E',()=>{
  const res=gornergratSidereal(Date.UTC(2026,10,20,3,0,0));
  assert.match(res.text,/^\d\d:\d\d:\d\d$/);
  // Nov 20 03:00 UTC is roughly 07:25-07:38 LST at Gornergrat (+7.78°E)
  assert.ok(res.hours>7.2&&res.hours<7.7,`Expected ~7.5h LST, got ${res.hours}`);
  assert.ok(Math.abs(res.deg-res.hours*15)<1e-6);
});

test('meridianBayGeometry docks on desktop/widescreen and detaches when narrow or cropped',()=>{
  const meter={glass:{x:0.20193,y:0.44439,width:0.59614,height:0.37172}};
  const hd=meridianBayGeometry({frame:{left:0,top:0,width:1920,height:1080},viewport:{left:0,top:0,right:1920,bottom:1080}},meter,{width:1920,height:1080});
  assert.equal(hd.detached,false);
  assert.ok(hd.bay.width>1100&&hd.bay.height>390);
  const narrow=meridianBayGeometry({frame:{left:0,top:0,width:580,height:800},viewport:{left:0,top:0,right:580,bottom:800}},meter,{width:580,height:800});
  assert.equal(narrow.detached,true);
  // The glass's type limit: 4.2% of its height, 12.5-22px (the user's text size applies below it).
  assert.equal(meridianBayType(200),12.5);
  assert.equal(meridianBayType(306),12.9);
  assert.equal(meridianBayType(700),22);
});

test('Meridian 2.4 reads and writes at the Large text size on a 32:9 screen at 175%',()=>{
  // 2.4 film geometry; 2926x823 logical px is a 5120x1440 screen at 175%.
  const meter={glass:{x:0.10187,y:0.16897,width:0.79626,height:0.54688},keyboard:{
    input:{x:0.301253,y:0.774582,width:0.397494,height:0.087866},locks:{},sprite:'keys.webp',
    spriteSize:[1024,508],frameSize:[2560,1440],keys:[['Space',60,20,210,34,1120,1375]]}};
  const fh=823,fw=fh*16/9,fl=(2926-fw)/2,win={width:2926,height:823};
  const geometry={frame:{left:fl,top:0,width:fw,height:fh},viewport:{left:0,top:0,right:2926,bottom:823}};
  const {bay,detached}=meridianBayGeometry(geometry,meter,win);
  assert.equal(detached,false);
  assert.ok(bay.height>=440,`the glass is at least 440px tall (2.3: 322px), got ${bay.height}`);
  const large=16*1.12;   // the Large text size as Hide HUD mode shows it elsewhere
  assert.ok(meridianBayType(bay.height)>=large,'the glass holds the Large text size instead of capping it at 15px');
  const deck=meridianKeydeckGeometry(geometry,meter,win);
  assert.ok(deck.input.height>=60,'the readout window holds more than one line');
  assert.ok(deck.type>=16*1.06,'the readout holds the Large text size');
  const typed=Math.min(16*1.06,deck.type);   // the CSS applies the text size below the limit
  assert.ok((deck.input.height-8)/(typed*1.32)>=2.5,'at least two and a half lines are visible while writing');
  // One-line readouts (2.1-2.3 films) keep their 13-17px range.
  assert.equal(meridianDeckType(34),13);
  assert.equal(meridianDeckType(50),15);
});

test('the docked display applies the user text size below the glass limit instead of a fixed size',()=>{
  const css=fs.readFileSync(new URL('../src/meridian-signal.css',import.meta.url),'utf8');
  const jsx=fs.readFileSync(new URL('../src/MeridianSignal.jsx',import.meta.url),'utf8');
  assert.ok(css.includes('--m-bay-type:min(calc(var(--reading-size,14.5px) * 1.12),var(--m-bay-fit,15px));'));
  assert.ok(css.includes('--m-kd-type:min(calc(var(--reading-size,14.5px) * 1.06),var(--m-kd-fit,15px));'));
  assert.ok(jsx.includes("setProperty('--m-bay-fit'")&&!jsx.includes("setProperty('--m-bay-type'"),'the inline style sets the limit, not the final size');
  assert.ok(!/\.messages\{[^}]*max-width:700px/.test(css),'the message column is no longer fixed at 700px');
});

test('meridianOrbitLayout separates active, R&D, waiting and finished targets onto distinct orbits',()=>{
  const channels=[
    {line:{id:'c1',kind:'chat'},title:'Chat 1',status:'Needs input'},
    {line:{id:'rr',kind:'research'},title:'R&D',status:'Active'},
    {line:{id:'c2',kind:'chat'},title:'Chat 2',status:'Active'},
    {line:{id:'c3',kind:'chat'},title:'Chat 3',status:'Finished'}
  ];
  const lanes=new Map([['c1',0],['rr',1],['c2',2],['c3',3]]);
  const nodes=meridianOrbitLayout(channels,lanes);
  assert.equal(nodes.length,4);
  assert.ok(nodes[0].radius<nodes[1].radius&&nodes[1].radius<nodes[2].radius&&nodes[2].radius<nodes[3].radius);
  assert.equal(nodes[1].isRnd,true);
  // Every pair of target coordinates stays well separated on the scope
  for(let i=0;i<nodes.length;i++){
    for(let j=i+1;j<nodes.length;j++){
      const dist=Math.hypot(nodes[i].x-nodes[j].x,nodes[i].y-nodes[j].y);
      assert.ok(dist>20,`Nodes ${i} and ${j} too close: ${dist}`);
    }
  }
});

test('meridian signal hides chat window in Signal view while keeping Chat and Log docked inside the glass',()=>{
  const css=fs.readFileSync(new URL('../src/meridian-signal.css',import.meta.url),'utf8');
  assert.ok(css.includes('[data-view="signal"]) .chat-scroll{\n  display:none;')||css.includes('[data-view="signal"]) .chat-scroll{\r\n  display:none;'));
  assert.ok(css.includes('.meridian-deck{'));
  assert.ok(css.includes('.meridian-scope-svg{'));
  assert.ok(css.includes('.meridian-cadence-svg{'));
});

test('meridian omits and hides upper-right corner signature text in Hide HUD mode',()=>{
  const jsx=fs.readFileSync(new URL('../src/SceneTheme.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/meridian-signal.css',import.meta.url),'utf8');
  const chrome=fs.readFileSync(new URL('../src/scene-chrome.css',import.meta.url),'utf8');
  assert.ok(jsx.includes('!meridian&&<div className="scene-signature"'), 'SceneTheme should omit .scene-signature for meridian');
  assert.ok(css.includes('.scene-theme[data-layout="meridian"] .scene-signature'), 'meridian-signal.css should hide .scene-signature');
  assert.ok(chrome.includes('[data-scene-chrome="meridian"] .app-frame[data-hud="hidden"] .scene-signature{display:none}'), 'scene-chrome.css should hide .scene-signature');
});

test('meridianKeydeckGeometry aligns cleanly below Console_Plinth on 16:9, 21:9 and 32:9 and detaches on narrow',()=>{
  const meter={glass:{x:0.20193,y:0.44439,width:0.59614,height:0.37172}};
  const hd=meridianKeydeckGeometry({frame:{left:0,top:0,width:1920,height:1080},viewport:{left:0,top:0,right:1920,bottom:1080}},meter,{width:1920,height:1080});
  assert.ok(hd,'Expected keydeck geometry at 1920x1080');
  assert.ok(hd.top>980&&hd.top+hd.height<=1078,'1080p keydeck must sit below plinth and inside viewport');
  assert.ok(hd.input.height>=32&&hd.keyBandH>=20,'1080p keydeck trough and keycap row must stay legible');

  // 32:9 ultrawide (2926x823): 16:9 standard frame centered inside 32:9 wide film
  const fw=823*(16/9),fl=(2926-fw)/2;
  const uw32=meridianKeydeckGeometry({frame:{left:fl,top:0,width:fw,height:823},viewport:{left:0,top:0,right:2926,bottom:823}},meter,{width:2926,height:823});
  assert.ok(uw32,'Expected keydeck geometry at 2926x823');
  assert.ok(uw32.top>745&&uw32.top+uw32.height<=821,'32:9 keydeck must sit cleanly on basalt desk below plinth inlay');
  assert.ok(uw32.input.height>=30&&uw32.keyBandH>=19,'32:9 keydeck trough and keycap row must stay legible');

  const narrow=meridianKeydeckGeometry({frame:{left:0,top:0,width:580,height:800},viewport:{left:0,top:0,right:580,bottom:800}},meter,{width:580,height:800});
  assert.equal(narrow,null,'Narrow detached viewport should not dock basalt keydeck');
});

test('the rendered Command Deck (2.1 film) puts the composer inside its sapphire window and every key lamp on its keycap',()=>{
  const meter={glass:{x:0.17699,y:0.37429,width:0.64602,height:0.39164},keys:{x:0.225,y:0.869,width:0.55,height:0.103,count:8}};
  const inFace=(r,deck)=>r.left>=0&&r.top>=0&&r.left+r.width<=deck.width+0.2&&r.top+r.height<=deck.height+0.2;
  const hd=meridianKeydeckGeometry({frame:{left:0,top:0,width:1920,height:1080},viewport:{left:0,top:0,right:1920,bottom:1080}},meter,{width:1920,height:1080});
  assert.equal(hd.rendered,true);
  assert.deepEqual([hd.left,hd.top,hd.width,hd.height],[432,938.5,1056,111.2],'the overlay is the projected deck face');
  const {input}=hd;
  assert.ok(input.left>hd.left&&input.left+input.width<hd.left+hd.width&&input.top>hd.top&&input.top+input.height<hd.top+hd.height,'composer stays inside the deck face');
  assert.ok(input.height>=46&&input.width>=930,'the 1080p input window is larger than the drawn deck trough (42px)');
  assert.equal(input.bottom,1080-(input.top+input.height));
  assert.ok(hd.type>=13&&hd.type<=17);
  assert.deepEqual(hd.keys.map(key=>key.id),MERIDIAN_DECK_KEYS.map(key=>key.id),'one lamp per keycap, in keyboard order');
  for(const [i,key] of hd.keys.entries()){
    assert.ok(inFace(key,hd),key.id+' lamp stays on the deck face');
    assert.ok(key.top>input.top-hd.top+input.height,key.id+' sits below the input window');
    if(i)assert.ok(key.left>=hd.keys[i-1].left+hd.keys[i-1].width,key.id+' does not overlap its neighbour');
  }
  assert.ok(inFace(hd.led,hd)&&hd.led.left<hd.keys[0].left,'status lens sits left of the keys');
  // Cap widths keep the keyboard proportions the scene build used.
  const unit=MERIDIAN_RENDERED_DECK.keys.find(key=>key.id==='k1').width;
  for(const key of MERIDIAN_DECK_KEYS)assert.ok(Math.abs(MERIDIAN_RENDERED_DECK.keys.find(cap=>cap.id===key.id).width/unit-key.w)<0.02,key.id+' width');

  const fw=823*(16/9),fl=(2926-fw)/2;
  const uw32=meridianKeydeckGeometry({frame:{left:fl,top:0,width:fw,height:823},viewport:{left:0,top:0,right:2926,bottom:823}},meter,{width:2926,height:823});
  assert.equal(uw32.rendered,true);
  assert.ok(uw32.input.height>=34&&uw32.top+uw32.height<=823,'32:9 deck stays whole and typeable');

  const narrow=meridianKeydeckGeometry({frame:{left:0,top:0,width:580,height:800},viewport:{left:0,top:0,right:580,bottom:800}},meter,{width:580,height:800});
  assert.equal(narrow,null,'a detached bay never docks the composer on the rendered deck');
  // Film cropped below the deck: the face is not whole on screen, so the composer stays in its fallback.
  const cropped=meridianKeydeckGeometry({frame:{left:0,top:0,width:1920,height:1080},viewport:{left:0,top:0,right:1920,bottom:1040}},meter,{width:1920,height:1040});
  assert.equal(cropped,null);
});

test('mapKeyToDeckCap maps modifiers, space, backspace, enter and alpha keys onto the 14 sculpted keycaps',()=>{
  const ids=new Set(MERIDIAN_DECK_KEYS.map(k=>k.id));
  assert.equal(ids.size,14);
  assert.equal(mapKeyToDeckCap({code:'Space',key:' '}),'spc');
  assert.equal(mapKeyToDeckCap({code:'Enter',key:'Enter'}),'tx');
  assert.equal(mapKeyToDeckCap({code:'Backspace',key:'Backspace'}),'bs');
  assert.equal(mapKeyToDeckCap({code:'ShiftLeft',key:'Shift'}),'fn');
  assert.equal(mapKeyToDeckCap({code:'KeyF',key:'f'}),'k4');
  assert.equal(mapKeyToDeckCap({code:'KeyJ',key:'j'}),'k7');
  assert.ok(ids.has(mapKeyToDeckCap({code:'',key:'ä'})),'Fallback printable characters map to a valid cap');
});

test('the writing instrument (2.2 film) docks the composer in its readout and puts each key sprite on its key at any film scale',()=>{
  const meter={glass:{x:0.17699,y:0.37429,width:0.64602,height:0.39164},keyboard:{
    input:{x:0.274481,y:0.81838,width:0.451038,height:0.045928},lens:{x:0.2741,y:0.9192,width:0.0073,height:0.0081},
    locks:{CapsLock:{x:0.305,y:0.9204,width:0.0041,height:0.0058}},sprite:'exomina-feature://tmeridian/g/keys.webp',
    spriteSize:[512,396],frameSize:[2560,1440],keys:[['KeyH',10,20,36,30,1300,1330],['Space',60,20,210,34,1120,1375]]}};
  const at=(frame,win,bottom=win.height)=>meridianKeydeckGeometry({frame,viewport:{left:0,top:0,right:win.width,bottom}},meter,win);
  const near=(a,b,msg)=>assert.ok(Math.abs(a-b)<=0.11,`${msg}: ${a} vs ${b}`);
  const hd=at({left:0,top:0,width:1920,height:1080},{width:1920,height:1080});
  assert.equal(hd.keyboard,true);assert.equal(hd.rendered,true);
  const glass={left:0.274481*1920,top:0.81838*1080,width:0.451038*1920,height:0.045928*1080};
  assert.ok(hd.input.left>=glass.left&&hd.input.left+hd.input.width<=glass.left+glass.width+0.5,'composer inside the readout horizontally');
  assert.ok(hd.input.top>=glass.top&&hd.input.top+hd.input.height<=glass.top+glass.height+0.5,'composer inside the readout vertically');
  assert.ok(hd.input.height>=44,'the readout is at least as tall as the 2.1 deck window at 1080p');
  const h=hd.keys.find(k=>k.code==='KeyH');
  near(hd.left+h.left,1300*0.75,'1080p key x');near(hd.top+h.top,1330*0.75,'1080p key y');
  assert.deepEqual([h.width,h.height,h.sx,h.sy],[27,22.5,7.5,15]);
  assert.deepEqual([hd.sprite.width,hd.sprite.height],[384,297]);
  assert.equal(hd.sprite.url,'exomina-feature://tmeridian/g/keys.webp');
  assert.deepEqual(hd.locks.map(l=>l.name),['CapsLock']);
  assert.ok(hd.lens&&hd.lens.width>0);
  // 32:9: the standard frame is the centred core of the wide film, scaled by its height.
  const fh=823,fw=fh*16/9,fl=(2926-fw)/2,uw=at({left:fl,top:0,width:fw,height:fh},{width:2926,height:823});
  const s=fh/1440,u=uw.keys.find(k=>k.code==='Space');
  near(uw.left+u.left,fl+1120*s,'32:9 space x');near(uw.top+u.top,1375*s,'32:9 space y');near(u.width,210*s,'32:9 space width');
  assert.equal(at({left:0,top:0,width:1920,height:1080},{width:1920,height:1040},1040),null,'a cropped instrument falls back');
  assert.equal(at({left:0,top:0,width:580,height:800},{width:580,height:800}),null,'a detached bay never docks the composer');
});
