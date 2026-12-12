import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {findChatMatches} from '../src/chat-search.js';
import {findDestinations} from '../src/navigation-search.js';

// Execute the actual component bodies and JSX event expressions. This controlled
// hook fixture is not a DOM render, browser default-action test or physical IME.
const root=process.env.EXOMINA_SEARCH_UI_SOURCE_DIR||fileURLToPath(new URL('../src/',import.meta.url));
const read=name=>readFileSync(path.join(root,name),'utf8');
const sources={chat:read('ChatFind.jsx'),features:read('QuickNavigation.jsx')};
const guardBindings={};
for(const source of Object.values(sources)){
 const imported=source.match(/import\s*\{\s*isComposingKey\s*\}\s*from\s*['"]([^'"]+)['"]/);
 if(imported){
  const module=await import(pathToFileURL(path.resolve(root,imported[1])).href);
  assert.equal(typeof module.isComposingKey,'function','execute the actual imported guard');
  guardBindings.isComposingKey=module.isComposingKey;
 }
}
function between(source,from,to){
 const a=source.indexOf(from),b=source.indexOf(to,a+from.length);
 assert.ok(a>=0&&b>a,'actual source region: '+from);return source.slice(a,b);
}
function expression(source,name){
 const marker=name+'={',at=source.indexOf(marker);
 assert.ok(at>=0,'actual JSX expression: '+name);
 let depth=1,quote='',escaped=false;
 for(let i=at+marker.length;i<source.length;i++){
  const char=source[i];
  if(quote){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char===quote)quote='';}
  else if(['"',"'","`"].includes(char))quote=char;
  else if(char==='{')depth++;
  else if(char==='}'&&--depth===0)return source.slice(at+marker.length,i);
 }
 assert.fail('unclosed JSX '+name);
}
function keyboard(key,{composing=false,imeCode=false,shiftKey=false}={}){
 let prevented=0,stopped=0;
 const nativeEvent={key,isComposing:composing,keyCode:imeCode?229:key==='Enter'?13:0};
 return {key,shiftKey,nativeEvent,isComposing:composing,keyCode:nativeEvent.keyCode,
  preventDefault(){prevented++;},stopPropagation(){stopped++;},
  get prevented(){return prevented;},get stopped(){return stopped;}};
}
function hooks(extra){
 const slots=[],effects=new Map();let cursor=0,dirty=false,view,component;
 const context={...guardBindings,...extra,
  useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
   return [slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;dirty=true;}}];},
  useRef(initial){const i=cursor++;return slots[i]||=({current:initial});},
  useId(){cursor++;return 'synthetic-search';},
  useMemo(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,n)=>!Object.is(v,old.deps[n])))slots[i]={deps,value:fn()};return slots[i].value;},
  useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,n)=>!Object.is(v,old.deps[n])))effects.set(i,()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()};});}
 };
 context.useLayoutEffect=context.useEffect;vm.createContext(context);
 return {
  compile(script){vm.runInContext(script,context);component=context.Component;},
  render(props,beforeEffects=()=>{}){let count=0;do{assert.ok(++count<12,'hooks settle');cursor=0;dirty=false;view=component(props);beforeEffects(view);
   for(const [i,run] of effects){effects.delete(i);run();}}while(dirty);return view;},
  dispose(){for(const slot of slots)slot?.cleanup?.();}
 };
}
function chatFixture(query='owl'){
 const source=sources.chat,body=between(source,'export default function ChatFind(','  return <form');
 const markup=source.slice(source.indexOf('  return <form'));
 const form=between(markup,'<form ','    <Search');
 const input=between(markup,'<input ','    <span');
 const button=label=>between(markup,'aria-label="'+label+'"','</button>');
 const calls=[],props={query,messages:[{id:'one',role:'user',content:'owl first owl second'},{id:'two',role:'assistant',content:'third owl'}],
  onQuery:value=>{props.query=value;},onHit:hit=>calls.push(['hit',hit.messageId,hit.start]),onClose:()=>calls.push(['close'])};
 const h=hooks({findChatMatches});
 h.compile(body.replace('export default function','function')+
  '\nreturn {index,count,current,input, key:('+expression(input,'onKeyDown')+'),rootKey:('+expression(form,'onKeyDown')+'),submit:('+expression(form,'onSubmit')+'),change:('+expression(input,'onChange')+'),previous:('+expression(button('Previous match'),'onClick')+'),next:('+expression(button('Next match'),'onClick')+'),close:('+expression(button('Close chat search'),'onClick')+')};}\nglobalThis.Component=ChatFind;');
 const render=()=>h.render(props,view=>{view.input.current={focus(){},select(){}};});
 render();calls.length=0;
 return {calls,view:render,
  key(key,options){const event=keyboard(key,options),view=render();view.key(event);if(!event.stopped)view.rootKey(event);render();return event;},
  submit(){const event=keyboard('');render().submit(event);render();return event;},
  click(name){render()[name]();render();},
  query(value){render().change({target:{value}});render();},
  dispose:()=>h.dispose()};
}
function featureFixture(desktop=true){
 const source=sources.features,body=between(source,'export default function QuickNavigation(','  return <dialog');
 const destinationSource=readFileSync(new URL('../src/navigation-destinations.js',import.meta.url),'utf8'),constants=between(destinationSource,'const pages=[','export const pageDestinations')+'const pageDestinations=desktop=>pages.filter(item=>!item.desktop||desktop);\n';
 const input=between(source,'<input autoFocus','/></div>');
 const settings=readFileSync(new URL('../src/SettingsLayout.jsx',import.meta.url),'utf8');
 const settingDefinitions=between(settings,'const groups = [','export function SettingsPanel(').replace('export function settingsDestinations','function settingsDestinations');
 const calls=[],props={desktop,onNavigate:id=>calls.push(['navigate',id]),onSettings:id=>calls.push(['settings',id]),onClose:()=>calls.push(['close'])};
 const document={activeElement:{isConnected:true,focus(){}},getElementById(){return {scrollIntoView(){}};}};
 const icons=Object.fromEntries(['Settings2','Palette','MessageSquare','Zap','Brain','Unplug'].map(name=>[name,()=>null]));
 const h=hooks({findDestinations,document,...icons});
 h.compile(settingDefinitions+constants+body.replace('export default function','function')+
  '\nreturn {dialog,query,selected,results,active,key:('+expression(input,'onKeyDown')+'),change:('+expression(input,'onChange')+'),choose};}\nglobalThis.Component=QuickNavigation;');
 const render=()=>h.render(props,view=>{view.dialog.current={showModal(){},close(){}};});
 render();
 return {calls,view:render,
  key(key,options){const event=keyboard(key,options);render().key(event);render();return event;},
  query(value){render().change({target:{value}});render();},
  click(id){const view=render();view.choose(view.results.find(item=>item.id===id));render();},
  dispose:()=>h.dispose()};
}

