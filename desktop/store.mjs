import {mkdir} from 'node:fs/promises';
import {readRecoverableState,removeOrphanedTemps,durableReplace,backupState,backupFromFile,validateState,parseState,serializeState,digestChunks} from './durable-state.mjs';
import {JOURNAL,JOURNAL_PREVIOUS,scanState,diffState,applyJournal,readJournal,resolveJournalBackup,trimJournal,appendJournal,startJournal,retireJournal,removePreviousJournal,orphanJournal,emptyCache,writeDigests,readDigests} from './state-journal.mjs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {orderedPins} from './chat-management.mjs';
/** Retire the removed connection while retaining original messages and their provider attribution. */
export function retireGeminiCli(state){
  let changed=0;
  const migrateSelection=value=>{if(value?.provider==='gemini-cli'){Object.assign(value,{provider:'antigravity',model:'auto',effort:'',speed:''});changed++;}};
  migrateSelection(state.settings);
  for(const c of state.conversations||[]){
    if(c.provider==='gemini-cli'){c.provider='antigravity';changed++;}
    migrateSelection(c.selection);
    for(const field of ['sessions','sessionSeen','contextSent','selections'])for(const key of Object.keys(c[field]||{}))if(key.split(':')[0]==='gemini-cli'){delete c[field][key];changed++;}
  }
  for(const task of state.schedules||[])migrateSelection(task);
  const prefs=state.settings?.modelPreferences;
  if(prefs?.models&&Object.hasOwn(prefs.models,'gemini-cli')){delete prefs.models['gemini-cli'];changed++;}
  if(Array.isArray(prefs?.hiddenProviders)&&prefs.hiddenProviders.includes('gemini-cli')){prefs.hiddenProviders=prefs.hiddenProviders.filter(id=>id!=='gemini-cli');changed++;}
  if(Array.isArray(prefs?.fallback?.targets)&&prefs.fallback.targets.some(item=>item?.provider==='gemini-cli')){prefs.fallback.targets=prefs.fallback.targets.filter(item=>item?.provider!=='gemini-cli');changed++;}
  return changed?['gemini-cli']:[];
}
// Connections that were taken out of Exomina, with the connection their chats and settings continue with.
export const REMOVED_PROVIDERS=Object.freeze({'kimi-code':'codex',copilot:'codex',deepseek:'codex',qwen:'codex',kimi:'codex',zai:'codex',minimax:'codex',mistral:'codex',openrouter:'codex',ollama:'codex',custom:'codex'});
const replacement=id=>typeof id==='string'&&Object.hasOwn(REMOVED_PROVIDERS,id)?REMOVED_PROVIDERS[id]:null;
/** Moves chats, defaults, schedules and picker preferences off removed connections. Message attribution stays as it was. */
export function retireRemovedProviders(state){
  const found=new Set();
  const migrate=value=>{const to=replacement(value?.provider);if(to){found.add(value.provider);Object.assign(value,{provider:to,model:'auto',effort:'',speed:''});}};
  migrate(state.settings);
  for(const c of state.conversations||[]){
    const to=replacement(c.provider);if(to){found.add(c.provider);c.provider=to;}
    migrate(c.selection);
    for(const field of ['sessions','sessionSeen','contextSent','selections'])for(const key of Object.keys(c[field]||{}))if(replacement(key.split(':')[0])){found.add(key.split(':')[0]);delete c[field][key];}
  }
  for(const task of state.schedules||[])migrate(task);
  const prefs=state.settings?.modelPreferences;
  if(prefs?.models)for(const id of Object.keys(prefs.models))if(replacement(id)){found.add(id);delete prefs.models[id];}
  if(Array.isArray(prefs?.hiddenProviders)&&prefs.hiddenProviders.some(replacement)){prefs.hiddenProviders.filter(replacement).forEach(id=>found.add(id));prefs.hiddenProviders=prefs.hiddenProviders.filter(id=>!replacement(id));}
  if(Array.isArray(prefs?.fallback?.targets)&&prefs.fallback.targets.some(item=>replacement(item?.provider))){prefs.fallback.targets.filter(item=>replacement(item?.provider)).forEach(item=>found.add(item.provider));prefs.fallback.targets=prefs.fallback.targets.filter(item=>!replacement(item?.provider));}
  return [...found];
}
// A full snapshot replaces the journal when it has grown this large or old.
const JOURNAL_BYTES=48*1048576,JOURNAL_AGE_MS=30*60000,ABORTS_TOLERATED=3;
const temporaryChat=c=>c?.private===true;

