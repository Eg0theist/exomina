import {parentPort,workerData} from 'node:worker_threads';
import {performance} from 'node:perf_hooks';
import {INLINE} from '../../desktop/markdown-inline.mjs';
import {createInlinePattern} from '../../desktop/markdown-inline-scan.mjs';
import {inlineStressText} from './inline-markdown-cases.mjs';
const {family,size=65536,reference=false,warmups=3,samples=20}=workerData;
const text=inlineStressText(family,size);
function scan(){const pattern=reference?new RegExp(INLINE.source,INLINE.flags):createInlinePattern();let count=0;while(pattern.exec(text))count++;return count;}
for(let i=0;i<warmups;i++)scan();
let count;const times=[];for(let i=0;i<samples;i++){const start=performance.now();count=scan();times.push(performance.now()-start);}
parentPort.postMessage({family,characters:text.length,reference,warmups,samples,count,times,p95:times.toSorted((a,b)=>a-b)[Math.ceil(times.length*.95)-1]});
