import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, {createRequire, syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const cases = ['capture', 'inspect', 'hidden-input'];

for (const name of cases) {
  test('standalone Browser QA isolates the ' + name + ' profile for each run', t => {
    const allocated = new Set();
    const entry = require.resolve('../scripts/qa-browser-' + name + '.cjs');
    let assigned;
    // Load the actual entry point and intercept its pre-ready Electron setup.
    const app = {
      setPath(key, directory) {
        assert.ok(allocated.has(path.dirname(directory)), key + ' must be run-owned');
        assert.equal(path.basename(directory), 'profile');
        assert.equal(fs.statSync(directory).isDirectory(), true);
        assigned[key] = directory;
      },
      whenReady() {
        return {then: () => ({catch() {}})};
      },
    };
    const load = Module._load;
    t.mock.method(Module, '_load', function(specifier, ...args) {
      return specifier === 'electron' ? {app} : Reflect.apply(load, this, [specifier, ...args]);
    });
    const mkdtemp = fs.mkdtempSync;
    t.mock.method(fs, 'mkdtempSync', prefix => {
      assert.equal(path.dirname(prefix), path.resolve(tmpdir()));
      const output = mkdtemp(prefix);
      allocated.add(output);
      return output;
    });
    const mkdir = fs.mkdirSync;
    t.mock.method(fs, 'mkdirSync', (directory, ...args) => {
      assert.ok(allocated.has(path.dirname(directory)), 'Profile setup must be run-owned');
      return mkdir(directory, ...args);
    });
    syncBuiltinESMExports();

    const run = () => {
      assigned = {};
      delete require.cache[entry];
      require(entry);
      assert.ok(assigned.userData);
      assert.equal(assigned.sessionData, assigned.userData);
      return assigned.userData;
    };
    try {
      const first = run();
      const second = run();
      assert.notEqual(first, second);
      assert.equal(allocated.size, 2);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      delete require.cache[entry];
      for (const directory of allocated) {
        fs.rmSync(directory, {recursive: true, force: true});
      }
    }
  });
}
