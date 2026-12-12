// Illustrations use invented content and never connect an account or run a task.
export const TUTORIAL_DEMOS = [
  {id:'first-chat',title:'From question to useful work',guide:'first-chat',scenes:[
    {title:'Bring an AI you already use',caption:'Connect an account in AI connections. Its plan and limits apply.',kind:'connection',label:'AI connections',detail:'Choose an account → Sign in'},
    {title:'Describe the result',caption:'Give the AI a concrete request and the context it needs.',kind:'question',label:'You',detail:'Compare these two proposals. Explain the trade-offs.'},
    {title:'Inspect the answer',caption:'Ask for sources or another review when a detail matters.',kind:'answer',label:'Review the reasoning',detail:'Sources · assumptions · open questions'},
    {title:'Keep developing the same project',caption:'Continue in the same chat so the original work remains available.',kind:'project',label:'Project conversation',detail:'Question → evidence → decision'}
  ]},
  {id:'memory',title:'Remember, then check the source',guide:'memory-style',scenes:[
    {title:'Keep a useful decision',caption:'Ask to remember a settled fact. Shared-memory settings control its use.',kind:'question',label:'You',detail:'Remember: our launch date is 14 May.'},
    {title:'Review what was remembered',caption:'Open Memory to read, correct or delete saved notes.',kind:'memory',label:'Memory',detail:'Launch date: 14 May · source available'},
    {title:'Retrieve relevant context',caption:'In a later saved chat, enabled shared memory can supply useful context.',kind:'project',label:'Later conversation',detail:'When did we agree to launch?'},
    {title:'Check the original when it matters',caption:'A summary helps find the source. It does not establish that a fact is still current.',kind:'answer',label:'Original decision',detail:'14 May · check later corrections'}
  ]},
  {id:'tools',title:'Give tools a clear job',guide:'features-tools',scenes:[
    {title:'Choose the files to work with',caption:'Select a trusted folder or shared files in Context beside Send.',kind:'project',label:'Context',detail:'Project folder · selected files'},
    {title:'Ask for an observable result',caption:'Describe what should change and how you will know it worked.',kind:'question',label:'You',detail:'Fix the layout and check it at a narrow window width.'},
    {title:'Review requested access',caption:'Tool availability and approvals govern what the AI can do.',kind:'permission',label:'Requested action',detail:'Review the target and exact change'},
    {title:'Inspect the result and its limits',caption:'Ask what was verified. Building successfully does not prove every user action works.',kind:'answer',label:'Result',detail:'Changed · checked · still unverified'}
  ]}
];
export const DEMO_SCENE_MS=5000;
