// Synthetic declarations built before the selector. Marked lexemes carry their
// append-time offsets; no production parser computes the expected spans.
function build(name,encoding,compose,taskGroups){
 let text='',marks=new Map();
 const put=value=>{text+=value;};
 const token=(pointer,raw,type)=>{const start=text.length;put(raw);marks.set(pointer,{pointer,found:true,type,start,end:text.length,raw});};
 const noise=()=>put('"padding":'+JSON.stringify(Array.from({length:240},(_,i)=>'unrelated-'+i+'-'+('ordinary background '.repeat(10)))));
 compose({put,token,noise});
 let bytes=Buffer.from(text,'utf8');
 if(encoding==='utf8-bom'){text='\ufeff'+text;for(const entry of marks.values()){entry.start++;entry.end++;}bytes=Buffer.from(text,'utf8');}
 if(encoding==='utf16le'||encoding==='utf16be'){bytes=Buffer.from(text,'utf16le');if(encoding==='utf16be')bytes.swap16();bytes=Buffer.concat([encoding==='utf16le'?Buffer.from([255,254]):Buffer.from([254,255]),bytes]);}
 const tasks=taskGroups.map((group,index)=>({id:name+'-'+(index+1),pointers:group,expected:group.map(pointer=>marks.get(pointer)||{pointer,found:false})}));
 return {name,encoding,text,bytes,tasks};
}
export const jsonSelectionCases=[
 build('api-records','utf8',({put,token,noise})=>{put('{');noise();put(',"servers":[{"id":');token('/servers/0/id','9007199254740993','number');put(',"region":"east"},{"id":');token('/servers/1/id','9007199254740995','number');put(',"enabled":');token('/servers/1/enabled','false','boolean');put('}]}');},[['/servers/0/id','/servers/1/id'],['/servers/1/enabled','/servers/2']]),
 build('escaped-keys','utf8-bom',({put,token,noise})=>{put('{');noise();put(',"":{"a/b":{"~key":');token('//a~1b/~0key','"line\\nquote\\\"slash\\/"','string');put(',"~1":');token('//a~1b/~01','1.2300e+04','number');put('}},"__proto__":{"constructor":');token('/__proto__/constructor','"ordinary data"','string');put('},"nul\\u0000key":');token('/nul\u0000key','null','null');put('}');},[['//a~1b/~0key','//a~1b/~01'],['/__proto__/constructor','/nul\u0000key']]),
 build('array-values','utf8',({put,token,noise})=>{put('[{');noise();put('},{"qty":');token('/1/qty','-0','number');put(',"code":');token('/1/code','"001"','string');put(',"parts":[');token('/1/parts/0','{}','object');put(',');token('/1/parts/1','[]','array');put(']}]');},[['/1/qty','/1/code'],['/1/parts/0','/1/parts/1','/01','/-']]),
 build('unicode-keys','utf16le',({put,token,noise})=>{put('{"prefix":"🧪世界",');noise();put(',"café":');token('/café','"é"','string');put(',"café":');token('/café','"e\\u0301"','string');put(',"🧪":{"text":');token('/🧪/text','"first\\r\\nsecond 🧪 世界"','string');put(',"pair":');token('/🧪/pair','"\\uD83E\\uDDEA"','string');put('}}');},[['/café','/café'],['/🧪/text','/🧪/pair']]),
 build('telemetry','utf16be',({put,token,noise})=>{put('{');noise();put(',"metrics":{"small":');token('/metrics/small','1e-9999','number');put(',"huge":');token('/metrics/huge','-123456789012345678901234567890e+9999','number');put(',"ok":');token('/metrics/ok','true','boolean');put(',"value":');token('/metrics/value','null','null');put('}}');},[['/metrics/small','/metrics/huge'],['/metrics/ok','/metrics/value','/metrics/absent']]),
 build('whitespace','utf8',({put,token,noise})=>{put(' \r\n{\t');noise();put(',\r\n "target" : { "0" : ');token('/target/0','"literal 0"','string');put(', "01" : ');token('/target/01','"literal 01"','string');put(', "-" : ');token('/target/-','"literal dash"','string');put('}, "escaped" : ');token('/escaped','"\\u0061\\tb\\b\\f\\r\\n"','string');put(' } \n');},[['/target/0','/target/01','/target/-'],['/escaped','/not-present']])
];
