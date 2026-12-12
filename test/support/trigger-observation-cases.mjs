// Frozen synthetic notification journeys. Expectations are declared independently
// of the production accumulator; notification counts are not filesystem counts.
const event=(at,name)=>({at,kind:'event',name});
const error=at=>({at,kind:'error'});
export const triggerObservationCases=[
  {id:'null-only',actions:[event(0,null)],until:30000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'unnamed',files:[],notifications:1,omitted:false}]}},
  {id:'missing-and-empty',actions:[event(0,undefined),event(1000,''),{...event(2000,null),buffer:true}],until:32000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'unnamed',files:[],notifications:3,omitted:false}]}},
  {id:'mixed-does-not-delay-known',actions:[event(0,'first.txt'),event(10000,null)],until:40000,expected:{runAt:[30000],files:[['first.txt']],asks:1,diagnostics:[{kind:'unnamed',files:[],notifications:1,omitted:false}]}},
  {id:'unnamed-storm',actions:[{at:0,kind:'storm',count:10000}],until:30000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'unnamed',files:[],notifications:10000,omitted:false}]}},
  {id:'pending-error',actions:[event(0,'pending.txt'),error(1000)],until:31000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'watch-error',files:['pending.txt'],notifications:0,omitted:false}]}},
  {id:'overflow-error',actions:Array.from({length:45},(_,i)=>event(0,'file-'+i+'.txt')).concat(error(1000)),until:31000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'watch-error',files:Array.from({length:40},(_,i)=>'file-'+i+'.txt'),notifications:0,omitted:true}]}},
  {id:'mixed-error',actions:[event(0,'pending.txt'),event(100,null),event(200,null),error(1000)],until:31000,expected:{runAt:[],files:[],asks:0,diagnostics:[{kind:'watch-error',files:['pending.txt'],notifications:2,omitted:false}]}},
  {id:'filtered-and-ignored',actions:[event(0,'not-selected.pdf'),event(100,'unfinished.txt.tmp')],until:31000,expected:{runAt:[],files:[],asks:0,diagnostics:[]}},
  {id:'duplicates-with-unknown',actions:[event(0,'same.txt'),event(1000,'same.txt'),event(2000,null)],until:32000,expected:{runAt:[31000],files:[['same.txt']],asks:1,diagnostics:[{kind:'unnamed',files:[],notifications:1,omitted:false}]}},
  {id:'edit-retires-old-callbacks',actions:[event(0,'old.txt'),event(100,null),{at:1000,kind:'edit'},event(2000,'new.md')],until:33000,expected:{runAt:[32000],files:[['new.md']],asks:1,diagnostics:[]}},
  {id:'task-replacement-retires-old-callbacks',actions:[event(0,'old.txt'),event(100,null),{at:1000,kind:'replace-task'}],until:31000,expected:{runAt:[],files:[],asks:0,diagnostics:[]}},
  {id:'maximum-known-batch-with-unknowns',actions:[...Array.from({length:8},(_,i)=>event(i*20000,'file-'+i+'.txt')),...[10000,35000,60000,85000,110000,135000].map(at=>event(at,null))].sort((a,b)=>a.at-b.at),until:180000,expected:{runAt:[120000,170000],files:[Array.from({length:6},(_,i)=>'file-'+i+'.txt'),['file-6.txt','file-7.txt']],asks:2,diagnostics:Array.from({length:3},()=>({kind:'unnamed',files:[],notifications:2,omitted:false}))}}
];
