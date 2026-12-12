// Frozen synthetic catalog contracts. No owner data or external services.
export const catalogTool = (name, description = 'Synthetic catalog fixture.') => ({
  name, description, inputSchema: {type:'object', properties:{text:{type:'string'}}},
});
const tool = catalogTool;
export const MCP_CATALOG_CASES = [
  {id:'single', pages:[{tools:[tool('alpha'),tool('beta')]}], names:['alpha','beta']},
  {id:'opaque-empty', pages:[
    {tools:[tool('alpha')],nextCursor:''},
    {tools:[],nextCursor:' 页 / opaque == '},
    {tools:[tool('后页'),tool('omega')]},
  ], names:['alpha','后页','omega']},
  {id:'twenty-final', pages:Array.from({length:20},(_,i)=>({
    tools:i===19?[tool('last')]:[],...(i<19?{nextCursor:'page-'+(i+1)}:{}),
  })), names:['last']},
  {id:'repeat', pages:[{tools:[tool('unpublished')],nextCursor:'again'},{tools:[],nextCursor:'again'}], error:'repeated a cursor', calls:2},
  {id:'cycle', pages:[{tools:[],nextCursor:'A'},{tools:[],nextCursor:'B'},{tools:[],nextCursor:'A'}], error:'repeated a cursor', calls:3},
  {id:'malformed', variants:[null,false,0,12,{},[]], error:'invalid cursor', calls:1},
  {id:'too-many-pages', pages:Array.from({length:21},(_,i)=>({
    tools:i===20?[tool('beyond')]:[],...(i<20?{nextCursor:'step-'+i}:{}),
  })), error:'20 pages', calls:20},
  {id:'too-many-tools', pages:[
    {tools:Array.from({length:250},(_,i)=>tool('a'+i)),nextCursor:'more'},
    {tools:Array.from({length:251},(_,i)=>tool('b'+i))},
  ], error:'500 tools', calls:2},
  {id:'too-many-bytes', pages:[
    {tools:[tool('first','x'.repeat(1000000))],nextCursor:'more'},
    {tools:[tool('second','x'.repeat(1000000))]},
  ], error:'2,000,000', calls:2},
  {id:'long-cursor', pages:[{tools:[],nextCursor:'x'.repeat(4097)}], error:'invalid cursor', calls:1},
  {id:'deadline', pages:[
    {tools:[tool('unpublished')],nextCursor:'two'},
    {tools:[],nextCursor:'three'},
    {tools:[tool('late')]},
  ], elapsed:[12000,12000,7000], error:'timed out', calls:3},
  {id:'request-error', pages:[{tools:[tool('unpublished')],nextCursor:'two'}], rejectAt:2, error:'synthetic request failed', calls:2},
];
