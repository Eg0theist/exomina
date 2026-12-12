import test from 'node:test';
import assert from 'node:assert/strict';
import {featureSavePaintCode,featureSavePaintPoints,checkFeatureSaveView,checkFeatureSavePixels,waitForFeatureSavePaint} from '../scripts/qa-feature-save-paint.mjs';

const token='0123456789abcdef0123456789abcdef';
const documentId='abcdef0123456789abcdef0123456789',currentCode=token+documentId+'00000001';
const expected=()=>({documentId,token,saves:1,value:'new acknowledged text'});
const view=()=>({...expected(),status:'Saved new acknowledged text',readback:'"new acknowledged text"',paintCode:currentCode,rect:{x:30,y:40,width:200,height:32},viewport:{width:800,height:600}});
const capture=(code=currentCode)=>({width:1000,height:750,rect:view().rect,viewport:view().viewport,samples:featureSavePaintPoints(code).map(({gray})=>[gray,gray,gray,255])});

test('paint code preserves the whole mount and exact unsigned save generation',()=>{
 assert.equal(featureSavePaintCode(token,documentId,1),currentCode);
 assert.equal(featureSavePaintCode(token,documentId,0xffffffff),token+documentId+'ffffffff');
 assert.notEqual(featureSavePaintCode(token,documentId,1),featureSavePaintCode('f'.repeat(32),documentId,1));
 for(const generation of [-1,1.5,NaN,0x100000000])assert.throws(()=>featureSavePaintCode(token,documentId,generation));
 assert.throws(()=>featureSavePaintCode('bad',documentId,1));
 assert.throws(()=>featureSavePaintCode(token,'bad',1));
});
test('marker layout contains guards and all 288 bits in high-to-low order',()=>{
 const points=featureSavePaintPoints('0'.repeat(64)+'00000001');
 assert.equal(points.length,292);
 assert.deepEqual(points.slice(0,4),[{x:2,y:2,gray:128},{x:198,y:2,gray:128},{x:2,y:30,gray:128},{x:198,y:30,gray:128}]);
 assert.deepEqual(points[4],{x:6,y:6,gray:32});
 assert.deepEqual(points.at(-1),{x:194,y:26,gray:224});
 assert.ok(points.slice(4,-1).every(p=>p.gray===32));
 assert.throws(()=>featureSavePaintPoints('bad'));
});
test('current exact acknowledgment and readback qualify the DOM side',()=>assert.equal(checkFeatureSaveView(view(),expected()),true));
for(const [field,value]of [['documentId','old-document'],['token','f'.repeat(32)],['saves',2],['value','old text'],['status','Ready'],['status','Saving'],['readback','"old text"'],['paintCode',token+documentId+'00000000']]){
 test('DOM evidence rejects stale '+field+' '+value,()=>assert.throws(()=>checkFeatureSaveView({...view(),[field]:value},expected())));
}
test('pixel evidence accepts opaque grayscale independently of alpha byte position',()=>{
 assert.equal(checkFeatureSavePixels(capture(),currentCode),true);
 const image=capture();image.samples=image.samples.map(([r,g,b,a])=>[a,r,g,b]);
 assert.equal(checkFeatureSavePixels(image,currentCode),true);
});
for(const [name,change]of [
 ['prior generation',image=>{image.samples=capture(token+documentId+'00000000').samples;}],
 ['other document on the same mount',image=>{image.samples=capture(token+'f'.repeat(32)+'00000001').samples;}],
 ['other mount',image=>{image.samples=capture('f'.repeat(32)+documentId+'00000001').samples;}],
 ['absent marker',image=>{image.samples=[];}],
 ['transparent marker',image=>{image.samples[5][3]=0;}],
 ['partly clipped marker',image=>{image.rect={...image.rect,x:790};}],
 ['invalid position',image=>{image.rect={...image.rect,x:NaN};}],
 ['distorted marker',image=>{image.rect={...image.rect,width:20};}],
 ['empty capture',image=>{image.width=0;}],
 ['invalid viewport',image=>{image.viewport={width:NaN,height:600};}],
 ['one corrupt cell',image=>{image.samples[100]=[100,100,100,255];}]
])test('pixel evidence rejects '+name,()=>{const image=capture();change(image);assert.throws(()=>checkFeatureSavePixels(image,currentCode));});

test('polling waits through old frames and returns the exact accepted image',async()=>{
 let attempts=0,observations=0;const current={...capture(),jpeg:'accepted image'};
 const result=await waitForFeatureSavePaint({expected:expected(),observe:async()=>{observations++;return view();},capture:async()=>++attempts<3?capture(token+documentId+'00000000'):current,interval:0,timeout:200});
 assert.equal(result.image,current);assert.equal(result.receipt.attempts,3);assert.equal(observations,6);assert.equal(result.receipt.readback,'"new acknowledged text"');
});
test('a frozen capture cannot qualify even when DOM and storage-facing readback are current',async()=>{
 let attempts=0;
 await assert.rejects(waitForFeatureSavePaint({expected:expected(),observe:async()=>view(),capture:async()=>{attempts++;return capture(token+documentId+'00000000');},timeout:30,interval:2}),/paint .*timed out|paint .*deadline/);
 assert.ok(attempts>1);
});
test('replaced document cannot pass using an image of the earlier document',async()=>{
 let reads=0;
 await assert.rejects(waitForFeatureSavePaint({expected:expected(),observe:async()=>++reads===1?view():{...view(),documentId:'replacement'},capture:async()=>capture()}),/document changed/);
});
for(const [name,change]of [['marker movement',v=>{v.rect={...v.rect,x:31};}],['viewport replacement',v=>{v.viewport={width:900,height:600};}],['second save',v=>{v.saves=2;}]]){
 test('polling rejects '+name+' across capture',async()=>{
  let reads=0;
  await assert.rejects(waitForFeatureSavePaint({expected:expected(),observe:async()=>{const v=view();if(++reads>1)change(v);return v;},capture:async()=>capture()}));
 });
}
test('capture failures escape unchanged rather than being treated as stale pixels',async()=>{
 const problem=Error('capture refused');
 await assert.rejects(waitForFeatureSavePaint({expected:expected(),observe:async()=>view(),capture:async()=>{throw problem;}}),error=>error===problem);
});
for(const stage of ['observe','capture'])test('a stalled '+stage+' stops at the bounded deadline',async()=>{
 const never=()=>new Promise(()=>{}),start=performance.now();
 await assert.rejects(waitForFeatureSavePaint({expected:expected(),observe:stage==='observe'?never:async()=>view(),capture:stage==='capture'?never:async()=>capture(),timeout:20}),/exceeded deadline/);
 assert.ok(performance.now()-start<1000);
});