export function assertWorkPlanCapacity(plans) {
  if (plans.length >= 100) throw Error('Remove an older plan before saving another.');
}

export class Store{
  /** journal: save changes as small appended entries between full snapshots
   * (see state-journal.mjs). Without it every save rewrites state.json. */
  constructor(dir,{workspace=path.join(dir,'workspace'),journal=false,journalBytes=JOURNAL_BYTES,journalAgeMs=JOURNAL_AGE_MS,writeState=durableReplace,writeBackup=(dir,previous)=>previous?.file?backupFromFile(dir,previous.file,previous.digest):backupState(dir,previous)}={}){this.dir=dir;this.writeState=writeState;this.writeBackup=writeBackup;
    this.journal=journal===true;this.journalLimit=journalBytes;this.journalAgeMs=journalAgeMs;this.cache=emptyCache();this.journalReady=false;this.needsSnapshot=false;this.purgeJournal=false;this.journalBytes=0;this.journalBatches=0;this.journalAppends=0;this.lastSnapshotAt=0;this.journalNotice=null;this.completedWrites=0;this.queue=Promise.resolve();this.state={settings:{provider:'codex',model:'',effort:'',closeToTray:true,memoryEnabled:true,memoryCapture:'automatic',chatMemoryEnabled:true,chatMemorySummaries:true,desktopEnabled:false,browserEnabled:false,cuaDriverPath:'',workspace,additionalWorkspaces:[],permissionMode:'ask',permissionRules:[],spellcheck:{enabled:true,languages:[]},autoTitle:true},conversations:[]}
    this.writeTurns = 0;
    this.saveBatch = null;
    this.writeBlocked = null;
    this.journalHeader = null;
  }
  async init(){
    await mkdir(this.dir,{recursive:true});this.removedTemps=await removeOrphanedTemps(this.dir);
    const loaded=await readRecoverableState(this.dir,{resolveBackup:this.journal?(backup,readOlder)=>resolveJournalBackup(this.dir,backup,readOlder):undefined});
    if(this.journal)await this.openJournal(loaded);
    if(loaded.state)this.state={...this.state,...loaded.state,settings:{...this.state.settings,...loaded.state.settings}};
    this.lastDurableHash=loaded.hash!==undefined?loaded.hash:loaded.text===null?null:createHash('sha256').update(loaded.text).digest('hex');this.recovery=loaded.recovery;this.lastBackupAt=0;
    orderedPins(this.state.conversations);
    await mkdir(this.state.settings.workspace,{recursive:true});this.retiredProviders=[...retireGeminiCli(this.state),...retireRemovedProviders(this.state)];
  }
  /** Continues the journal that belongs to the loaded snapshot, and records
   * what is durable so later saves can tell what changed. */
  async openJournal(loaded){
    const file=path.join(this.dir,JOURNAL),hash=loaded.hash=loaded.text===null?null:createHash('sha256').update(loaded.text).digest('hex');
    if (!loaded.state) {
      return;
    }
    let replayed=false;
    const apply=batches=>{replayed=true;try{applyJournal(loaded.state,batches);validateState(loaded.state);return true;}catch{loaded.state=parseState(loaded.text);return false;}};
    const setAside=async reason=>{this.journalNotice={reason,file:await orphanJournal(this.dir)};};
    const current=await readJournal(file);
    if(current){
      if(loaded.replayedCurrent){
        // Recovery already wrote the readable active changes into primary.
        await orphanJournal(this.dir);
      }else if(current.header?.base===hash){
        if(current.batches.length&&!apply(current.batches))await setAside('unreadable');
        else{if(current.damaged)await trimJournal(file,current.validBytes);this.journalHeader=current.header;this.journalReady=true;this.journalBytes=current.validBytes;this.journalBatches=current.batches.length;}
      }else if(current.batches.length)await setAside('other-snapshot');
    }else{
      // The journal was moved aside for a snapshot that was never written.
      const earlier=await readJournal(path.join(this.dir,JOURNAL_PREVIOUS));
      if(earlier?.header?.base===hash&&earlier.batches.length){apply(earlier.batches);this.needsSnapshot=true;}
    }
    if(loaded.state.conversations?.some(c=>c.messages.some(m=>typeof m?.id!=='string')))this.needsSnapshot=true;
    // Digests saved with this exact snapshot spare a pass over the whole library.
    const stored=replayed||this.needsSnapshot?null:await readDigests(this.dir,hash,loaded.state);
    this.cache=stored||(await scanState(loaded.state,{omit:temporaryChat})).cache;
    if(!this.journalReady&&!this.needsSnapshot)await this.resetJournal(hash);
    if(!stored&&!replayed&&!this.needsSnapshot)await writeDigests(this.dir,hash,this.cache).catch(()=>{});
    this.lastSnapshotAt=this.journalBatches?0:Date.now();
  }

