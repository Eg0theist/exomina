import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ChatBrowser} from '../../desktop/browser-pages.mjs';
import {Store} from '../../desktop/store.mjs';

const A='https://example.test/a',B='http://example.test/b',C='https://example.test/c';
const saved=(urls,activeTab=0)=>({url:urls[activeTab],title:'Synthetic',tabs:urls.map(url=>({url,title:url?'Synthetic':'Browser'})),activeTab});
const shape=value=>value?{urls:value.tabs.map(tab=>tab.url),active:value.activeTab}:null;
const liveShape=value=>({urls:value.tabs.map(tab=>tab.url),active:value.tabs.findIndex(tab=>tab.id===value.activeTabId)});
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

async function fixture(initial,approve=async()=>true){
  const dir=await mkdtemp(path.join(os.tmpdir(),'exomina-browser-session-'));
  const workspace=path.join(dir,'workspace'),store=new Store(path.join(dir,'data'),{workspace});await store.init();
  const a=store.create('codex'),b=store.create('codex');if(initial)a.browser=structuredClone(initial);b.browser=saved([C]);await store.save();
  const writes = [];
  let approvals = 0;
  const createPage=(id,emit)=>{
    let state={url:'',title:'Browser',loading:false};
    const page={owner:id,closed:false,shown:false,state:()=>({...state}),show(value){page.shown=value;},close(){page.closed=true;},setBounds(){},
      async navigate(url){await Promise.resolve();state={url,title:'Synthetic',loading:false};emit({type:'browser.state',...state});return page.state();},
      late(url) {
        state = { url, title: 'Late', loading: false };
        emit({ type: 'browser.state', ...state });
      },
      cancel() {},
      definitions: [],
    };
    return page;
  };
  const browser=new ChatBrowser({createPage,getSaved:id=>store.state.conversations.find(chat=>chat.id===id)?.browser,
    saveState:async(id,state)=>{const chat=store.state.conversations.find(chat=>chat.id===id);if(chat&&JSON.stringify(chat.browser||null)!==JSON.stringify(state)){chat.browser=state;writes.push({id,state:structuredClone(state)});await store.save();}},
    approve:async request=>{approvals++;return approve(request);}});
  await browser.page(a.id).restore;
  await store.queue;
  writes.length=0;
  return {a,b,browser,async settle(){await store.queue;},
    async observe(){await store.queue;const restored=new Store(path.join(dir,'data'),{workspace});await restored.init();
      const before=structuredClone(restored.conversation(a.id).browser||null),other=structuredClone(restored.conversation(b.id).browser);
      const navigated=[];const next=new ChatBrowser({getSaved:id=>restored.state.conversations.find(chat=>chat.id===id)?.browser,createPage:()=>{let state={url:'',title:'Browser'};return {state:()=>({...state}),async navigate(url){navigated.push(url);state={url,title:'Synthetic'};return state;},show(){},close(){}};}});
      try {
        await next.page(a.id).restore;
        return {
          live:liveShape(browser.state(a.id)),saved:shape(before),
          reopened:liveShape(next.state(a.id)),navigated,other:shape(other),
          writes:writes.length,approvals,
        };
      } finally {
        next.close();
      }
    },
    async close(){browser.close();await store.queue;await rm(dir,{recursive:true,force:true});}};
}
const blank={urls:[''],active:0};
const same=(urls,active=0)=>({
  live:{urls,active},saved:{urls,active},reopened:{urls,active},
  navigated:urls[active]?[urls[active]]:[],other:{urls:[C],active:0},
});
export const browserSessionCases=[
  {id:'S01',name:'never-used blank chats acquire no browser record',initial:null,expected:{...same(['']),saved:null,writes:0,approvals:0},async act(f){f.browser.announce(f.a.id);f.browser.persist(f.a.id);}},
  {id:'S02',name:'closing the only legacy URL restores a blank tab',initial:{url:A,title:'Legacy'},expected:{...same(['']),approvals:0},async act(f){f.browser.closeTab(f.browser.state(f.a.id).activeTabId,f.a.id);}},
  {id:'S03',name:'closing the only modern web tab clears its durable URL',initial:saved([A]),expected:{...same(['']),approvals:0},async act(f){const old=f.browser.page(f.a.id);f.browser.closeTab(f.browser.state(f.a.id).activeTabId,f.a.id);old.late(A+'/late');}},
  {id:'S04',name:'successive closes clear the final saved page',initial:saved([A,B],1),expected:{...same(['']),approvals:0},async act(f){f.browser.closeTab(f.browser.state(f.a.id).activeTabId,f.a.id);await f.settle();f.browser.closeTab(f.browser.state(f.a.id).activeTabId,f.a.id);}},
  {id:'S05',name:'closing web beside the active blank preserves the blank',initial:saved([A,''],1),expected:{...same(['']),approvals:0},async act(f){f.browser.closeTab(f.browser.state(f.a.id).tabs[0].id,f.a.id);}},
  {id:'S06',name:'all-blank snapshots retain order and active index',initial:saved([A,'',''],2),expected:{...same(['',''],1),approvals:0},async act(f){f.browser.closeTab(f.browser.state(f.a.id).tabs[0].id,f.a.id);}},
  {id:'S07',name:'approved tool closure clears the final web tab',initial:saved([A]),expected:{...same(['']),approvals:1},async act(f){await f.browser.call('browser_tab_close',{tab_id:f.browser.state(f.a.id).activeTabId},f.a.id);}},
  {id:'S08',name:'declined tool closure leaves saved pages intact',initial:saved([A]),approve:async()=>false,expected:{...same([A]),approvals:1,writes:0,declined:true},async act(f){try{await f.browser.call('browser_tab_close',{tab_id:f.browser.state(f.a.id).activeTabId},f.a.id);}catch(error){return {declined:error.message==='Browser action declined.'};}return {declined:false};}},
  {id:'S09',name:'a stale approved close cannot close its replacement tab',initial:saved([A,B],0),deferApproval:true,expected:{...same([B]),approvals:1},async act(f){const id=f.browser.state(f.a.id).tabs[0].id,pending=f.browser.call('browser_tab_close',{tab_id:id},f.a.id);f.browser.closeTab(id,f.a.id);f.approval.resolve(true);await pending;}},
  {id:'S10',name:'background closure persists only its owning chat',initial:saved([A]),expected:{...same(['']),approvals:0,selectedOther:true},async act(f){f.browser.show(true,f.b.id);await f.browser.page(f.b.id).restore;f.browser.closeTab(f.browser.state(f.a.id).activeTabId,f.a.id);return {selectedOther:f.browser.selectedId===f.b.id&&f.browser.page(f.b.id).shown};}},
  {id:'S11',name:'stale tab identity refuses without changing the session',initial:saved([A,B],1),expected:{...same([A,B],1),approvals:0,writes:0,refused:true},async act(f){try{f.browser.closeTab('missing-tab',f.a.id);}catch(error){return {refused:error.message==='That browser tab is no longer open.'};}return {refused:false};}},
  {
    id:'S12',name:'ordinary browser teardown keeps open tabs for restore',
    initial:saved([A,'',B],1),
    expected:{
      saved:{urls:[A,'',B],active:1},reopened:{urls:[A,'',B],active:1},
      navigated:[],other:{urls:[C],active:0},writes:0,approvals:0,
    },
    act(f){f.browser.close();},
  }
];

export async function runBrowserSessionCase(card){
  const approval=card.deferApproval?deferred():null;
  const f=await fixture(card.initial,approval?()=>approval.promise:card.approve);f.approval=approval;
  try{const extras=await card.act(f)||{};
    const actual={...await f.observe(),...extras};
    const compared=Object.fromEntries(Object.keys(card.expected).map(key=>[key,actual[key]]));
    return {id:card.id,name:card.name,expected:card.expected,actual,exact:JSON.stringify(compared)===JSON.stringify(card.expected)};
  }finally{await f.close();}
}
