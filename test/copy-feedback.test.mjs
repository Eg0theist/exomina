import test from 'node:test';
import assert from 'node:assert/strict';
import {copyButtonFixture} from './support/copy-button-fixture.mjs';

const guidance = /copy failed.*select the text.*copy it/i;
function failed(output) {
  assert.notEqual(output.label, 'Copied', 'a failed attempt never keeps stale success');
  assert.match(output.failure || '', guidance);
  assert.equal(output.title, output.failure);
  assert.equal(output.role, 'alert', 'failure has an announcement');
  assert.equal(output.alertSibling, true, 'alert is outside the button accessibility subtree');
}

for (const [label, className] of [['Copy reply','labelled'],['Copy message',''],['Copy code','labelled']]) {
  for (const [reason, outcome] of [['false', false], ['exception', Error('Synthetic command denial')]]) {
    test(label + ' explains an initial ' + reason + ' without claiming success', () => {
      const f = copyButtonFixture({label, className});
      failed(f.click(outcome)); assert.equal(f.timerCount, 0);
      failed(f.advance(10000));
    });
  }
}

for (const [reason, outcome] of [['false', false], ['exception', Error('Synthetic command denial')]]) {
  test('failed retry after success replaces Copied immediately (' + reason + ')', () => {
    const f = copyButtonFixture({label:'Copy reply',className:'labelled'});
    assert.equal(f.click(true).label, 'Copied');
    f.advance(100); failed(f.click(outcome));
    assert.equal(f.timerCount, 0, 'earlier success reset is cancelled');
    failed(f.advance(1300)); failed(f.advance(10000));
  });
}

test('successful retry replaces the failure and resets after exactly 1400ms', () => {
  const f = copyButtonFixture({label:'Copy message'});
  failed(f.click(false));
  assert.equal(f.click(true).label, 'Copied');
  assert.notEqual(f.output.role, 'alert');
  assert.equal(f.timerCount, 1);
  assert.equal(f.advance(1399).label, 'Copied');
  assert.equal(f.advance(1).label, 'Copy message');
  assert.equal(f.output.visible, null, 'ordinary icon-only labels stay compact');
  assert.equal(f.timerCount, 0);
});

test('repeated successful copies keep only the latest success deadline', () => {
  const f = copyButtonFixture({label:'Copy code',className:'labelled'});
  f.click(true); f.advance(1000); f.click(true);
  assert.equal(f.timerCount, 1);
  assert.equal(f.advance(400).label, 'Copied', 'first deadline cannot clear latest success');
  assert.equal(f.advance(999).label, 'Copied');
  assert.equal(f.advance(1).visible, 'Copy code');
});

test('changing copied content clears feedback and pending timers', () => {
  for (const outcome of [true, false]) {
    const f = copyButtonFixture({text:'Old message',label:'Copy reply',className:'labelled'});
    f.click(outcome);
    assert.equal(f.change({text:'New message'}).label, 'Copy reply');
    assert.equal(f.output.visible, 'Copy reply'); assert.notEqual(f.output.role, 'alert');
    assert.equal(f.timerCount, 0);
    f.advance(5000); f.click(true);
    assert.equal(f.calls.filter(call => call[0] === 'select').at(-1)[1], 'New message');
  }
});

test('unmount removes the reset without any later state update', () => {
  const f = copyButtonFixture();
  f.click(true); assert.equal(f.timerCount, 1);
  f.unmount(); assert.equal(f.timerCount, 0);
  f.advance(5000);
});

test('ordinary success retains the requested label and exact success duration', () => {
  const f = copyButtonFixture({label:'Copy reply',className:'labelled'});
  assert.equal(f.output.label, 'Copy reply');
  assert.equal(f.click(true).visible, 'Copied');
  assert.equal(f.advance(1399).title, 'Copied');
  assert.equal(f.advance(1).visible, 'Copy reply');
});

test('the original owner-document plain-text copy and cleanup path stays intact', () => {
  for (const text of ['Reply\nwith lines', 'Grüße 🦊\u0000\uD800', '<script>literal text</script>']) {
    for (const outcome of [true, false, Error('Synthetic command denial')]) {
      const f = copyButtonFixture({text});
      f.click(outcome);
      assert.deepEqual(f.calls.map(call => call[0]), ['append','select','copy','remove','focus']);
      assert.equal(f.calls[1][1], text, 'clipboard input is unchanged');
      assert.equal(f.calls[2][1], 'copy');
      assert.equal(f.calls[4][1], true, 'focus restoration does not scroll');
    }
  }
});
