import {test as nodeTest} from 'node:test';
const test=(name,body)=>nodeTest(name,{timeout:10000},body);
import assert from 'node:assert/strict';
import {appearanceFixture,turn,plain} from './support/appearance-save-fixture.mjs';
import {createAppearanceUpdates} from '../src/appearance-updates.js';
import {normalizeAppearance,resolveTheme} from '../desktop/themes.mjs';

const waitRead=()=>new Promise(resolve=>setTimeout(resolve,25));
const saves=f=>f.calls.filter(call=>call.method==='settings.save');
const size=f=>f.data().settings.appearance.textSize;
const theme=f=>f.data().settings.appearance.theme;
const palette={baseTheme:'verdigris',colors:{accent:'#bceacf'}};
async function finish(f,...pending){await f.settle();await Promise.all(pending);f.flush();}
function noRetry(f,count){assert.equal(saves(f).length,count,'no retry or hidden extra save');}

test('one appearance save previews immediately and accepts the normalized host response',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'large',readingFont:'serif',motion:'reduced'});
 assert.equal(size(f),'large');assert.equal(f.surface.properties.get('--reading-size'),'16px');
 assert.equal(f.surface.root.dataset.readingFont,'serif');
 await finish(f,pending);
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);
 assert.deepEqual(f.persisted().appearance,f.host().appearance);
 assert.equal(f.error(),'');noRetry(f,1);
});

test('a delayed first acknowledgment never restores its older text size',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();f.commit(0);await turn();
 const start=f.snapshots.length,second=f.change({textSize:'xl'});await turn();
 f.commit(1);f.reply(1);await turn();f.reply(0);
 await finish(f,first,second);
 assert.equal(size(f),'xl');assert.equal(f.host().appearance.textSize,'xl');
 assert.equal(f.surface.properties.get('--reading-size'),'17.5px');
 assert.ok(f.snapshots.slice(start).every(value=>value.appearance.textSize==='xl'),'no stale intermediate preview');
 noRetry(f,2);
});

test('Appearance requests wait in order while all partial patches preview at once',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();
 const second=f.change({theme:'paper'}),third=f.change({readingFont:'mono'});await turn();
 assert.equal(saves(f).length,1,'second write cannot overlap unconfirmed first write');
 assert.equal(theme(f),'paper');assert.equal(size(f),'large');assert.equal(f.surface.root.dataset.readingFont,'mono');
 await finish(f,first,second,third);
 assert.deepEqual(saves(f).map(call=>call.payload),[
  {appearance:{textSize:'large'}},{appearance:{theme:'paper'}},{appearance:{readingFont:'mono'}}
 ]);
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);noRetry(f,3);
});

test('an earlier failed field is removed while a later independent choice survives',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();
 const second=f.change({theme:'paper'});f.fail(0);await first;await turn();
 assert.equal(size(f),'default','the rejected size is no longer previewed');
 assert.equal(theme(f),'paper','later queued theme remains visible');
 assert.match(f.error(),/Synthetic save failure/);
 await finish(f,second);
 assert.equal(f.host().appearance.textSize,'default');assert.equal(f.host().appearance.theme,'paper');
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);noRetry(f,2);
});

test('a failed latest choice returns to the last confirmed value without retrying',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await finish(f,first);
 const second=f.change({textSize:'xl'});await turn();f.fail(f.calls.length-1);
 await finish(f,second);
 assert.equal(size(f),'large');assert.equal(f.host().appearance.textSize,'large');
 assert.match(f.error(),/Synthetic save failure/);noRetry(f,2);
 await waitRead();noRetry(f,2);
});

test('identical queued patches remain separate after an older failure',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();
 const second=f.change({textSize:'large'});f.fail(0);await first;
 assert.equal(size(f),'large','the separate later request still owns this value');
 await finish(f,second);assert.equal(f.host().appearance.textSize,'large');noRetry(f,2);
});

test('invalid Appearance is reported and does not strand its optimistic value',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'invalid'});
 await finish(f,pending);
 assert.equal(size(f),'default');assert.equal(f.host().appearance.textSize,'default');
 assert.match(f.error(),/Invalid appearance setting: textSize/);noRetry(f,1);
});

