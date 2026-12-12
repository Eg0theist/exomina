// Page, Library-tab and composer destinations shared by QuickNavigation and sidebar search.
// IDs align with desktop/app-destinations.mjs.
const pages=[
  {id:'chat',label:'Current chat',description:'Return to your conversation and draft.',keywords:'home conversation chat message',category:'Go to'},
  {id:'workbench',label:'Library',description:'Projects, saved prompts, work plans, schedules and R&D.',keywords:'library workspace folder task plan prompt rnd workflows cloud',category:'Go to',desktop:true},
  {id:'tools',label:'Tools',description:'Browser, computer use, files and app analysis.',keywords:'ghidra reverse engineering read write shell terminal browser computer',category:'Go to'},
  {id:'memory',label:'Saved memories',description:'Find, review and correct saved context.',keywords:'memory notes history context remember',category:'Go to'},
  {id:'connections',label:'AI connections',description:'Manage your connected AI accounts.',keywords:'login sign in provider subscription account',category:'Go to'},
  {id:'tutorials',label:'Tutorials',description:'Guided introductions to Exomina.',keywords:'help guide getting started learn',category:'Go to'},
  {id:'workbench:projects',label:'Projects',description:'Organize chats, project folders, instructions and AI access rules.',keywords:'library projects workspace folder instructions providers',category:'Library',desktop:true},
  {id:'workbench:prompts',label:'Saved prompts',description:'Reusable prompts and slash commands for your chats.',keywords:'library prompts templates slash commands reusable',category:'Library',desktop:true},
  {id:'workbench:automations',label:'Automations',description:'Unified view of schedules, watches, folder triggers, work plans and feature automations.',keywords:'library automations schedules watches triggers plans features hub',category:'Library',desktop:true},
  {id:'workbench:plans',label:'Work plans',description:'Multi-step goals with budgets and progress tracking.',keywords:'library plans goals multi step /goal',category:'Library',desktop:true},
  {id:'workbench:tasks',label:'Scheduled tasks',description:'Recurring schedules, interval watches and /loop automations.',keywords:'library schedules tasks automations recurring watch /loop cron',category:'Library',desktop:true},
  {id:'workbench:rnd',label:'R&D mode',description:'Autonomous experiment programs, logs and evidence.',keywords:'library rnd research experiments autonomous benchmarks',category:'Library',desktop:true},
  {id:'workbench:workflows',label:'Workflow runs',description:'Live and recent automated workflow runs.',keywords:'library workflows runs automation history',category:'Library',desktop:true},
  {id:'workbench:cloud',label:'Codex Cloud',description:'Remote Codex Cloud tasks, diffs and environments.',keywords:'library codex cloud remote tasks diff',category:'Library',desktop:true},
  {id:'composer:model',label:'Choose AI & model',description:'Switch provider, model, reasoning effort or speed for this chat.',keywords:'composer model provider effort speed ai picker',category:'Chat'},
  {id:'composer:permissions',label:'Chat permissions',description:'Set Read only, Ask, Auto-edit or Full access for this chat.',keywords:'composer permissions shield read only ask auto edit full access',category:'Chat',desktop:true},
  {id:'composer:council',label:'Council seats',description:'Choose which other AIs weigh in before the main reply.',keywords:'composer council seats multi model compare second opinion',category:'Chat',desktop:true},
  {id:'composer:context',label:'Chat context & project',description:'Project assignment, folder access, shared memory and chat tone.',keywords:'composer context project folder memory tone style',category:'Chat'},
];

export const pageDestinations=desktop=>pages.filter(item=>!item.desktop||desktop);
export const featurePageDestinations=featurePages=>(featurePages||[]).map(item=>({id:'feature:'+item.id,label:item.title,description:'Feature page',category:'Features',keywords:'feature'}));
