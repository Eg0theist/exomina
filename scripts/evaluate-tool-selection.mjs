import { WorkspaceTools } from '../desktop/workspace-tools.mjs';
import { ConversationTools } from '../desktop/conversation-tools.mjs';
import { TAB_TOOLS } from '../desktop/browser-pages.mjs';
import { ScopedToolDiscovery, TOOL_DISCOVERY_TOOLS } from '../desktop/scoped-tool-discovery.mjs';
import { selectToolContext } from '../desktop/tool-context-selection.mjs';
import { requests } from '../test/fixtures/tool-selection-requests.mjs';
// Read getters only: no tool constructors, filesystem actions or service calls.
const catalog=[...Object.getOwnPropertyDescriptor(WorkspaceTools.prototype,'definitions').get.call({}),
 ...Object.getOwnPropertyDescriptor(ConversationTools.prototype,'definitions').get.call({getChatMemory:true,getSearch:true}), ...TAB_TOOLS];
const d=new ScopedToolDiscovery({getScope:()=> 'synthetic-eval',getCatalog:()=>catalog,getEligible:()=>true,evaluate:()=>({decision:'allow'})});
const snapshot=await d.snapshot('fixture');
const chars=tools=>JSON.stringify(tools.map(({name,description,inputSchema})=>({name,description,inputSchema}))).length;
const full=chars([...snapshot.tools,...TOOL_DISCOVERY_TOOLS]);
let recovered=0,required=0,total=0;
for (const f of requests) {
 for (const name of f.required) if (!catalog.some(t=>t.name===name)) throw Error('Fixture references absent real tool: '+name);
 const s=selectToolContext(snapshot,{request:f.request,cap:6});
 const hits=f.required.filter(name=>s.selected.some(t=>t.name===name)).length;
 recovered+=hits;required+=f.required.length;total+=chars(s.selected);
 console.log(JSON.stringify({request:f.request,recovered:hits,required:f.required.length,selected:s.selected.map(t=>t.name),schemaCharacters:chars(s.selected)}));
}
console.log(JSON.stringify({label:'synthetic requests; real catalog definitions',catalogTools:snapshot.tools.length+2,requests:requests.length,cap:6,recall:recovered+'/'+required,baselineSchemaCharacters:full*requests.length,selectedSchemaCharacters:total,savedSchemaCharacters:full*requests.length-total,savedPercent:+(100*(1-total/(full*requests.length))).toFixed(2)}));