for(const [label,signal] of [['active composition',{composing:true}],['composition boundary',{imeCode:true}]]){
 for(const key of ['Enter','Escape']){
  for(const shiftKey of key==='Enter'?[false,true]:[false]){
   test('chat find leaves '+(shiftKey?'Shift+':'')+key+' with '+label,()=>{
    const f=chatFixture();try{
     const before=f.view().index,event=f.key(key,{...signal,shiftKey});
     assert.equal(f.view().index,before,'the current match stays selected');
     assert.deepEqual(f.calls,[],'no hit change or close');
     assert.equal(event.prevented,0,'keep native composition default behavior');assert.equal(event.stopped,0);
     assert.equal(f.view().count,'1 of 3');
    }finally{f.dispose();}
   });
  }
 }
 for(const key of ['Enter','ArrowDown','ArrowUp','Escape']){
  test('feature search leaves '+key+' with '+label,()=>{
   for(const desktop of [true,false]){
    const f=featureFixture(desktop);try{
     const before=f.view().active.id,event=f.key(key,signal);
     assert.equal(f.view().active.id,before);assert.deepEqual(f.calls,[],'no navigation, close or selection change');
     assert.equal(event.prevented,0);assert.equal(event.stopped,0);
    }finally{f.dispose();}
   }
  });
 }
}
test('chat find normal Enter and Shift+Enter move forward/backward and wrap',()=>{
 const f=chatFixture();try{
  assert.equal(f.key('Enter').prevented,1);assert.equal(f.view().count,'2 of 3');
  f.key('Enter');f.key('Enter');assert.equal(f.view().count,'1 of 3');
  f.key('Enter',{shiftKey:true});assert.equal(f.view().count,'3 of 3');
  assert.equal(f.calls.filter(item=>item[0]==='hit').length,4);assert.equal(f.calls.some(item=>item[0]==='close'),false);
  const event=f.key('Escape');assert.deepEqual(f.calls.at(-1),['close']);assert.equal(event.prevented,1);assert.equal(event.stopped,1);
 }finally{f.dispose();}
});
test('explicit chat find buttons and form submission remain available',()=>{
 const f=chatFixture();try{
  f.click('next');assert.equal(f.view().count,'2 of 3');
  f.click('previous');assert.equal(f.view().count,'1 of 3');
  assert.equal(f.submit().prevented,1);assert.equal(f.view().count,'2 of 3');
  f.click('close');assert.deepEqual(f.calls.at(-1),['close']);
 }finally{f.dispose();}
});
test('query edits still reset chat selection and no-match keys stay harmless',()=>{
 const f=chatFixture();try{
  f.key('Enter');f.query('missing');assert.equal(f.view().count,'No matches');f.calls.length=0;
  f.key('Enter');f.key('Enter',{shiftKey:true});assert.deepEqual(f.calls,[]);
  f.query('owl');assert.equal(f.view().count,'1 of 3');assert.deepEqual(f.calls,[['hit','one',0]]);
 }finally{f.dispose();}
});
test('feature search normal arrows wrap and Enter chooses the current result once',()=>{
 const f=featureFixture();try{
  const first=f.view().active.id,last=f.view().results.at(-1).id;
  assert.equal(f.key('ArrowUp').prevented,1);assert.equal(f.view().active.id,last);
  f.key('ArrowDown');assert.equal(f.view().active.id,first);
  f.key('ArrowDown');const selected=f.view().active.id;
  assert.equal(f.key('Enter').prevented,1);assert.deepEqual(f.calls,[['close'],['navigate',selected]]);
 }finally{f.dispose();}
});
test('feature search settings choices and explicit choice preserve routing',()=>{
 for(const desktop of [true,false]){
  const f=featureFixture(desktop);try{
   f.query('backup');const item=f.view().results.find(item=>item.section);assert.ok(item);
   f.click(item.id);assert.deepEqual(f.calls,[['close'],['settings',item.section]]);
  }finally{f.dispose();}
 }
});
test('feature search Escape closes once and empty-result navigation stays harmless',()=>{
 const f=featureFixture();try{
  f.query('unmatched-fixture-phrase');assert.equal(f.view().active,undefined);
  for(const key of ['ArrowDown','ArrowUp','Enter'])f.key(key);
  assert.deepEqual(f.calls,[]);
  const event=f.key('Escape');assert.deepEqual(f.calls,[['close']]);assert.equal(event.prevented,1);assert.equal(event.stopped,1);
 }finally{f.dispose();}
});
test('the first ordinary key after composition works immediately in both searches',()=>{
 for(const signal of [{composing:true},{imeCode:true}]){
  const chat=chatFixture(),features=featureFixture();try{
   chat.key('Enter',signal);chat.key('Enter');assert.equal(chat.view().count,'2 of 3');assert.equal(chat.calls.length,1);
   features.key('Enter',signal);features.key('Enter');assert.deepEqual(features.calls,[['close'],['navigate','chat']]);
  }finally{chat.dispose();features.dispose();}
 }
});
test('search inputs still accept query changes and unrelated keys without interception',()=>{
 const chat=chatFixture(),features=featureFixture();try{
  chat.query('third');features.query('memory');
  assert.equal(chat.view().count,'1 of 1');assert.equal(features.view().query,'memory');
  chat.calls.length=0;
  for(const key of ['a','Tab','ArrowLeft','ArrowRight']){
   assert.equal(chat.key(key).prevented,0);assert.equal(features.key(key).prevented,0);
  }
  assert.deepEqual(chat.calls,[]);assert.deepEqual(features.calls,[]);
 }finally{chat.dispose();features.dispose();}
});
