/** Bounded transition schedules. A crash is injected before or after each
 * transition; a second writer is optionally admitted at the same boundary.
 * These are model boundaries, not a claim about power-loss fs durability. */
export const transitions = Object.freeze(['prepared', 'published', 'acknowledged', 'cleaned']);
export function failureSequences() {
  return transitions.flatMap(transition => ['before','after'].flatMap(edge =>
    [false,true].map(secondWriter => ({ transition, edge, secondWriter }))));
}
export function crashInjector(schedule, concurrent = async () => {}) {
  let fired = false;
  return async (transition, edge) => {
    if (!fired && transition === schedule.transition && edge === schedule.edge) {
      fired = true;
      if (schedule.secondWriter) await concurrent();
      throw Object.assign(Error('Injected crash at ' + transition + ':' + edge), { code:'INJECTED_CRASH' });
    }
  };
}