  async resetJournal(base,previous=null){
    this.journalBytes=await startJournal(this.dir,{base,previous});
    this.journalHeader={base,previous};
    this.journalBatches=0;
    this.journalReady=true;
  }
  /** One durable step. Returns 'aborted' when a full comparison gave way to a
   * waiting recent save. */
  async journalPass(recent, { state = this.state, publication, shouldAbort } = {}) {
    for (const c of state.conversations) for (const m of c.messages) m.id ??= randomUUID();
    validateState(state);
    if (!this.journalReady || this.needsSnapshot) return this.snapshotPass(state, publication);
    const result = await diffState(state, this.cache, { omit: temporaryChat, recent, shouldAbort });
    if (result.aborted) return 'aborted';
    if (result.snapshot) {
      this.purgeJournal ||= result.purge === true;
      return this.snapshotPass(state, publication);
    }
    if (result.ops.length) {
      const file = path.join(this.dir, JOURNAL);
      const committed = bytes => {
        this.journalBytes += bytes;
        result.commit();
        this.journalBatches++;
        this.journalAppends++;
        publication?.confirmed();
      };
      try {
        if (publication) {
          publication.begin();
          await appendJournal(file, result.ops, { notPublished: publication.notPublished, committed });
        } else committed(await appendJournal(file, result.ops));
      } catch (error) {
        this.needsSnapshot = true;
        throw error;
      }
    }
    if (!recent && this.journalBatches && (this.journalBytes > this.journalLimit || Date.now() - this.lastSnapshotAt > this.journalAgeMs)) {
      return this.snapshotPass(state, publication);
    }
  }

  /** Writes the complete library and starts an empty journal for it. */
  async snapshotPass(state = this.state, publication) {
    this.needsSnapshot = true;
    const { chunks, cache } = await scanState(state, { omit: temporaryChat, collect: true });
    const digest = await digestChunks(chunks), previous = this.lastDurableHash;
    const changed = digest !== previous;
    this.journalReady = false;
    // An unchanged primary keeps the same lineage. Replacing the active
    // header in place keeps the journal leading from the previous snapshot.
    if (changed || this.purgeJournal) await retireJournal(this.dir);
    if (changed) {
      await this.writeSnapshotBackup(chunks, state);
      await this.replaceSnapshot(chunks, digest, publication);
    }
    // Deleted text must not stay behind in the journal that held it.
    if (this.purgeJournal) await removePreviousJournal(this.dir);
    const parent = this.journalHeader?.base === digest ? this.journalHeader.previous : null;
    await this.resetJournal(digest, changed ? previous : parent);
    this.cache = cache;
    this.needsSnapshot = cache.incomplete;
    this.purgeJournal = false;
    this.lastSnapshotAt = Date.now();
    // The cache keeps changing with later saves. Save it while it describes this snapshot.
    await writeDigests(this.dir, digest, cache).catch(() => {});
  }

