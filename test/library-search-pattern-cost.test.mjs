import test from 'node:test';
import assert from 'node:assert/strict';
import {LibrarySearch} from '../desktop/library-search.mjs';

const message = content => ({role: 'assistant', content});

test('concurrent library searches each compile one literal matcher', async () => {
  const conversations = [
    {
      id: 'first',
      title: 'Synthetic records',
      messages: [
        ...Array.from({length: 128}, (_, row) => message('Generated item ' + row)),
        message('prefix SIGNAL-[A] and Index? record')
      ]
    },
    {
      id: 'second',
      title: 'Synthetic labels',
      messages: [message('Signal-[a]'), message('INDEX?')]
    },
    {
      id: 'third',
      title: 'Index? catalogue',
      messages: [message('Unused body')]
    }
  ];
  const service = new LibrarySearch({
    getConversations: () => conversations,
    scheduling: {maxSteps: 16}
  });

  // Count constructions only during the two service requests.
  const NativeRegExp = globalThis.RegExp;
  let compiled = 0;
  globalThis.RegExp = new Proxy(NativeRegExp, {
    construct(target, args, newTarget) {
      if (args[1] === 'giu') {
        compiled++;
      }
      return Reflect.construct(target, args, newTarget);
    }
  });
  let signal, index;
  try {
    [signal, index] = await Promise.all([
      service.search({}, {requestId: 'signal-search', query: 'signal-[a]'}),
      service.search({}, {requestId: 'index-search', query: 'Index?'})
    ]);
  } finally {
    globalThis.RegExp = NativeRegExp;
  }

  const hits = result => result.results.map(item => [
    item.chat.id, item.messageIndex, item.start, item.end, item.titleMatch
  ]);
  assert.deepEqual(hits(signal), [
    ['first', 128, 7, 17, false],
    ['second', 0, 0, 10, false]
  ]);
  assert.deepEqual(hits(index), [
    ['first', 128, 22, 28, false],
    ['second', 1, 0, 6, false],
    ['third', null, undefined, undefined, true]
  ]);
  assert.equal(compiled, 2, 'Only one matcher per request');
});
