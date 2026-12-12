// Synchronous ownership for the Settings trigger editor, actions and status reads.
// React renders these values; no deferred effect copies drafts into this controller.
export class TriggerSettingsState {
  constructor() {
    this.form = null;
    this.visit = {};
    this.revision = 0;
    this.lifetime = 0;
    this.statusRevision = 0;
    this.pending = null;
    this.interrupt = null;
  }
  open(form = null) {
    this.visit = {};
    this.revision = 0;
    this.form = form ? {...form} : null;
    return this.form;
  }
  edit(patch) {
    if (!this.form) return null;
    this.revision++;
    this.form = {...this.form, ...patch};
    return this.form;
  }
  begin(kind = 'panel', interrupt = false) {
    const slot = interrupt ? 'interrupt' : 'pending';
    if (this[slot] || (!interrupt && this.interrupt)) return null;
    const operation = {kind, slot, lifetime:this.lifetime, visit:this.visit, revision:this.revision, form:this.form && {...this.form}};
    this[slot] = operation;
    return operation;
  }
  current(operation) { return this[operation.slot] === operation && operation.lifetime === this.lifetime; }
  owns(operation) { return this.current(operation) && operation.visit === this.visit; }
  acknowledge(operation, saved) {
    if (!this.owns(operation) || !this.form) return null;
    if (this.revision === operation.revision) {
      this.form = null;
      return 'closed';
    }
    this.form = {...this.form, id:saved.id};
    return 'edited';
  }
  chooseFolder(operation, folder) {
    if (!folder || !this.owns(operation) || !this.form) return false;
    this.edit({folder});
    return true;
  }
  finish(operation) {
    if (!this.current(operation)) return false;
    this[operation.slot] = null;
    return true;
  }
  beginStatus() { return {lifetime:this.lifetime, revision:++this.statusRevision}; }
  acceptsStatus(ticket) { return ticket.lifetime === this.lifetime && ticket.revision === this.statusRevision; }
  invalidateStatus() { this.statusRevision++; }
  dispose() {
    this.lifetime++;
    this.invalidateStatus();
    this.pending = null;
    this.interrupt = null;
    this.open();
  }
}
