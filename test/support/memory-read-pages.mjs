import assert from 'node:assert/strict';

export const CAP = 8192;
export const SCOPE = 'first-review';
const TYPED_ARRAYS = new Set(['notes', 'corrections', 'entities', 'facts', 'dependents']);

export async function wire(store, tool, args, scope = SCOPE) {
  const reply = await store.call(tool, args, undefined, scope);
  assert.equal(reply.isError, false, reply.content[0].text);
  const text = reply.content[0].text;
  const bytes = Buffer.byteLength(text);
  assert.ok(bytes <= CAP, tool + ' returned ' + bytes + ' UTF-8 bytes');
  return {text, bytes, page: JSON.parse(text)};
}

export async function collect(store, tool, args, {first, afterFirst} = {}) {
  let reply = first ?? await wire(store, tool, args);
  let peak = reply.bytes, pageCount = 0, typedRows = 0, pending;
  const joined = {}, fragments = new Set(), cursors = new Set();
  const push = (field, values) => {
    joined[field] ??= [];
    joined[field].push(...values);
  };
  for (;;) {
    pageCount++;
    const {nextPageCursor, fragment, ...fields} = reply.page;
    if (nextPageCursor) {
      assert.equal(fields.nextPart, undefined);
      assert.equal(fields.nextCursor, undefined);
      assert.equal(fields.nextOffset, undefined);
      assert.equal(cursors.has(nextPageCursor), false, 'transport must advance');
      cursors.add(nextPageCursor);
    }
    if (fragment) {
      assert.equal(Object.keys(fields).length, 0, 'fragments have their own page');
      assert.ok(fragment.json.length, 'fragment must make progress');
      assert.doesNotMatch(fragment.json, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
      pending ??= {field: fragment.field, text: ''};
      assert.equal(pending.field, fragment.field);
      pending.text += fragment.json;
      if (fragment.final) {
        const value = JSON.parse(pending.text);
        if (TYPED_ARRAYS.has(pending.field)) {
          push(pending.field, [value]);
        } else {
          assert.ok(['note', 'dependencyReview'].includes(pending.field));
          joined[pending.field] = value;
        }
        fragments.add(pending.field);
        pending = undefined;
      }
    } else {
      assert.equal(pending, undefined, 'finish a fragment before sending another row');
      for (const [key, value] of Object.entries(fields)) {
        if (TYPED_ARRAYS.has(key)) {
          typedRows += value.length;
          push(key, value);
        } else {
          joined[key] = value;
        }
      }
    }
    if (!nextPageCursor) {
      assert.equal(pending, undefined);
      return {joined, peak, pageCount, typedRows, fragments};
    }
    if (pageCount === 1 && afterFirst) {
      store = await afterFirst();
    }
    reply = await wire(store, tool, {...args, pageCursor: nextPageCursor});
    peak = Math.max(peak, reply.bytes);
  }
}
