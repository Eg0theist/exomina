// Frozen synthetic completion cards; no provider, account or model requests.
const result = text => JSON.stringify({type:'result',subtype:'success',is_error:false,result:text});
const exact = result('');
export const QUICK_CASES = Object.freeze([
  {id:'canonical',family:'success',wire:result('Useful title'),text:'Useful title'},
  {id:'legacy',family:'success',wire:JSON.stringify({result:'Legacy title'}),text:'Legacy title'},
  {id:'unicode',family:'success',wire:result('Grüße 雪 😀\nSecond line'),text:'Grüße 雪 😀\nSecond line'},
  {id:'empty',family:'success',wire:result(''),text:''},
  {id:'declared-error',family:'status',wire:JSON.stringify({type:'result',subtype:'success',is_error:true,result:'Synthetic error text'}),reject:true},
  {id:'failed-subtype',family:'status',wire:JSON.stringify({type:'result',subtype:'error_max_turns',is_error:false,result:'Synthetic unfinished text'}),reject:true},
  {id:'wrong-type',family:'status',wire:JSON.stringify({type:'assistant',subtype:'success',is_error:false,result:'Synthetic wrong event'}),reject:true},
  {id:'malformed-error-flag',family:'status',wire:JSON.stringify({type:'result',subtype:'success',is_error:0,result:'Synthetic malformed flag'}),reject:true},
  {id:'nonzero',family:'termination',wire:result('Synthetic partial title'),code:7,reject:true},
  {id:'signal',family:'termination',wire:result('Synthetic partial title'),code:null,signal:'SIGTERM',reject:true},
  {id:'unknown-exit',family:'termination',wire:result('Synthetic partial title'),code:null,reject:true},
  {id:'child-error',family:'termination',wire:result('Late title'),scenario:'child-error',reject:true},
  {id:'null',family:'shape',wire:'null',reject:true},
  {id:'array',family:'shape',wire:'[]',reject:true},
  {id:'nonstring',family:'shape',wire:JSON.stringify({type:'result',result:42}),reject:true},
  {id:'invalid-json',family:'shape',wire:'{not JSON',reject:true},
  {id:'exact-retention',family:'framing',wire:result('x'.repeat(65536-exact.length)),text:'x'.repeat(65536-exact.length)},
  {id:'overlong-final-line',family:'framing',wire:result('x'.repeat(65537-exact.length)),reject:true},
  {id:'discarded-prefix',family:'framing',wire:'d'.repeat(70000)+'\n'+result('Final title')+'\r\n\t ',text:'Final title'},
  {id:'bad-final-line',family:'framing',wire:result('Earlier title')+'\nnot JSON',reject:true},
  {id:'timeout-late-close',family:'lifecycle',wire:result('Too late'),scenario:'timeout',reject:true},
  {id:'stdout-error-late-close',family:'lifecycle',wire:result('Too late'),scenario:'stdout-error',reject:true},
  {id:'spawn-failure',family:'lifecycle',scenario:'spawn-failure',reject:true},
  {id:'shutdown-during-lookup',family:'lifecycle',wire:result('After shutdown'),scenario:'shutdown-during-lookup',reject:true,noLaunch:true},
].map(Object.freeze));

export const QUICK_LAUNCH = Object.freeze(['-p','--output-format','json','--model','haiku','--tools','','--permission-mode','plan','--setting-sources','user','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence']);
