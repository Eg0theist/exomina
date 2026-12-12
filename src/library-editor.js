// A Library editor visit and its edits have separate ownership. Reopening the
// same item is a new visit; editing away and back still advances the revision.
export class LibraryEditor {
  constructor() {
    this.form = null;
    this.visit = {};
    this.revision = 0;
    this.lifetime = 0;
    this.pending = null;
  }
  open(form = null) {
    this.visit = {};
    this.revision = 0;
    this.form = form ? {...form} : null;
    return this.form;
  }
  edit(changes) {
    if (!this.form) return null;
    this.revision++;
    this.form = {...this.form, ...changes};
    return this.form;
  }
  begin() {
    if (this.pending) return null;
    const operation = {lifetime:this.lifetime, visit:this.visit, revision:this.revision, form:this.form && {...this.form}};
    this.pending = operation;
    return operation;
  }
  current(operation) { return this.pending === operation && operation.lifetime === this.lifetime; }
  owns(operation) { return this.current(operation) && operation.visit === this.visit; }
  acknowledge(operation, saved) {
    if (!this.owns(operation) || !this.form) return null;
    if (this.revision === operation.revision) {
      this.form = null;
      return 'closed';
    }
    // Only a surviving visit inherits the confirmed creation's identity. Never
    // replace newer fields with the submitted values or save them automatically.
    this.form = {...this.form, id:saved.id};
    return 'edited';
  }
  finish(operation) {
    if (this.pending !== operation) return false;
    this.pending = null;
    return true;
  }
  dispose() {
    this.lifetime++;
    this.pending = null;
    this.open();
  }
}
