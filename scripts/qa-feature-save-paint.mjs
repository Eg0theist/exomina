// QA-only paint-current evidence. A marker is not OCR or proof of every glyph.
import assert from 'node:assert/strict';

export const savePaintLayout=Object.freeze({width:200,height:32,columns:48,rows:6,cell:4,border:4});
export function featureSavePaintCode(token,documentId,generation){
 assert.match(token,/^[a-f0-9]{32}$/,'Paint evidence needs a current mount token');
 assert.match(documentId,/^[a-f0-9]{32}$/,'Paint evidence needs a current document identity');
 assert.ok(Number.isInteger(generation)&&generation>=0&&generation<=0xffffffff,'Invalid save generation');
 return token+documentId+generation.toString(16).padStart(8,'0');
}
export function featureSavePaintPoints(code){
 assert.match(code,/^[a-f0-9]{72}$/,'Invalid paint code');
 const points=[[2,2],[198,2],[2,30],[198,30]].map(([x,y])=>({x,y,gray:128}));
 const bits=[...code].flatMap(hex=>[3,2,1,0].map(shift=>(parseInt(hex,16)>>shift)&1));
 for(let i=0;i<bits.length;i++)points.push({x:6+(i%48)*4,y:6+Math.floor(i/48)*4,gray:bits[i]?224:32});
 return points;
}
export function checkFeatureSaveView(view,expected){
 assert.equal(view.documentId,expected.documentId,'Paint evidence document changed');
 assert.equal(view.token,expected.token,'Paint evidence mount changed');
 assert.equal(view.saves,expected.saves,'Paint evidence save generation changed');
 assert.equal(view.value,expected.value,'Paint evidence input differs');
 assert.equal(view.status,'Saved '+expected.value,'Paint evidence lacks current acknowledgment');
 assert.equal(view.readback,JSON.stringify(expected.value),'Paint evidence lacks current readback');
 assert.equal(view.paintCode,featureSavePaintCode(expected.token,expected.documentId,expected.saves),'Paint evidence marker is not current');
 return true;
}
export function checkFeatureSavePixels(capture,code){
 const {width,height,viewport,rect,samples}=capture;
 assert.ok(Number.isInteger(width)&&width>0&&Number.isInteger(height)&&height>0,'Empty captured image');
 assert.ok(viewport&&[viewport.width,viewport.height].every(n=>Number.isFinite(n)&&n>0),'Invalid capture viewport');
 assert.ok(rect&&[rect.x,rect.y,rect.width,rect.height].every(Number.isFinite),'Invalid marker geometry');
 assert.ok(rect.width>0&&rect.height>0&&rect.x>=0&&rect.y>=0&&rect.x+rect.width<=viewport.width&&rect.y+rect.height<=viewport.height,'Paint marker is clipped');
 assert.ok(Math.abs(rect.width/rect.height-savePaintLayout.width/savePaintLayout.height)<0.02,'Paint marker is distorted');
 const points=featureSavePaintPoints(code);
 assert.equal(samples?.length,points.length,'Missing marker pixels');
 for(let i=0;i<points.length;i++){
  const sample=samples[i];
  assert.ok(Array.isArray(sample)&&sample.length===4&&sample.every(n=>Number.isInteger(n)&&n>=0&&n<=255),'Invalid marker pixel');
  // NativeImage bitmap channel order is platform dependent. All marker colors
  // are opaque grayscale: three equal color bytes and one full alpha byte.
  const ordered=[...sample].sort((a,b)=>a-b),gray=points[i].gray;
  assert.ok(ordered.slice(0,3).every(n=>Math.abs(n-gray)<=3)&&ordered[3]===255,'Captured marker is stale or unreadable at cell '+i);
 }
 return true;
}
export async function waitForFeatureSavePaint({expected,observe,capture,timeout=5000,interval=20}){
 assert.ok(Number.isFinite(timeout)&&timeout>=0&&Number.isFinite(interval)&&interval>=0,'Invalid paint deadline');
 const started=performance.now();let attempts=0,lastMismatch;
 const step=async(work,label)=>{
  let timer;
  try{return await Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{timer=setTimeout(()=>{
   const error=Error('Feature save paint '+label+' exceeded deadline');
   error.paintObservation={attempts,elapsedMs:performance.now()-started,lastMismatch};reject(error);
  },Math.max(0,timeout-(performance.now()-started)));})]);}
  finally{clearTimeout(timer);}
 };
 while(true){
  const before=await step(observe,'observation');checkFeatureSaveView(before,expected);
  const image=await step(()=>capture(before),'capture');attempts++;
  const after=await step(observe,'observation');checkFeatureSaveView(after,expected);
  assert.deepEqual(after.rect,before.rect,'Paint marker moved during capture');
  assert.deepEqual(after.viewport,before.viewport,'Paint viewport changed during capture');
  assert.deepEqual(image.rect,before.rect,'Captured marker geometry differs');
  assert.deepEqual(image.viewport,before.viewport,'Captured viewport differs');
  let current=false;
  try{checkFeatureSavePixels(image,featureSavePaintCode(expected.token,expected.documentId,expected.saves));current=true;}
  catch(error){lastMismatch=error.message;}
  if(current)return {image,receipt:{passed:true,attempts,elapsedMs:performance.now()-started,documentId:expected.documentId,token:expected.token,generation:expected.saves,status:after.status,readback:after.readback,samples:image.samples.length,scope:'Current in-frame marker pixels and exact DOM/storage receipts; text glyphs require visual inspection.'}};
  if(performance.now()-started>=timeout){
   const error=Error('Feature save paint timed out after '+attempts+' captures: '+lastMismatch);
   error.paintObservation={attempts,elapsedMs:performance.now()-started,lastMismatch};throw error;
  }
  await new Promise(resolve=>setTimeout(resolve,Math.min(interval,Math.max(0,timeout-(performance.now()-started)))));
 }
}