test('an ambiguous lost success reply reconciles by reading the host without resending',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'large'});await turn();f.commit(0);await turn();
 assert.equal(f.calls[0].replyReady,true);f.loseReply(0);await pending;
 await finish(f);
 assert.equal(size(f),'large');assert.equal(f.host().appearance.textSize,'large');
 assert.match(f.error(),/Synthetic lost reply/);noRetry(f,1);
 assert.ok(f.calls.some(call=>call.method==='bootstrap'));
});

test('multiple failures leave confirmed preferences, visible errors and an available save path',async()=>{
 const f=appearanceFixture(),one=f.change({theme:'paper'});await turn();const two=f.change({textSize:'xl'});
 f.fail(0);await one;await turn();
 const secondIndex=f.calls.findIndex((call,index)=>index>0&&call.method==='settings.save');f.fail(secondIndex);
 await finish(f,two);
 assert.equal(theme(f),'verdigris');assert.equal(size(f),'default');assert.equal(f.errors.length,2);noRetry(f,2);
 const three=f.change({textSize:'small'});await finish(f,three);assert.equal(size(f),'small');noRetry(f,3);
});

test('a bootstrap captured before a save cannot undo a completed theme choice',async()=>{
 const f=appearanceFixture(),read=f.refresh();await waitRead();
 const pending=f.change({theme:'paper'});await turn();f.commit(1);f.reply(1);await pending;
 f.reply(0);await read;
 assert.equal(theme(f),'paper');assert.equal(f.host().appearance.theme,'paper');assert.equal(f.surface.root.dataset.theme,'paper');
 noRetry(f,1);
});

test('a bootstrap captured during a pending batch cannot undo its final settled edit',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();
 const read=f.refresh();await waitRead();
 const second=f.change({textSize:'xl'});
 f.commit(2);f.reply(2);f.commit(0);f.reply(0);await Promise.all([first,second]);
 f.reply(1);await read;
 assert.equal(size(f),'xl');assert.equal(f.host().appearance.textSize,'xl');noRetry(f,2);
});

test('a bootstrap returning during a pending batch preserves the newest preview',async()=>{
 const f=appearanceFixture(),first=f.change({textSize:'large'});await turn();
 const read=f.refresh();await waitRead();
 const second=f.change({textSize:'xl'});f.reply(1);await read;
 assert.equal(size(f),'xl');assert.equal(f.surface.properties.get('--reading-size'),'17.5px');
 await finish(f,first,second);assert.equal(size(f),'xl');noRetry(f,2);
});

test('synthetic state.changed dispatches and production coalesced refreshes cannot flash an older preview',async()=>{
 const f=appearanceFixture({autoRefresh:true}),first=f.change({textSize:'large'});await turn();
 const start=f.snapshots.length,second=f.change({textSize:'xl'});
 f.commit(0);await waitRead();
 const refreshIndex=f.calls.findIndex(call=>call.method==='bootstrap');assert.ok(refreshIndex>=0);
 f.reply(refreshIndex);await turn();assert.equal(size(f),'xl');
 await finish(f,first,second);
 assert.ok(f.events.some(event=>event.type==='state.changed'));
 assert.ok(f.snapshots.slice(start).every(value=>value.appearance.textSize==='xl'));
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);noRetry(f,2);
});

test('a fresh idle external snapshot is accepted and becomes the next failure baseline',async()=>{
 const f=appearanceFixture();f.external({appearance:{theme:'paper',readingFont:'mono'}});
 const read=f.refresh();await finish(f,read);assert.equal(theme(f),'paper');assert.equal(f.surface.root.dataset.readingFont,'mono');
 const pending=f.change({textSize:'xl'});await turn();f.fail(f.calls.length-1);await finish(f,pending);
 assert.equal(theme(f),'paper');assert.equal(size(f),'default');assert.equal(f.surface.root.dataset.readingFont,'mono');
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);noRetry(f,1);
});

test('fresh idle host changes remain visible after a completed local choice',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'large'});await finish(f,pending);
 f.external({appearance:{theme:'paper',textSize:'small'}});
 const read=f.refresh();await finish(f,read);
 assert.equal(theme(f),'paper');assert.equal(size(f),'small');assert.equal(f.surface.properties.get('--reading-size'),'13.5px');
});

