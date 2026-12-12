/** Local composer commands prepare reviewable UI. They never start an AI or a schedule. */
export const COMPOSER_COMMANDS = [
  {name:'help',usage:'/help',description:'Show chat commands and examples'},
  {name:'goal',usage:'/goal outcome',description:'Prepare a work plan with a request budget'},
  {name:'loop',usage:'/loop 30m task',description:'Prepare a bounded recurring task'},
  {name:'tasks',usage:'/tasks',description:'Open scheduled tasks'},
  {name:'plans',usage:'/plans',description:'Open saved work plans'},
];
export function parseComposerCommand(text, prompts=[]) {
  const match=String(text||'').trim().match(/^\/(help|goal|loop|tasks|plans)(?:\s+([\s\S]*))?$/i);
  if(!match)return null;
  const name=match[1].toLowerCase(),args=(match[2]||'').trim();
  // Existing personal prompt names retain their meaning and suggestion priority.
  if(prompts.some(prompt=>String(prompt.shortcut).toLowerCase()===name))return null;
  if(name==='help'||name==='tasks'||name==='plans') {
    if(args)throw Error(`Use /${name} without extra text.`);
    return {kind:name};
  }
  if(name==='goal') {
    if(args.length>12000)throw Error('Use up to 12,000 characters for a goal.');
    return {kind:name,goal:args};
  }
  if(!args)return {kind:'loop',prompt:'',intervalMinutes:30,maxRuns:12};
  const interval=args.match(/^(\d+)(m|h)\s+([\s\S]+)$/i);
  if(!interval)throw Error('Use /loop 30m task or /loop 2h task. Choose 5 minutes to 24 hours.');
  const intervalMinutes=Number(interval[1])*(interval[2].toLowerCase()==='h'?60:1);
  if(!Number.isSafeInteger(intervalMinutes)||intervalMinutes<5||intervalMinutes>1440)throw Error('Choose a loop interval from 5 minutes to 24 hours.');
  return {kind:'loop',prompt:interval[3].trim(),intervalMinutes,maxRuns:12};
}
export function composerCommandMatches(draft,prompts=[]) {
  if(!/^\/[\w-]*$/.test(draft.trim()))return [];
  const query=draft.trim().slice(1).toLowerCase(),taken=new Set(prompts.map(p=>String(p.shortcut).toLowerCase()));
  return COMPOSER_COMMANDS.filter(command=>command.name.startsWith(query)&&!taken.has(command.name));
}
export function goalPlanDraft(goal,provider,projectId='') {
  return {name:goal.slice(0,80),goal,projectId,sourceChatId:'',reviewMode:'automatic',coordinatorProvider:provider,maxRequests:8,steps:[
    {name:'Complete the goal',prompt:'Complete the shared goal with the available tools and existing permissions. Verify the result and report unfinished work and concrete blockers.',provider,after:'independent'},
    {name:'Verify the result',prompt:'Inspect the earlier result against the shared goal and available evidence. Identify material omissions or unsupported claims. Report what is verified and what remains uncertain.',provider,after:'previous'},
  ]};
}
