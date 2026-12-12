// Shared coverage contract for the rendered QA runners. A successful fixture
// must have run exactly its requested journeys; empty coverage is never success.
export function createJourneySelection(names, only = null) {
  const validName = name => typeof name === 'string' && name.length > 0 && name.trim() === name;
  if (!Array.isArray(names) || names.length === 0 || !Array.from(names).every(validName) || new Set(names).size !== names.length)
    throw Error('Rendered QA requires unique, nonempty journey names.');
  const known = new Set(names);
  const requested = only === null || only === undefined ? [...names] : typeof only === 'string' ? [only] : Array.isArray(only) ? [...only] : null;
  if (!requested || requested.length === 0 || !requested.every(validName))
    throw Error('Select a journey name or a nonempty array of journey names; omit only to run all journeys.');
  if (new Set(requested).size !== requested.length)
    throw Error('Rendered QA selection contains duplicate journey names.');
  const unknown = requested.filter(name => !known.has(name));
  if (unknown.length)
    throw Error('Unknown rendered QA journey: ' + unknown.join(', ') + '. Available: ' + names.join(', '));
  // Keep fixture execution order, regardless of the order of a subset request.
  const expected = Object.freeze(names.filter(name => requested.includes(name)));
  const selected = new Set(expected), started = new Set();
  return Object.freeze({
    expected,
    begin(name) {
      if (!known.has(name)) throw Error('Unregistered rendered QA journey: ' + name);
      if (!selected.has(name)) return false;
      if (started.has(name)) throw Error('Rendered QA journey started twice: ' + name);
      started.add(name);
      return true;
    },
    finish(checks) {
      const completed = Object.keys(checks);
      const missing = expected.filter(name => !started.has(name) || !Object.hasOwn(checks, name));
      const extra = completed.filter(name => !selected.has(name));
      if (missing.length || extra.length)
        throw Error('Rendered QA coverage mismatch.' + (missing.length ? ' Missing: ' + missing.join(', ') + '.' : '') + (extra.length ? ' Unexpected: ' + extra.join(', ') + '.' : ''));
      return expected.every(name => checks[name]?.passed === true);
    }
  });
}