test('a canonical success includes an external appearance field changed during persistence',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'large'});await turn();
 f.external({appearance:{theme:'paper'}});await finish(f,pending);
 assert.equal(theme(f),'paper');assert.equal(size(f),'large');assert.deepEqual(f.data().settings.appearance,f.host().appearance);
});

test('an external change whose notification was consumed during a failed save is read again',async()=>{
 const f=appearanceFixture(),pending=f.change({textSize:'large'});await turn();
 f.external({appearance:{theme:'paper'}});
 const notificationRead=f.refresh();await waitRead();f.reply(1);await notificationRead;
 assert.equal(size(f),'large','pending local work remains previewed');
 f.fail(0);await pending;await finish(f);
 assert.equal(theme(f),'paper');assert.equal(size(f),'default');
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);
 assert.ok(f.calls.filter(call=>call.method==='bootstrap').length>=2,'failure triggers a fresh read even after the notification was consumed');
 noRetry(f,1);
});

test('an appearance reply cannot restore unrelated settings from its earlier snapshot',async()=>{
 const f=appearanceFixture(),appearance=f.change({textSize:'large'});await turn();f.commit(0);await turn();
 const generic=f.generic({model:'newer-model'});await turn();f.commit(1);f.reply(1);await generic;
 assert.equal(f.data().settings.model,'newer-model');f.reply(0);await appearance;
 assert.equal(f.data().settings.model,'newer-model');assert.equal(size(f),'large');noRetry(f,2);
});

for(const kind of ['generic','sounds','rules','spelling']){
 for(const stage of ['pending','settled']){
  test(kind+' snapshot returning after Appearance is '+stage+' preserves the choice',async()=>{
   const f=appearanceFixture();
   const payload=kind==='generic'?{model:'chosen-model'}:kind==='sounds'?{enabled:false,volume:0.25}:kind==='rules'?[]:{enabled:false,languages:['en-US']};
   const operation=f[kind](payload);await turn();f.commit(0);await turn();
   let sourceIndex=0;
   if(kind==='spelling'){f.reply(0);await turn();sourceIndex=1;assert.equal(f.calls[1].method,'bootstrap');}
   const appearanceIndex=f.calls.length,pending=f.change({textSize:'xl'});await turn();
   if(stage==='settled'){f.commit(appearanceIndex);f.reply(appearanceIndex);await pending;}
   f.reply(sourceIndex);await operation;
   assert.equal(size(f),'xl');assert.equal(f.surface.properties.get('--reading-size'),'17.5px');
   await finish(f,pending);assert.deepEqual(f.data().settings.appearance,f.host().appearance);assert.equal(f.error(),'');
   if(kind==='generic')assert.equal(f.data().settings.model,'chosen-model');
   if(kind==='sounds')assert.equal(f.data().settings.sounds.enabled,false);
   if(kind==='rules')assert.deepEqual(f.data().settings.permissionRules,[]);
   if(kind==='spelling'){assert.equal(f.data().settings.spellcheck.enabled,false);assert.deepEqual(f.data().spellcheck.languages,['en-US']);}
   noRetry(f,2);
  });
 }
}

test('theme changes clear the old custom palette before the pending save returns',async()=>{
 const f=appearanceFixture({appearance:{customPalette:palette}}),first=f.change({theme:'paper'});await turn();
 const second=f.change({theme:'verdigris'});
 assert.equal(theme(f),'verdigris');assert.equal(f.data().settings.appearance.customPalette,null);
 assert.equal(f.surface.properties.get('--t-accent'),resolveTheme({theme:'verdigris'}).colors.accent);
 await finish(f,first,second);assert.equal(f.host().appearance.customPalette,null);noRetry(f,2);
});

test('a palette selected after its theme stays attached to that base through acknowledgments',async()=>{
 const f=appearanceFixture({appearance:{theme:'paper'}}),first=f.change({theme:'verdigris'});await turn();
 const second=f.change({customPalette:palette}),third=f.change({textSize:'large'});
 assert.deepEqual(f.data().settings.appearance.customPalette,palette);
 assert.equal(f.surface.properties.get('--t-accent'),palette.colors.accent);
 await finish(f,first,second,third);
 assert.deepEqual(f.host().appearance.customPalette,palette);assert.equal(size(f),'large');noRetry(f,3);
});

