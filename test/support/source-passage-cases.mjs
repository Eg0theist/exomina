// Frozen synthetic questions and source positions, declared before the find implementation.
// Expected ranges are built from declared source segments, not the search algorithm.
function padding(size,unit){return unit.repeat(Math.ceil(size/unit.length)).slice(0,size);}
function utf16be(text){const body=Buffer.from(text,'utf16le');body.swap16();return Buffer.concat([Buffer.from([0xfe,0xff]),body]);}
const specifications=[
 {path:'manual.md',units:143700,unit:'Ordinary maintenance guidance.\n',needle:'INC-431',answer:'INC-431: Wait for the green READY light before reconnecting.',encoding:'utf8'},
 {path:'inventory.csv',units:127995,unit:'part,location,quantity\nordinary,shelf,12\n',needle:'SKU.[42]',answer:'SKU.[42],Cabinet B,37',encoding:'utf8'},
 {path:'procedure.txt',units:169900,unit:'Grüße 世界 🧪 — weitere Angaben.\n',needle:'Wenn 🧪 ausfällt\n',answer:'Wenn 🧪 ausfällt\nZuerst Ventil B schließen; dann Kontakt C prüfen.',encoding:'utf8'},
 {path:'settings.json',units:96300,unit:'    "ordinary": "unchanged",\n',needle:'"limitMode": "bounded"',answer:'"limitMode": "bounded", "maximum": 48',encoding:'utf8'},
 {path:'instructions-le.txt',units:81000,unit:'手順を確認します。既定のままです。\n',needle:'東京-42',answer:'東京-42: 保管場所は東棟の七番棚です。',encoding:'utf16le'},
 {path:'instructions-be.txt',units:111100,unit:'Mesures ordinaires; aucune modification.\n',needle:'RÉSUMÉ-17',answer:'RÉSUMÉ-17 : délai de reprise = 23 minutes.',encoding:'utf16be'},
];
export const sourcePassageCases=Object.freeze(specifications.map(spec=>{
 let prefix=padding(spec.units,spec.unit);
 // Keep every synthetic document well-formed even when its filler has astral text.
 if(/[\ud800-\udbff]$/.test(prefix))prefix=prefix.slice(0,-1)+'x';
 const text=prefix+spec.answer+'\n'+padding(45000,spec.unit);
 const bytes=spec.encoding==='utf16le'?Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(text,'utf16le')]):spec.encoding==='utf16be'?utf16be(text):Buffer.from(text,'utf8');
 return Object.freeze({...spec,text,bytes,start:prefix.length,end:prefix.length+spec.needle.length});
}));
