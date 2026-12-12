import {readFile} from 'node:fs/promises';

let sequence=0;

// Run the actual module with controlled filesystem calls, without adding a test
// seam to the production API. Only its node:fs/promises import is replaced.
export async function loadArchivePreview(io,sourceUrl=new URL('../../desktop/workspace-archive-preview.mjs',import.meta.url)){
 let source=await readFile(sourceUrl,'utf8');
 const pattern=/import \{([^}]+)\} from 'node:fs\/promises';/g;
 const matches=[...source.matchAll(pattern)];
 if(matches.length!==1)throw Error('Expected one filesystem import in archive preview');
 const key='archive-preview-test-'+(++sequence);
 source=source.replace(pattern,(_,names)=>'const {'+names+'}=globalThis[Symbol.for('+JSON.stringify(key)+')];');
 globalThis[Symbol.for(key)]=io;
 try{return await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')+'#'+sequence);}
 finally{delete globalThis[Symbol.for(key)];}
}