test('failed theme and dependent palette saves restore the earlier canonical palette',async()=>{
 const f=appearanceFixture({appearance:{customPalette:palette}}),first=f.change({theme:'paper'});await turn();
 const paper={baseTheme:'paper',colors:{accent:resolveTheme({theme:'paper'}).colors.accent}};
 const second=f.change({customPalette:paper});f.fail(0);await first;
 await finish(f,second);
 assert.equal(theme(f),'verdigris');assert.deepEqual(f.data().settings.appearance.customPalette,palette);
 assert.deepEqual(f.data().settings.appearance,f.host().appearance);assert.equal(f.errors.length,2);noRetry(f,2);
});

test('deferred React setters preserve edit order using captured snapshot commits',async()=>{
 const f=appearanceFixture({deferSetters:true}),read=f.refresh();await waitRead();
 const first=f.change({theme:'paper'}),second=f.change({textSize:'xl'});f.flush();
 assert.equal(theme(f),'paper');assert.equal(size(f),'xl');
 f.reply(0);await read;f.flush();assert.equal(theme(f),'paper');assert.equal(size(f),'xl');
 await finish(f,first,second);assert.deepEqual(f.data().settings.appearance,f.host().appearance);
});

test('a burst keeps the final preview immediate and sends each explicit patch once in order',async()=>{
 const f=appearanceFixture(),pending=[];
 for(let index=0;index<40;index++)pending.push(f.change({textSize:index%2?'xl':'large'}));
 await turn();assert.equal(size(f),'xl');assert.equal(saves(f).length,1);
 for(let index=0;index<40;index++){f.commit(index);f.reply(index);}
 await finish(f,...pending);
 assert.equal(size(f),'xl');assert.equal(f.host().appearance.textSize,'xl');noRetry(f,40);
 assert.deepEqual(saves(f).map(call=>call.payload.appearance.textSize),Array.from({length:40},(_,index)=>index%2?'xl':'large'));
});

test('captured snapshot functions can be replayed without consulting newer tracker mutations',()=>{
 const updates=createAppearanceUpdates(),first=updates.begin({textSize:'large'}),base={appearance:normalizeAppearance()};
 const commit=updates.snapshot({appearance:normalizeAppearance()},updates.read());
 updates.begin({textSize:'xl'});
 assert.equal(commit(base).appearance.textSize,'large');
 updates.finish(first,normalizeAppearance({textSize:'large'}));
 assert.deepEqual(commit(base),commit(base));
});

test('pending patches own copies of nested caller data and settle by identity',()=>{
 const updates=createAppearanceUpdates(),patch={customPalette:plain(palette)};
 const first=updates.begin(patch),second=updates.begin({textSize:'large'});
 patch.customPalette.colors.accent='#ffffff';
 assert.deepEqual(updates.preview().customPalette,palette);
 updates.finish(first,normalizeAppearance({customPalette:palette}));
 updates.finish(first);
 assert.equal(updates.preview().textSize,'large');
 updates.finish(second,normalizeAppearance({customPalette:palette,textSize:'large'}));
 assert.equal(updates.preview().textSize,'large');
});

test('shared refresh imports usage coordination and keeps live usage with a pending appearance save',async()=>{
 const f=appearanceFixture();
 f.usage({codex:{remaining:80}});
 const read=f.refresh();await waitRead();
 assert.equal(f.calls[0]?.method,'bootstrap',f.errors.join('; '));
 const save=f.change({textSize:'xl'});await turn();
 f.usage({codex:{remaining:1}});
 f.reply(0);await read;
 assert.equal(size(f),'xl');
 assert.deepEqual(f.data().usage,{codex:{remaining:1}});
 await finish(f,save);
 assert.equal(f.error(),'');
 assert.equal(size(f),'xl');
 assert.deepEqual(f.data().usage,{codex:{remaining:1}});
});

test('shared refresh cannot restore forgotten usage while retaining other bootstrap fields',async()=>{
 const f=appearanceFixture();f.usage({codex:{remaining:80}});
 f.external({model:'external-model'});
 const read=f.refresh();await waitRead();
 assert.equal(f.calls[0]?.method,'bootstrap',f.errors.join('; '));
 f.usage({});f.reply(0);await read;
 assert.deepEqual(f.data().usage,{});
 assert.equal(f.data().settings.model,'external-model');
 assert.equal(f.error(),'');
});
