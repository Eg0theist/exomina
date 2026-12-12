// Synthetic corpus declared before the table-selection implementation.
// The encoder constructs expected raw ranges; it does not parse production output.
const configs=[
 {name:'comma-lf',delimiter:',',newline:'\n',encoding:'utf8'},
 {name:'comma-crlf',delimiter:',',newline:'\r\n',encoding:'utf8'},
 {name:'tab',delimiter:'\t',newline:'\n',encoding:'utf8'},
 {name:'semicolon',delimiter:';',newline:'\r',encoding:'utf8'},
 {name:'utf16le',delimiter:',',newline:'\r\n',encoding:'utf16le'},
 {name:'utf16be',delimiter:';',newline:'\n',encoding:'utf16be'}
];
function encodeCell(value,delimiter){return value.includes(delimiter)||/["\r\n]/.test(value)?'"'+value.replaceAll('"','""')+'"':value;}
function encodeRecords(records,config){
 let text='';const spans=[];
 for(let r=0;r<records.length;r++){
  const start=text.length,cells=[];
  for(let c=0;c<records[r].length;c++){
   if(c)text+=config.delimiter;
   const fieldStart=text.length;const value=records[r][c];text+=encodeCell(value,config.delimiter);
   cells.push({column:c+1,value,start:fieldStart,end:text.length});
  }
  spans.push({row:r+1,start,end:text.length,cells});
  if(r<records.length-1||config.name!=='comma-lf')text+=config.newline;
 }
 let bytes=Buffer.from(text,config.encoding==='utf16be'?'utf16le':config.encoding);
 if(config.encoding==='utf16le')bytes=Buffer.concat([Buffer.from([0xff,0xfe]),bytes]);
 if(config.encoding==='utf16be'){bytes.swap16();bytes=Buffer.concat([Buffer.from([0xfe,0xff]),bytes]);}
 return {text,bytes,spans};
}
export const tableSelectionCases=configs.map((config,fileIndex)=>{
 const records=[['key','name','value','comment','comment','status','cost','region','value','review','tag','date','units','extra','value','tail']];
 for(let i=0;i<100;i++){
  const key=i===37||i===73?'target-duplicate-'+fileIndex:'key-'+fileIndex+'-'+String(i).padStart(3,'0');
  records.push(Array.from({length:16},(_,c)=>{
   if(c===0)return key;
   if(c===2)return i===37?'line one\nline two, with ; and\t tab':i===73?'He said "ready"':'v-'+i;
   if(c===8)return i===37?'':i===73?'  keep spaces  ':'Grüße 世界 🧪 '+i;
   if(c===14)return i===37?'00120':i===73?'=SUM(A1:A2)':'é e\u0301 '+i;
   return 'synthetic column '+(c+1)+' record '+i+' '+('bounded context; '.repeat(6));
  }));
 }
 const encoded=encodeRecords(records,config),columns=[1,3,9,15];
 const tasks=[
  {id:config.name+'-duplicates',equals:{column:1,value:'target-duplicate-'+fileIndex},expectedRows:[39,75]},
  {id:config.name+'-unicode',equals:{column:1,value:'key-'+fileIndex+'-090'},expectedRows:[92]}
 ].map(task=>({...task,columns,expected:task.expectedRows.map(row=>({...encoded.spans[row-1],cells:encoded.spans[row-1].cells.filter(cell=>columns.includes(cell.column))}))}));
 return {...config,path:config.name+(config.delimiter==='\t'?'.tsv':'.csv'),records,...encoded,tasks};
});
