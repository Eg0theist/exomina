// Declared source text and encodings, independent of the application decoder.
const bom={utf8:Buffer.from([0xef,0xbb,0xbf]),le:Buffer.from([0xff,0xfe]),be:Buffer.from([0xfe,0xff])};
export function encodedText(text,encoding){
 if(encoding==='utf8')return Buffer.from(text,'utf8');
 if(encoding==='utf8-bom')return Buffer.concat([bom.utf8,Buffer.from(text,'utf8')]);
 const body=Buffer.from(text,'utf16le');
 if(encoding==='utf16be-bom')body.swap16();
 return Buffer.concat([encoding==='utf16le-bom'?bom.le:bom.be,body]);
}
export const sourceTexts=[
 {id:'empty',text:''},
 {id:'ascii',text:'Report\r\nTotal: 42\r\n'},
 {id:'multilingual',text:'Résumé: Grüße 世界 العربية\n費用: 42 € 🧪\r\n'},
 {id:'replacement',text:'An actual replacement character: \uFFFD.\n'},
 {id:'joiners',text:'e\u0301 / 👩‍💻 / 🇩🇪\n'},
 {id:'inner-marker',text:'Before\uFEFFafter\n'},
];
export const encodings=['utf8','utf8-bom','utf16le-bom','utf16be-bom'];
export const validTextCases=sourceTexts.flatMap(item=>encodings.map(encoding=>({...item,id:item.id+'-'+encoding,encoding,bytes:encodedText(item.text,encoding),expected:encoding==='utf8-bom'?'\uFEFF'+item.text:item.text})));
export const invalidMarkedCases=[
 {id:'le-odd',hex:'fffe410042',reason:'invalid-utf16'},
 {id:'be-odd',hex:'feff004142',reason:'invalid-utf16'},
 {id:'le-high-surrogate',hex:'fffe00d8',reason:'invalid-utf16'},
 {id:'be-high-surrogate',hex:'feffd800',reason:'invalid-utf16'},
 {id:'le-low-surrogate',hex:'fffe00dc',reason:'invalid-utf16'},
 {id:'be-low-surrogate',hex:'feffdc00',reason:'invalid-utf16'},
 {id:'le-wrong-pair',hex:'fffe00d84100',reason:'invalid-utf16'},
 {id:'be-wrong-pair',hex:'feffd8000041',reason:'invalid-utf16'},
 {id:'utf32le',hex:'fffe000041000000',reason:'unsupported-encoding'},
 {id:'utf32be',hex:'0000feff00000041',reason:'unsupported-encoding'},
].map(item=>({...item,bytes:Buffer.from(item.hex,'hex')}));
