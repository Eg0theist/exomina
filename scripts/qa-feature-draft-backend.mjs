import {join} from 'node:path';
import {FeaturePackages} from '../desktop/feature-packages.mjs';
import {FeatureSandbox} from '../desktop/feature-sandbox.mjs';
import {invokeFeatureAction,isFeatureAction} from '../desktop/feature-actions.mjs';
import {waitingBackend} from './qa-waiting-backend.mjs';

export const draftPanelTitle = 'Draft worksheet';
export const draftPageTitle = 'Draft workspace';
export const previewTitle = 'Sample worksheet';

const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<style>
body{background:#202433;color:#fafbfd;font:15px system-ui;margin:0;padding:14px}
textarea{display:block;box-sizing:border-box;width:100%;margin:8px 0}
output{display:block;margin-top:8px}
</style>
<label>Worksheet text<textarea id="draft-text" rows="3"></textarea></label>
<button id="draft-add" type="button" disabled>Add to message</button>
<output id="draft-status">Opening</output>
<script>
exomina.ready().then(()=>{
  const add=document.querySelector('#draft-add'),status=document.querySelector('#draft-status');
  add.disabled=false;
  status.textContent='Ready';
  add.addEventListener('click',async()=>{
    const text=document.querySelector('#draft-text').value;
    status.textContent='Waiting';
    try{
      const result=await exomina.draft.insert(text);
      status.textContent=result.preview?'Sample applied':'Added';
    }catch(error){
      status.textContent='Held: '+error.message;
    }
  });
});
</script></html>`;

function files(id,title,placement) {
  return [
    {name:'exomina-feature.json',text:JSON.stringify({
      id,name:title,description:'Synthetic worksheet for draft delivery qualification.',
      version:'1.0.0',apiVersion:2,permissions:{draft:true},
      app:{[placement]:{file:'index.html',title}},
    })},
    {name:'index.html',text:html},
  ];
}

export async function featureDraftBackend({output,emit}) {
  const forbidden = [];
  const shell = await waitingBackend({
    profile:join(output,'data'),emit,
    observe(event) {
      if (event.kind === 'dispatch' || /^(chat\.(send|askAnother)|provider\.auth)/.test(event.method || '')) {
        forbidden.push(event.method || event.kind);
        throw Error('Fixture does not send messages or connect a provider');
      }
    },
  });
  shell.store.state.settings.interfaceView = 'advanced';
  let servers = [];
  const packages = await new FeaturePackages({
    root:join(output,'features'),changed:event=>emit(event||{type:'state.changed'}),
    getServers:()=>servers,saveServers:async rows=>{servers=rows;},approve:async()=>true,
    external:{status:[],async disconnect(){},async refresh(){}},
  }).init();
  const sandbox = new FeatureSandbox({packages,emit});
  for (const spec of [
    ['qa-draft-panel',draftPanelTitle,'panel'],
    ['qa-draft-page',draftPageTitle,'page'],
  ]) {
    const preview = packages.prepare(files(...spec),'content-hit');
    await packages.activate(preview.previewId,'content-hit');
  }
  sandbox.sync();

  const context = {
    packages,sandbox,getConversations:()=>shell.store.state.conversations,
    isPrivate:id=>shell.store.conversation(id).private===true,
  };
  const calls = [];
  let gate;
  return {
    serve:request=>sandbox.serve(request),
    preparePreview(){return packages.prepare(files('qa-draft-sample',previewTitle,'panel'),'content-hit');},
    arm(){
      if (gate && !gate.finished) throw Error('A reply is already held');
      let release;
      const wait = new Promise(resolve=>{release=resolve;});
      gate = {release,wait,started:false,finished:false,authorized:null};
    },
    held(){return gate?.authorized;},
    release(){gate?.release();},
    finished(){return gate?.finished === true;},
    mounted(token){return sandbox.mounts.has(new URL(token).hostname.slice(1));},
    observations(){return {calls,forbidden,executions:shell.executions};},
    async invoke(method,payload={}){
      if (!isFeatureAction(method)) return shell.invoke(null,method,payload);
      if (method !== 'features.bridge' || payload.method !== 'draft.insert') {
        return invokeFeatureAction(method,payload,context);
      }
      const awaiting = gate && !gate.started ? gate : null;
      if (awaiting) awaiting.started = true;
      try {
        const value = await invokeFeatureAction(method,payload,context);
        calls.push({text:value.text,allowed:true,preview:value.preview,held:!!awaiting});
        if (awaiting) {
          awaiting.authorized = value;
          await awaiting.wait;
        }
        return value;
      } catch (error) {
        calls.push({text:payload.args?.text,allowed:false,error:error.message,held:!!awaiting});
        throw error;
      } finally {
        if (awaiting) awaiting.finished = true;
      }
    },
    async close(){
      gate?.release();
      await Promise.all([...sandbox.saves.values(),packages.queue,packages.persistence,packages.previewSaves]);
      await shell.close();
    },
  };
}