  async writeSnapshotBackup(chunks, state) {
    const previous = this.lastDurableHash;
    if (previous !== null) {
      await this.writeBackup(this.dir, { file: path.join(this.dir, 'state.json'), digest: previous });
      return;
    }
    // A first backup can be recovered even if replacement of state.json fails.
    // In a staged write it must contain only the live, unstaged library.
    const fallback = state === this.state ? chunks : await serializeState(this.state, { omit: temporaryChat });
    await this.writeBackup(this.dir, fallback);
  }

  async replaceSnapshot(chunks, digest, publication) {
    const file = path.join(this.dir, 'state.json');
    const committed = () => {
      if (this.lastDurableHash === digest) return;
      this.lastDurableHash = digest;
      this.completedWrites++;
      publication?.confirmed();
    };
    if (publication) {
      publication.begin();
      await this.writeState(file, chunks, { notPublished: publication.notPublished, committed });
    } else await this.writeState(file, chunks);
    committed();
  }

  async saveSnapshot(state, publication) {
    validateState(state);
    // Serializing, hashing and writing yield between slices so large libraries
    // do not freeze keyboard input. Private chats stay in memory.
    const chunks = await serializeState(state, { omit: temporaryChat });
    const digest = await digestChunks(chunks);
    if (digest === this.lastDurableHash) return;
    if (!this.lastBackupAt || Date.now() - this.lastBackupAt >= 30000) {
      await this.writeSnapshotBackup(chunks, state);
      this.lastBackupAt = Date.now();
    }
    await this.replaceSnapshot(chunks, digest, publication);
  }

  /** Ordinary drains still batch saves. A staged mutation has its own turn
   * and its own result, so an unrelated caller cannot publish it or inherit
   * its failure. queue also covers staged writes when the app checkpoints. */
  get saving() { return this.writeTurns > 0; }
  get pendingSave() { return this.journal ? this.saving : this.writeTurns > 1 || this.saveBatch?.dirty === true; }

  enqueueWrite(write) {
    this.writeTurns++;
    this.queue = this.queue.catch(() => {}).then(write).finally(() => { this.writeTurns--; });
    return this.queue;
  }

  insertWorkPlan(plan) {
    if (this.writeBlocked) return Promise.reject(this.writeBlocked);
    // Seal the previous batch. Later saves queue behind this plan while the
    // existing writer finishes its already admitted work.
    this.saveBatch = null;
    return this.enqueueWrite(async () => {
      if (this.writeBlocked) throw this.writeBlocked;
      const plans = this.state.workPlans || [];
      assertWorkPlanCapacity(plans);
      if (plan.projectId && !this.state.projects?.some(project => project.id === plan.projectId)) {
        throw Error('Project not found.');
      }
      if (plan.source && !this.state.conversations.some(chat => chat.id === plan.source.conversationId && !temporaryChat(chat))) {
        throw Error('Choose a finished, saved chat to include.');
      }
      this.normalizeForSave();
      const staged = { ...this.state, workPlans: [plan, ...plans] };
      let published = false, uncertain = false;
      const publication = {
        begin: () => { uncertain = true; },
        notPublished: () => { uncertain = false; },
        confirmed: () => { published = true; uncertain = false; },
      };
      try {
        if (this.journal) await this.journalPass(false, { state: staged, publication });
        else await this.saveSnapshot(staged, publication);
      } catch (error) {
        if (uncertain) {
          const message = published
            ? 'The work plan was saved, but a later storage write could not be confirmed. Restart Exomina before saving again.'
            : 'Could not confirm whether the work plan was saved. Restart Exomina and check Work Plans before trying again.';
          this.writeBlocked = Error(message, { cause: error });
        }
        if (!published) throw this.writeBlocked || error;
        // The append or replacement already committed the plan. Maintenance
        // failure belongs to the writer, and does not turn Save into a retry.
        console.warn('[storage] Work plan saved. Storage maintenance did not finish.', error?.code || '');
      }
      if (!published) throw Error('The work plan was not published.');
      // Other entries can change while the disk write is in flight. Preserve
      // the current live list and prepend only the newly committed record.
      this.state.workPlans = [plan, ...(this.state.workPlans || [])];
    });
  }

