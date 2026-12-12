import test from 'node:test';
import assert from 'node:assert/strict';
import {attachmentSourceCases,exerciseAttachmentSource} from './support/attachment-source-cases.mjs';
for(const card of attachmentSourceCases)test(`acknowledged attachment ${card.family}: ${card.name}`,async t=>{
 const result=await exerciseAttachmentSource(t,card);
 assert.equal(result.passed,true,JSON.stringify(result));
 if(card.mode.startsWith('late-'))assert.equal(result.lateMutationTriggered,true);
});
