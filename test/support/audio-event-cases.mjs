// Frozen synthetic signal definitions and expected events; no production detector is used.
export const AUDIO_EVENT_CASES=Object.freeze([
 {id:'pcm8',code:1,bits:8,channels:1,rate:1000,frames:1000,quiet:[[0,300],[600,1000]],full:[[400,402]],expected:[['quiet',0,300],['full-scale',400,402],['quiet',600,1000]]},
 {id:'pcm16',code:1,bits:16,channels:1,rate:1000,frames:1200,quiet:[[50,350],[800,1200]],full:[[500,503]],expected:[['quiet',50,350],['full-scale',500,503],['quiet',800,1200]]},
 {id:'pcm24-stereo',code:1,bits:24,channels:2,rate:1000,frames:1100,quiet:[[100,400],[800,1100]],full:[[600,605]],alternatingRails:true,expected:[['quiet',100,400],['full-scale',600,605],['quiet',800,1100]]},
 {id:'pcm32',code:1,bits:32,channels:1,rate:1000,frames:1400,quiet:[[0,499],[1000,1400]],full:[[600,601]],expected:[['quiet',0,499],['full-scale',600,601],['quiet',1000,1400]]},
 {id:'float32-stereo',code:3,bits:32,channels:2,rate:1000,frames:1300,quiet:[[0,300],[900,1300]],full:[[500,507]],alternatingRails:true,extensible:true,expected:[['quiet',0,300],['full-scale',500,507],['quiet',900,1300]]},
 {id:'float64-eight',code:3,bits:64,channels:8,rate:1000,frames:1500,quiet:[[100,500],[1200,1500]],full:[[800,803]],alternatingRails:true,extensible:true,expected:[['quiet',100,500],['full-scale',800,803],['quiet',1200,1500]]},
 {id:'boundary',code:1,bits:16,channels:2,rate:1000,frames:68000,quiet:[[65390,65700],[67600,68000]],full:[[66000,66002]],expected:[['quiet',65390,65700],['full-scale',66000,66002],['quiet',67600,68000]]},
 {id:'threshold',code:3,bits:64,channels:2,rate:1000,frames:1300,quiet:[[0,250],[900,1300]],full:[[600,604]],quietValue:.001,extraSample:(frame,ch)=>frame>=350&&frame<599?(ch===0?0:.0010000001):undefined,expected:[['quiet',0,250],['full-scale',600,604],['quiet',900,1300]]}
]);
export const AUDIO_EVENT_QUESTIONS=Object.freeze(AUDIO_EVENT_CASES.flatMap(c=>c.expected.map((event,index)=>({id:c.id+'-'+(index+1),signal:c.id,index,expected:Object.freeze([...event])}))));
function chunk(id,bytes){const head=Buffer.alloc(8);head.write(id);head.writeUInt32LE(bytes.length,4);return Buffer.concat([head,bytes,...(bytes.length%2?[Buffer.alloc(1)]:[])]);}
export function makeEventWav(c){
 const width=c.bits/8,align=width*c.channels,data=Buffer.alloc(c.frames*align),rail=c.code===1?2**(c.bits-1):1;
 for(let frame=0;frame<c.frames;frame++)for(let ch=0;ch<c.channels;ch++){
  let value=.25; if(c.quiet?.some(([s,e])=>frame>=s&&frame<e))value=c.quietValue??0;
  const extra=c.extraSample?.(frame,ch);if(extra!==undefined)value=extra;
  if(c.full?.some(([s,e])=>frame>=s&&frame<e))value=c.alternatingRails&&ch!==frame%c.channels?.25:(frame%2===0?-1:(c.code===1?(rail-1)/rail:1));
  const at=frame*align+ch*width;
  if(c.code===3){if(width===4)data.writeFloatLE(value,at);else data.writeDoubleLE(value,at);}
  else{const sample=Math.round(value*rail);if(width===1)data[at]=sample+128;else data.writeIntLE(sample,at,width);}
 }
 const fmt=Buffer.alloc(c.extensible?40:16);fmt.writeUInt16LE(c.extensible?0xfffe:c.code);fmt.writeUInt16LE(c.channels,2);fmt.writeUInt32LE(c.rate,4);fmt.writeUInt32LE(c.rate*align,8);fmt.writeUInt16LE(align,12);fmt.writeUInt16LE(c.bits,14);
 if(c.extensible){fmt.writeUInt16LE(22,16);fmt.writeUInt16LE(c.bits,18);Buffer.from(c.code===1?'0100000000001000800000aa00389b71':'0300000000001000800000aa00389b71','hex').copy(fmt,24);}
 const body=Buffer.concat([Buffer.from('WAVE'),chunk('JUNK',Buffer.from('fixed synthetic metadata')),chunk('fmt ',fmt),chunk('data',data)]),head=Buffer.alloc(8);head.write('RIFF');head.writeUInt32LE(body.length,4);return Buffer.concat([head,body]);
}
export const eventTriples=result=>result.timeline?.events?.map(e=>[e.kind,e.startFrame,e.endFrame])??[];
