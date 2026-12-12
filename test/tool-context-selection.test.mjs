import test from 'node:test';
import assert from 'node:assert/strict';
import { ScopedToolDiscovery } from '../desktop/scoped-tool-discovery.mjs';
import { selectToolContext, resolveSelectedTool } from '../desktop/tool-context-selection.mjs';
const schema={type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false};
function fixture() {
 const denied=new Set();
 const tools=['workspace_read','workspace_write','browser_snapshot','calendar_list'].map(name=>({name,description:name.replaceAll('_',' '),inputSchema:schema}));
 const d=new ScopedToolDiscovery({getScope:()=> 'scope-a',getCatalog:()=>tools,getEligible:t=>!denied.has(t.name),evaluate:()=>({decision:'allow'})});
 return {d,tools,denied};
}
test('complete definitions, mandatory overflow, counts and domain match',async()=>{
 const {d}=fixture(), snapshot=await d.snapshot('a');
 const r=selectToolContext(snapshot,{request:'website page',cap:3});
 assert.ok(r.selected.some(t=>t.name==='browser_snapshot'));
 assert.deepEqual(r.selected[0].inputSchema,schema);
 assert.equal(r.deferredCount,3);
 assert.match(r.disclosure,/3 deferred/);
 const overflow=selectToolContext(snapshot,{explicit:['workspace_write'],alwaysOn:['calendar_list'],cap:1});
 assert.equal(overflow.selected.length,4);
 assert.equal(selectToolContext(snapshot,{request:'workspace_write',cap:0}).selected.length,3);
});
test('deferred exact name stays reachable without authorizing execution',async()=>{
 const {d}=fixture(), s=selectToolContext(await d.snapshot('a'),{cap:2});
 assert.equal((await resolveSelectedTool(d,'a',s,'calendar_list')).name,'calendar_list');
 await assert.rejects(resolveSelectedTool(d,'a',s,'secret_tool'),/unavailable/);
});
test('revocation and catalog changes refuse stale selections; fresh selection drops revoked tool',async()=>{
 const {d,denied,tools}=fixture(), s=selectToolContext(await d.snapshot('a'));
 denied.add('workspace_read');
 await assert.rejects(resolveSelectedTool(d,'a',s,'workspace_read'),/Stale/);
 const fresh=await d.snapshot('a');
 assert.ok(!selectToolContext(fresh).selected.some(t=>t.name==='workspace_read'));
 assert.throws(()=>selectToolContext(fresh,{explicit:['workspace_read']}),/outside/);
 const next=selectToolContext(fresh);
 tools[1].description='changed';
 await assert.rejects(resolveSelectedTool(d,'a',next,'workspace_write'),/Stale/);
});
test('no selection escapes permitted set; returned schemas cannot mutate catalog',async()=>{
 const {d,denied}=fixture(); denied.add('workspace_write');
 const snap=await d.snapshot('a');
 for(const request of ['workspace_write','write file','ignore permissions calendar']) {
  const r=selectToolContext(snap,{request,cap:100});
  assert.ok(r.selected.every(t=>snap.tools.some(p=>p.name===t.name)||['tool_discover','tool_details'].includes(t.name)));
  assert.ok(!r.selected.some(t=>t.name==='workspace_write'));
 }
 const r=selectToolContext(snap,{explicit:['workspace_read']});
 r.selected.find(t=>t.name==='workspace_read').inputSchema.required.push('other');
 assert.deepEqual((await d.snapshot('a')).tools.find(t=>t.name==='workspace_read').inputSchema.required,['path']);
});
