import {parentPort} from 'node:worker_threads';
import {fileFilter} from '../../desktop/agent-triggers.mjs';
import {stressCases} from './trigger-filter-cases.mjs';
parentPort.postMessage(stressCases.map(item => ({id:item.id,actual:fileFilter(item.pattern)(item.name)})));
parentPort.close();
