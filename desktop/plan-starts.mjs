// An in-process capability: IPC payloads cannot manufacture a plan-owned start.
export const PLAN_START = Symbol('plan start');
export const planStartWithdrawn=(attempt,error)=>error?.code==='PLAN_START_STOPPED'&&!attempt.everBound;
export function captureStartFields(step,fields){const before=Object.fromEntries(fields.filter(key=>Object.hasOwn(step,key)).map(key=>[key,step[key]]));return()=>{for(const key of fields)delete step[key];Object.assign(step,before);};}
export function isPlanStart(payload) { return !!payload?.[PLAN_START]; }
export function assertPlanStart(payload) { payload?.[PLAN_START]?.assert(); }
export function assertPlanChatIdle(payload,isActive) { if(payload?.[PLAN_START]){assertPlanStart(payload);if(payload.conversationId&&isActive(payload.conversationId))throw Error('The plan chat is already running. No follow-up was sent.');} }
export function bindPlanStart(payload, execution) { payload?.[PLAN_START]?.bind(execution); }
export function bindPlanExecution(payload,{conversationId,run,active,cancel}) {
  bindPlanStart(payload,{conversationId,cancel:()=>{if(active.get(conversationId)===run)return cancel(conversationId);}});
}
export function finishPlanExecution(payload) { payload?.[PLAN_START]?.finishExecution(); }

/** Startup settlement and execution authority are separate. A returned chat ID
 * does not settle startup until the plan has recorded and saved its handoff.
 * Cancellation handles belong to exact executions, never a later turn by ID.
 */
export class PlanStarts {
  constructor({current}) { this.current=current; this.records=new Map(); this.closed=false; }
  key(plan,step,kind) { return plan.id+'\0'+step.id+'\0'+kind; }
  begin(plan,step,kind,{running=false}={}) {
    if(this.closed)throw Error('Work plans have closed.');
    const key=this.key(plan,step,kind),previous=this.records.get(key);
    if(previous?.pending)throw Error('Wait for the pending plan start to settle.');
    previous?.revoke();
    const owner=this;
    const attempt={plan,step,kind,pending:true,revoked:false,execution:null,ended:false,
      valid(){return !owner.closed&&!this.revoked&&!this.ended&&owner.records.get(key)===this&&owner.current(plan.id)===plan&&(!running||plan.phase==='running');},
      assert(){if(!this.valid())throw Object.assign(Error('This plan start was stopped. No further request is authorized.'),{code:'PLAN_START_STOPPED'});},
      bind(execution){
        if(this.everBound)throw Error('This plan start already owns an execution.');
        this.execution=execution;this.everBound=true;this.conversationId=execution.conversationId;
        if(!this.valid()){this.cancel();this.assert();}
      },
      cancel(){
        const execution=this.execution;
        if(!execution||execution.cancelled)return;
        execution.cancelled=true;
        try{Promise.resolve(execution.cancel()).catch(()=>{});}catch{/* Authority stays revoked if cancellation fails. */}
      },
      revoke(){this.revoked=true;this.cancel();},
      settle(){this.pending=false;},
      finishExecution(){this.ended=true;this.execution=null;},
    };
    this.records.set(key,attempt);return attempt;
  }
  pending(id) { return [...this.records.values()].some(item=>item.plan.id===id&&item.pending); }
  bound(id,step,kind) { return !!this.records.get(id+'\0'+step.id+'\0'+kind)?.execution&&!this.records.get(id+'\0'+step.id+'\0'+kind).execution.cancelled; }
  revokePlan(id) {
    const items=[...this.records.values()].filter(item=>item.plan.id===id);
    // Revoke the complete set before invoking reentrant cancellation callbacks.
    for(const item of items)item.revoked=true;
    for(const item of items)item.cancel();
  }
  revokeStep(id,step) {
    const items=[...this.records.values()].filter(item=>item.plan.id===id&&item.step===step);
    for(const item of items)item.revoked=true;
    for(const item of items)item.cancel();
  }
  forget(id) { this.revokePlan(id);for(const [key,item] of this.records)if(item.plan.id===id&&!item.pending)this.records.delete(key); }
  close() { this.closed=true;const items=[...this.records.values()];for(const item of items)item.revoked=true;for(const item of items)item.cancel(); }
}
