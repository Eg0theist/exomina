// In-memory Store interface for tests of plan execution and UI refresh.
// Storage and failure ordering use the production Store in the publication replay.
export function workPlanStore(state, save = async () => {}) {
  return {
    state,
    save,
    async insertWorkPlan(plan) {
      await this.save();
      this.state.workPlans = [plan, ...(this.state.workPlans || [])];
    },
  };
}
