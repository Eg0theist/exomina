/** Records completion of the bundled client's metadata check, not a promise
 * that every upstream model or account entitlement is available. */
export class ModelChoiceCheck{
 constructor({load,apply,now=()=>new Date().toISOString(),generation=()=>0}){Object.assign(this,{load,apply,now,generation});this.state={status:'idle',checkedAt:null,counts:{},error:null};this.pending=null;}
 view(){return {...this.state,counts:{...this.state.counts}};}
 refresh({ force = false, maxAgeMs = 0 } = {}) {
  if (this.pending) {
   return this.pending;
  }
  if (!force && maxAgeMs > 0 && this.state.status === 'ready' && this.state.checkedAt) {
   const age = Date.parse(this.now()) - Date.parse(this.state.checkedAt);
   if (age >= 0 && age < maxAgeMs) {
    return Promise.resolve(this.view());
   }
  }
  const loadOptions = force || maxAgeMs > 0 ? { refresh: true } : undefined;
  this.state = {...this.state, status: 'checking', error: null};
  this.pending = Promise.resolve().then(async () => {
   try {
    for (let attempt = 0; attempt < 3; attempt++) {
     const generation = this.generation();
     const models = loadOptions ? await this.load(loadOptions) : await this.load();
     if (this.generation() !== generation) {
      continue;
     }
     if (!models || typeof models !== 'object' || Array.isArray(models)) {
      throw Error('The model check returned no catalogue.');
     }
     const checked = Object.fromEntries(Object.entries(models)
      .filter(([, rows]) => Array.isArray(rows))
      .map(([id, rows]) => [id, rows.filter(row => row && typeof row.id === 'string')]));
     const counts = Object.fromEntries(Object.entries(checked)
      .map(([id, rows]) => [id, rows.length]));
     this.apply(checked);
     this.state = {status: 'ready', checkedAt: this.now(), counts, error: null};
     return this.view();
    }
    throw Error('The connection kept changing during the model check.');
   } catch {
    this.state = {...this.state, status: 'failed',
     error: 'The model check did not finish. Previously reported choices remain available.'};
    return this.view();
   } finally {
    // A refresh for a replacement runtime can start as soon as this one publishes.
    this.pending = null;
   }
  });
  return this.pending;
 }
}
