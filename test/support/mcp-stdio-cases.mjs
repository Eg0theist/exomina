// Frozen before the response-framing repair. Expected routes are explicit, not
// generated from either the legacy or candidate parser. Synthetic data only.
const line=value=>JSON.stringify(value)+'\n';
const response=(id,result)=>({jsonrpc:'2.0',id,result});
const resolved=(id,result)=>({kind:'resolve',id,result});
const written=value=>({kind:'write',value});
const errorReply=id=>({jsonrpc:'2.0',id,error:{code:-32601,message:'This client does not support server-initiated requests.'}});
const text={content:[{type:'text',text:'ä 中文 🧭 literal {ENTER} \u0000 lone:\ud800'}]};
const media={content:[{type:'image',mimeType:'image/png',data:'c3ludGhldGlj'},{type:'audio',mimeType:'audio/wav',data:'c3ludGhldGlj'}],structuredContent:{synthetic:true,values:[null,false,0,'🧭']}};
const escaped={content:[{type:'text',text:'literal \\n then actual\nnewline\r\ntab\tquote"slash\\'}],nested:{a:[{b:'\u2028\u2029'}]}};
const partial=line(response(2,{tail:'exact 🧭'}));
export const STDIO_CASES=Object.freeze([
 {name:'multilingual-text',ids:[1],wire:line(response(1,text)),events:[resolved(1,text)],pending:[]},
 {name:'image-audio-structured-data',ids:[1],wire:line(response(1,media)),events:[resolved(1,media)],pending:[]},
 {name:'server-error',ids:[1],wire:line({jsonrpc:'2.0',id:1,error:{code:-32602,message:'synthetic request failed'}}),events:[{kind:'reject',id:1,message:'synthetic request failed'}],pending:[]},
 {name:'notifications',ids:[1],wire:line({jsonrpc:'2.0',method:'notifications/progress',params:{progress:1}})+line(response(1,{ok:true})),events:[resolved(1,{ok:true})],pending:[]},
 {name:'server-ping',ids:[1],wire:line({jsonrpc:'2.0',id:'server',method:'ping'})+line(response(1,{ok:true})),events:[written(response('server',{})),resolved(1,{ok:true})],pending:[]},
 {name:'unsupported-server-requests',ids:[1],wire:line({jsonrpc:'2.0',id:0,method:'roots/list'})+line({jsonrpc:'2.0',id:'sampling',method:'sampling/createMessage'})+line(response(1,{ok:true})),events:[written(errorReply(0)),written(errorReply('sampling')),resolved(1,{ok:true})],pending:[]},
 {name:'unknown-and-duplicate-ids',ids:[1],wire:line(response(99,{unknown:true}))+line(response('1',{wrongType:true}))+line(response(1,{first:true}))+line(response(1,{duplicate:true})),events:[resolved(1,{first:true})],pending:[]},
 {name:'out-of-order-exact-ids',ids:[0,1,2,'1'],wire:[2,'1',0,1].map(id=>line(response(id,{id}))).join(''),events:[2,'1',0,1].map(id=>resolved(id,{id})),pending:[]},
 {name:'whitespace-crlf-and-bom',ids:[1],wire:'\n\r\n  \t\n\ufeff\u2028 '+JSON.stringify(response(1,{whitespace:true}))+' \u2029\r\n',events:[resolved(1,{whitespace:true})],pending:[]},
 {name:'legacy-falsy-method-and-error',ids:[0,1],wire:line({...response(0,{method:false}),method:''})+line({...response(1,{error:false}),error:false}),events:[resolved(0,{method:false}),resolved(1,{error:false})],pending:[]},
 {name:'complete-then-unterminated',ids:[1,2],wire:line(response(1,{first:true}))+partial.slice(0,-8),events:[resolved(1,{first:true})],pending:[2],remainder:partial.slice(0,-8),completion:partial.slice(-8),completedEvents:[resolved(1,{first:true}),resolved(2,{tail:'exact 🧭'})]},
 {name:'escaped-delimiters-and-nested-values',ids:[1],wire:line(response(1,escaped)),events:[resolved(1,escaped)],pending:[]},
]);

export function partition(text,seed) {
 let state=seed>>>0,offset=0;const chunks=[''];
 while(offset<text.length){state=(Math.imul(state,1664525)+1013904223)>>>0;const count=1+(state%37);chunks.push(text.slice(offset,offset+count));offset+=count;if((state&15)===0)chunks.push('');}
 return chunks;
}
export function probeClient(Client,ids=[1]) {
 const events=[],client=new Client({id:'synthetic',command:process.execPath});let kills=0;
 client.child={stdin:{writable:true,write:value=>events.push({kind:'write',value:JSON.parse(value)})},kill:()=>{kills++;}};
 for(const id of ids)client.pending.set(id,{timer:undefined,resolve:result=>events.push({kind:'resolve',id,result}),reject:error=>events.push({kind:'reject',id,message:error.message})});
 return {client,events,get kills(){return kills;},snapshot(){return {events:structuredClone(events),pending:[...client.pending.keys()],dead:client.dead,bufferedUnits:client.framer?.bufferedUnits??client.buffer.length,kills};}};
}
