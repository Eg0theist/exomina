import test from 'node:test';
import assert from 'node:assert/strict';
import {themeMediaResponse,validateThemeMedia} from '../desktop/theme-media.mjs';
import {validateThemePackageSizes,THEME_VIDEO_LIMIT,validateLiveTheme,liveThemeEntry,LIVE_THEME_PENDING} from '../desktop/live-themes.mjs';
import {bindSceneVideo,sceneVideoFrame} from '../src/scene-video.js';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';

const generation='01234567-89ab-cdef-0123-456789abcdef',video={file:'film/street.mp4',poster:'still.webp'};
const bytes=Buffer.concat([Buffer.from([0,0,0,20]),Buffer.from('ftypisom1234567890')]),poster=Buffer.from('RIFF0000WEBP1234567890');
function fixture(){
 const record={enabled:true,generation,manifest:{theme:{video}}};const files=new Map([[video.file,bytes],[video.poster,poster],['secret.txt',Buffer.from('not media')]]);
 let before=()=>{};const packages={record:()=>record,packageFiles:async()=>{await before();return {generation,files};}};
 const req=(name=video.file,options={})=>new Request(`exomina-feature://tcold-avenue/${generation}/${name}`,options);
 return {record,packages,req,files,during:fn=>{before=fn;}};
}
test('theme video is optional, strictly local, and requires its reduced-motion poster',()=>{
 const base={scene:'scene.js',colors:LIVE_THEME_PENDING.colors};
 assert.equal(validateLiveTheme(base).video,undefined);
 assert.deepEqual(validateLiveTheme({...base,video}).video,video);
 for(const bad of [{file:'https://x/street.mp4',poster:'still.webp'},{file:'../x.mp4',poster:'still.webp'},{file:'/x.mp4',poster:'still.webp'},{file:'film\\x.mp4',poster:'still.webp'},{file:'x.mp4?x',poster:'still.webp'},{file:'x.mp4'},{file:'x.mp4',poster:'a.svg'},{...video,audio:true}])assert.throws(()=>validateLiveTheme({...base,video:bad}));
 const entry=liveThemeEntry({id:'cold-avenue',generation,theme:validateLiveTheme({...base,video})});assert.equal(entry.video.src,`exomina-feature://tcold-avenue/${generation}/film/street.mp4`);
 validateThemeMedia(video,new Map([[video.file,bytes],[video.poster,poster]]));
 assert.throws(()=>validateThemeMedia(video,new Map([[video.file,Buffer.from('<script>')],[video.poster,poster]])),/container/);
});
test('media serving binds exact enabled generation and declared files, including disable during verification',async()=>{
 const f=fixture();assert.equal((await themeMediaResponse(f.packages,f.req())).status,200);
 assert.equal((await themeMediaResponse(f.packages,f.req('secret.txt'))).status,404);
 assert.equal((await themeMediaResponse(f.packages,new Request(f.req().url.replace(generation,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')))).status,404);
 assert.equal((await themeMediaResponse(f.packages,f.req(video.file,{method:'POST'}))).status,404);
 f.during(()=>{f.record.enabled=false;});assert.equal((await themeMediaResponse(f.packages,f.req())).status,404);
});
test('video ranges support Chromium seeking, HEAD, suffixes and reject invalid or multiple ranges',async()=>{
 const f=fixture(),serve=range=>themeMediaResponse(f.packages,f.req(video.file,{headers:{range}}));
 const r=await serve('bytes=4-7');assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),`bytes 4-7/${bytes.length}`);assert.equal(await r.text(),'ftyp');
 const suffix=await serve('bytes=-4');assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),bytes.subarray(-4));
 const head=await themeMediaResponse(f.packages,f.req(video.file,{method:'HEAD'}));assert.equal((await head.arrayBuffer()).byteLength,0);assert.equal(Number(head.headers.get('content-length')),bytes.length);
 for(const bad of ['bytes=9999-','bytes=7-4','bytes=0-2,4-6','bytes=-0','bytes=-','anything'])assert.equal((await serve(bad)).status,416,bad);
});
test('playback pauses in reduced motion and when hidden, resumes muted and stops on teardown',async()=>{
 let plays=0,pauses=0;const v={play(){plays++;return Promise.resolve();},pause(){pauses++;}};
 bindSceneVideo(v,{reduced:true});assert.equal(plays,0);bindSceneVideo(v,{visible:false});assert.equal(plays,0);
 const stop=bindSceneVideo(v,{});assert.equal(plays,1);assert.equal(v.muted,true);assert.equal(v.loop,true);stop();assert.equal(pauses,3);
 const errors=[];bindSceneVideo({...v,play:()=>Promise.reject(Error('bad codec'))},{onProblem:text=>errors.push(text)});await Promise.resolve();assert.match(errors[0],/still image/);
});
test('landscape and portrait video framing registers the optical centre with Signal and covers every edge',()=>{
 for(const [w,h] of [[1920,1080],[820,1000],[3840,1080]]){const f=sceneVideoFrame(w,h);assert.ok(f.left<=0&&f.top<=0&&f.left+f.width>=w&&f.top+f.height>=h);assert.equal(f.left+f.width/2,w*(w/h<1.05?.5:.63));assert.equal(f.top+f.height/2,h*(w/h<1.05?.36:.5));}
});
test('directory video preview captures bytes and publishes only after activation, preserving media on reopen',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'exomina-theme-film-'));
 try{
  const pkg=path.join(root,'input');await mkdir(path.join(pkg,'film'),{recursive:true});
  const manifest={id:'film',name:'Film',description:'Synthetic media package.',version:'1.0.0',apiVersion:1,theme:{scene:'scene.js',colors:LIVE_THEME_PENDING.colors,video}};
  await writeFile(path.join(pkg,'exomina-feature.json'),JSON.stringify(manifest),'utf8');await writeFile(path.join(pkg,'scene.js'),'defineScene({draw(){}});','utf8');
  const large=Buffer.alloc(9*1024*1024);bytes.copy(large);await writeFile(path.join(pkg,video.file),large);await writeFile(path.join(pkg,video.poster),poster);
  const options={root:path.join(root,'features'),approve:async()=>true,getServers:()=>[],saveServers:async()=>{},external:{disconnect:async()=>{}}};
  const manager=await new FeaturePackages(options).init(),preview=await manager.preview(pkg,'chat');assert.equal((await manager.themes()).length,0);
  await manager.activate(preview.previewId,'chat');const entry=(await manager.themes())[0];assert.match(entry.video.src,/exomina-feature:\/\/tfilm\//);
  assert.equal((await manager.view())[0].shareable,false);await assert.rejects(()=>manager.exportPortable('film'),/text-only/);
  const reopened=await new FeaturePackages(options).init();assert.equal((await reopened.themes())[0].video.src,entry.video.src);
  await manager.change('film','disable','chat');assert.equal((await themeMediaResponse(manager,new Request(entry.video.src))).status,404);
  await writeFile(path.join(pkg,'oversize.bin'),large);await assert.rejects(()=>manager.preview(pkg,'chat'),/size|8 MiB|limit/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('declared media and package size boundaries use size-only inventories',()=>{
 const mib=1024*1024,video={file:'film.mp4',poster:'still.webp'},f=(name,size)=>({name,size:size*mib});
 assert.equal(THEME_VIDEO_LIMIT,96*mib);
 const limit=[f('film.mp4',96),f('still.webp',8),f('other',8)];
 assert.doesNotThrow(()=>validateThemePackageSizes(limit,video));
 assert.throws(()=>validateThemePackageSizes([...limit,{name:'extra',size:1}],video));
 assert.throws(()=>validateThemePackageSizes([f('film.mp4',96+1/mib)],video));
 assert.throws(()=>validateThemePackageSizes([f('still.webp',8+1/mib)],video));
 const regular=Array.from({length:4},(_,i)=>f(String(i),8));
 assert.doesNotThrow(()=>validateThemePackageSizes(regular));
 assert.throws(()=>validateThemePackageSizes([...regular,{name:'extra',size:1}]));
 assert.throws(()=>validateThemePackageSizes([f('undeclared.mp4',9)],video));
});

test('media validator accepts 96 MiB and rejects one byte beyond without large allocation',()=>{
 const synthetic=Buffer.from(bytes);
 Object.defineProperty(synthetic,'length',{value:96*1024*1024,configurable:true});
 assert.doesNotThrow(()=>validateThemeMedia(video,new Map([[video.file,synthetic],[video.poster,poster]])));
 Object.defineProperty(synthetic,'length',{value:96*1024*1024+1});
 assert.throws(()=>validateThemeMedia(video,new Map([[video.file,synthetic],[video.poster,poster]])),/size limit/);
});

test('registered cover frames project glass from aligned video coordinates', async () => {
  const {coverFrame, projectRect} = await import('../src/scene-video.js');
  for (const alignment of [0, .5, 1]) {
    for (const [W,H,width,height] of [[800,600,1200,600],[1200,400,1200,600],[1200,600,1200,600]]) {
      const frame = coverFrame({W,H,aspect:2,ax:alignment,ay:alignment});
      const left = (W-width)*alignment, top = (H-height)*alignment;
      assert.deepEqual(frame, {left,top,width,height});
      assert.deepEqual(projectRect(frame,{x:.25,y:.5,width:.5,height:.25}),
        {left:left+width*.25,top:top+height*.5,width:width*.5,height:height*.25});
    }
  }
});

test('unaligned themes retain the optical frame exactly',async()=>{
  const {mediaFrame,sceneVideoFrame}=await import('../src/scene-video.js');
  for(const [w,h] of [[900,1200],[2000,900]])for(const centered of [true,false])
    assert.equal(JSON.stringify(mediaFrame(w,h,1.7,centered)),JSON.stringify(sceneVideoFrame(w,h,1.7,centered)));
});

const GLASS = {x: 0.27084, y: 0.55704, width: 0.45832, height: 0.21057};
const inside = (rect, W, H) => rect.left >= -0.01 && rect.top >= -0.01 && rect.left + rect.width <= W + 0.01 && rect.top + rect.height <= H + 0.01;
const fills = (frame, W, H) => frame.left <= 0.01 && frame.top <= 0.01 && frame.left + frame.width >= W - 0.01 && frame.top + frame.height >= H - 0.01;

test('an aligned film always fills the window and keeps its glass in view', async () => {
  const {mediaFrame, projectRect} = await import('../src/scene-video.js');
  const pos = {x: 0.5, y: 0.5};
  // Ultrawide (5120x1440 at 175% -> 2926x823, and 21:9), ordinary, and tall windows.
  for (const [W, H] of [[2926, 823], [1966, 823], [1920, 1080], [1490, 829], [1920, 1008], [900, 1200]]) {
    const frame = mediaFrame(W, H, 16 / 9, true, pos, GLASS);
    assert.ok(fills(frame, W, H), `no bars at ${W}x${H}: ${JSON.stringify(frame)}`);
    assert.ok(Math.abs(frame.width / frame.height - 16 / 9) < 1e-9, 'the film is never stretched');
    if (W > H) assert.ok(inside(projectRect(frame, GLASS), W, H), `glass in view at ${W}x${H}`);
  }
  // Without a focus the crop stays where the position puts it, and a film that already shows its glass is not moved.
  assert.deepEqual(mediaFrame(2926, 823, 16 / 9, true, pos), {left: 0, top: (823 - 2926 * 9 / 16) / 2, width: 2926, height: 2926 * 9 / 16});
  assert.deepEqual(mediaFrame(1920, 1080, 16 / 9, true, pos, GLASS), mediaFrame(1920, 1080, 16 / 9, true, pos));
  // Centred cover on 32:9 would push this glass below the window: the old fault.
  assert.equal(inside(projectRect(mediaFrame(2926, 823, 16 / 9, true, pos), GLASS), 2926, 823), false);
});

test('a wide film fills ultrawide windows uncropped and keeps standard-film coordinates', async () => {
  const {wideFilmFrame, wantsWideFilm, projectRect, mediaFrame} = await import('../src/scene-video.js');
  for (const [W, H, wide] of [[2926, 823, true], [1966, 823, true], [2560, 1080, true], [1920, 1080, false], [1920, 1008, false], [1490, 829, false], [900, 1200, false]])
    assert.equal(wantsWideFilm(W, H, 16 / 9), wide, `${W}x${H}`);
  for (const [W, H] of [[2926, 823], [1966, 823], [2560, 1080], [3840, 1080]]) {
    const {film, frame} = wideFilmFrame({W, H, aspect: 16 / 9, wideAspect: 32 / 9, focus: GLASS});
    assert.ok(fills(film, W, H), `no bars at ${W}x${H}: ${JSON.stringify(film)}`);
    assert.ok(Math.abs(film.height - H) < 1.5 && Math.abs(film.top) < 1, `full height, no vertical crop at ${W}x${H}: ${JSON.stringify(film)}`);
    assert.ok(Math.abs(frame.height - film.height) < 1e-9 && Math.abs(frame.width - frame.height * 16 / 9) < 1e-6);
    assert.ok(Math.abs(frame.left + frame.width / 2 - (film.left + film.width / 2)) < 1e-6, 'the standard film sits in the middle of the wide one');
    const bay = projectRect(frame, GLASS);
    assert.ok(inside(bay, W, H) && bay.width >= 480 && bay.height >= 130, `glass docked at ${W}x${H}: ${JSON.stringify(bay)}`);
    // The glass is exactly as large as on a 16:9 window of the same height.
    const same = projectRect(mediaFrame(H * 16 / 9, H, 16 / 9, true, {x: .5, y: .5}), GLASS);
    assert.ok(Math.abs(bay.width - same.width) < 2 && Math.abs(bay.top - same.top) < 2);
  }
});

test('a theme may declare a wide film, which is validated, sized and served like its film', async () => {
  const base = {scene: 'scene.js', colors: LIVE_THEME_PENDING.colors};
  const wide = {file: 'film/street-wide.mp4', poster: 'still-wide.webp'};
  const theme = validateLiveTheme({...base, video: {...video, position: {x: .5, y: .5}, wide}});
  assert.deepEqual(theme.video.wide, wide);
  assert.throws(() => validateLiveTheme({...base, video: {...video, wide}}), /wide film needs a video position/);
  assert.throws(() => validateLiveTheme({...base, video: {...video, position: {x: .5, y: .5}, wide: {file: video.file, poster: 'still-wide.webp'}}}), /wide film needs its own/);
  assert.throws(() => validateLiveTheme({...base, video: {...video, position: {x: .5, y: .5}, wide: {...wide, aspect: 3}}}), /wide film needs its own/);
  const entry = liveThemeEntry({id: 'cold-avenue', name: 'Cold', description: '', generation, theme, sceneSource: ''});
  assert.equal(entry.video.wide.src, `exomina-feature://tcold-avenue/${generation}/film/street-wide.mp4`);
  assert.equal(entry.video.wide.poster, `exomina-feature://tcold-avenue/${generation}/still-wide.webp`);
  const big = 9 * 1024 * 1024;
  validateThemePackageSizes([{name: video.file, size: big}, {name: wide.file, size: big}, {name: video.poster, size: 10}, {name: wide.poster, size: 10}], theme.video);
  assert.throws(() => validateThemePackageSizes([{name: video.file, size: big}, {name: 'film/other.mp4', size: big}], theme.video), /Only declared theme video/);
  validateThemeMedia(theme.video, new Map([[video.file, bytes], [video.poster, poster], [wide.file, bytes], [wide.poster, poster]]));
  assert.throws(() => validateThemeMedia(theme.video, new Map([[video.file, bytes], [video.poster, poster], [wide.poster, poster]])), /missing/);
  const f = fixture();
  f.record.manifest.theme.video = theme.video; f.files.set(wide.file, bytes); f.files.set(wide.poster, poster);
  assert.equal((await themeMediaResponse(f.packages, f.req(wide.file))).status, 200);
  assert.equal((await themeMediaResponse(f.packages, f.req(wide.poster))).status, 200);
  assert.equal((await themeMediaResponse(f.packages, f.req('secret.txt'))).status, 404);
});

test('a Meridian key sprite is served only when its theme declares it, and must be a real image',async()=>{
  const sprite=Buffer.from('RIFF0000WEBPVP8L1234567890');
  const f=fixture();
  f.files.set('keys.webp',sprite);
  assert.equal((await themeMediaResponse(f.packages,f.req('keys.webp'))).status,404,'an undeclared image stays private');
  f.record.manifest.theme.meter={glass:{x:.1,y:.1,width:.5,height:.5},keyboard:{sprite:'keys.webp'}};
  const res=await themeMediaResponse(f.packages,f.req('keys.webp'));
  assert.equal(res.status,200);
  assert.equal(res.headers.get('content-type'),'image/webp');
  assert.equal((await themeMediaResponse(f.packages,f.req('secret.txt'))).status,404);
  validateThemeMedia(video,new Map([[video.file,bytes],[video.poster,poster],['keys.webp',sprite]]),['keys.webp']);
  assert.throws(()=>validateThemeMedia(video,new Map([[video.file,bytes],[video.poster,poster],['keys.webp',Buffer.from('<svg/>')]]),['keys.webp']),/container/);
  assert.throws(()=>validateThemeMedia(video,new Map([[video.file,bytes],[video.poster,poster]]),['keys.webp']),/missing/);
});
