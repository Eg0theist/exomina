import test from 'node:test';
import assert from 'node:assert/strict';
import {assertDiskSpace,DOWNLOAD_RESERVE_BYTES,WRITE_RESERVE_BYTES} from '../desktop/disk-guard.mjs';

const KIB=1024,MIB=KIB**2,GIB=KIB**3;
const statfsWith=freeBytes=>async()=>({bavail:freeBytes,bsize:1,blocks:Math.max(freeBytes*2,1)});
async function refusal(bytesNeeded,freeBytes,options={}){
 try{await assertDiskSpace('synthetic-volume',bytesNeeded,{statfs:statfsWith(freeBytes),...options});}
 catch(error){assert.equal(error.code,'DISK_SPACE');return error;}
 assert.fail('expected the real disk guard to refuse');
}

for(const [gap,display] of [
 [1,'1 byte'],[2,'2 bytes'],[1023,'1023 bytes'],[KIB,'1 KB'],[KIB+1,'1.01 KB'],
 [MIB-1,'1024 KB'],[MIB,'1 MB'],[MIB+1,'1.01 MB'],
 [GIB-1,'1024 MB'],[GIB,'1 GB'],[GIB+1,'1.01 GB'],
]){
 test(`refusal explains a ${gap}-byte shortfall without rounding down`,async()=>{
  const error=await refusal(gap,DOWNLOAD_RESERVE_BYTES);
  assert.ok(error.message.includes(`Free up at least ${display} more and try again.`),error.message);
  assert.match(error.message,/Nothing was changed\.$/);
 });
}

test('one-byte shortage stays actionable even when both totals round to 2.0 GB',async()=>{
 const error=await refusal(101,DOWNLOAD_RESERVE_BYTES+100,{label:'Installing this update'});
 assert.match(error.message,/2\.0 GB.*2\.0 GB/);
 assert.match(error.message,/Free up at least 1 byte more and try again\./);
});

test('shared callers retain their action labels and get the same concrete recovery',async()=>{
 for(const label of ['Downloading this update','Installing this update','Writing this file','Installing this feature','Downloading this model','Downloading local dictation','Updating this tool','Updating this connection']){
  const error=await refusal(MIB+1,DOWNLOAD_RESERVE_BYTES,{label});
  assert.ok(error.message.startsWith(label+' needs about '),error.message);
  assert.ok(error.message.includes('Free up at least 1.01 MB more and try again.'),error.message);
 }
});

test('displayed recovery amounts cover the exact shortage across unit boundaries',async()=>{
 // Independent sample points catch downward rounding to zero and at KB/MB/GB edges.
 const units={byte:1,bytes:1,KB:KIB,MB:MIB,GB:GIB};
 for(const gap of [1,511,1023,1024,1025,10137,MIB-1,MIB+1,1048891,50*MIB+11,GIB-1,GIB+1,7*GIB+321]){
  const {message}=await refusal(gap,DOWNLOAD_RESERVE_BYTES);
  const match=message.match(/Free up at least ([\d.]+) (bytes?|KB|MB|GB) more/);
  assert.ok(match,message);
  const shown=Number(match[1])*units[match[2]];
  assert.ok(shown>=gap,`${shown} is less than the actual ${gap}-byte gap`);
  const resolution=units[match[2]]===1?1:units[match[2]]/100;
  assert.ok(shown-gap<resolution+0.001,`${shown} adds too much to the actual ${gap}-byte gap`);
 }
});

test('download, write and explicit zero reserves keep their exact admission boundary',async()=>{
 assert.equal(DOWNLOAD_RESERVE_BYTES,2*GIB);assert.equal(WRITE_RESERVE_BYTES,128*MIB);
 for(const reserve of [DOWNLOAD_RESERVE_BYTES,WRITE_RESERVE_BYTES,0]){
  const needed=1048891,required=needed+reserve;
  const error=await refusal(needed,required-1,{reserve});
  assert.match(error.message,/Free up at least 1 byte more/);
  for(const freeBytes of [required,required+1]){
   const result=await assertDiskSpace('synthetic-volume',needed,{reserve,statfs:statfsWith(freeBytes)});
   assert.equal(result.freeBytes,freeBytes);
  }
 }
});

test('unreadable volumes and zero-sized work preserve existing admission behavior',async()=>{
 const result=await assertDiskSpace('synthetic-volume',MIB,{statfs:async()=>{throw Object.assign(Error('unsupported'),{code:'ENOSYS'});}});
 assert.equal(result,null);
 assert.equal((await assertDiskSpace('synthetic-volume',0,{reserve:0,statfs:statfsWith(0)})).freeBytes,0);
});

test('non-finite requests keep the existing refusal without an invented numeric gap',async()=>{
 const error=await refusal(Infinity,DOWNLOAD_RESERVE_BYTES);
 assert.match(error.message,/needs about unknown/);assert.doesNotMatch(error.message,/NaN|Infinity|at least/);
});