  saveJournaled(recent) {
    if (!this.saveBatch) {
      const batch = { recent: [], full: [], fullDue: false, interruptFull: false, aborts: 0 };
      this.saveBatch = batch;
      this.enqueueWrite(async () => {
        try {
          while (batch.recent.length || batch.full.length || batch.fullDue) {
            const recentTurn = batch.recent.length > 0;
            const waiting = (recentTurn ? batch.recent : batch.full).splice(0);
            if (recentTurn) batch.interruptFull = false;
            else batch.fullDue = false;
            try {
              if (this.writeBlocked) throw this.writeBlocked;
              const shouldAbort = !recentTurn ? () => batch.interruptFull && batch.aborts < ABORTS_TOLERATED : undefined;
              if (await this.journalPass(recentTurn, { shouldAbort }) === 'aborted') {
                batch.aborts++;
                batch.full.unshift(...waiting);
                batch.fullDue = true;
                continue;
              }
              // Older message bodies were not compared; the full pass owes that.
              if (recentTurn) batch.fullDue = true;
              else batch.aborts = 0;
              for (const item of waiting) item.resolve();
            } catch (error) {
              for (const item of waiting) item.reject(error);
            }
          }
        } finally {
          if (this.saveBatch === batch) this.saveBatch = null;
        }
      });
    }
    const batch = this.saveBatch;
    if (recent) batch.interruptFull = true;
    return new Promise((resolve, reject) => (recent ? batch.recent : batch.full).push({ resolve, reject }));
  }
  /** Brings state.json fully up to date, for a clean exit: an older build
   * reads only that file. */
  async checkpoint() {
    await this.queue.catch(() => {});
    if (!this.journal || (!this.journalBatches && !this.needsSnapshot)) {
      return;
    }
    this.needsSnapshot = true;
    await this.save();
  }
  normalizeForSave(){
    // Some callers inspect the live state before awaiting the durable write.
    retireGeminiCli(this.state);retireRemovedProviders(this.state);for(const c of this.state.conversations)for(const m of c.messages)m.id??=randomUUID();
    validateState(this.state);
  }
  /** recent: resolve once new and recent messages, chat details and settings
   * are durable. Everything else is still compared right afterwards. */
  save({ recent = false } = {}) {
    if (this.writeBlocked) return Promise.reject(this.writeBlocked);
    this.normalizeForSave();
    if (this.journal) return this.saveJournaled(recent === true);
    if (this.saveBatch) {
      this.saveBatch.dirty = true;
      return this.saveBatch.promise;
    }
    const batch = { dirty: true, promise: null };
    this.saveBatch = batch;
    batch.promise = this.enqueueWrite(async () => {
      try {
        // Keep one active snapshot and a dirty flag rather than buffering a
        // new serialized library for every event.
        while (batch.dirty) {
          batch.dirty = false;
          if (this.writeBlocked) throw this.writeBlocked;
          await this.saveSnapshot(this.state);
        }
      } finally {
        if (this.saveBatch === batch) this.saveBatch = null;
      }
    });
    return batch.promise;
  }
  conversation(id){const c=this.state.conversations.find(c=>c.id===id);if(!c)throw Error('Chat not found');return c}
  create(provider,{isPrivate=false}={}){const c={id:randomUUID(),title:isPrivate?'Temporary chat':'New chat',titleSource:isPrivate?'manual':'pending',pinned:false,archived:false,provider,updatedAt:new Date().toISOString(),messages:[],sessions:{},...(isPrivate?{private:true}:{})};this.state.conversations.unshift(c);return c}
}
