import test from 'node:test';
import {availabilityCases} from './support/mcp-session-cases.mjs';
for(const item of availabilityCases)test(`${item.family}: ${item.id}`,{timeout:12000},()=>item.run());
