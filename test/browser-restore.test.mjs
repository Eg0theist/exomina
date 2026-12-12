import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatBrowser } from '../desktop/browser-pages.mjs';

const firstTab = 3;
const savedTabs = Array.from({ length: 8 }, (_, index) => ({
  url: `https://example.test/report-${index}`,
  title: `Saved report ${index}`,
}));
const initial = { ...savedTabs[firstTab], tabs: savedTabs, activeTab: firstTab };

function fixture(t, { saved = initial, hold = false, approve = async () => true } = {}) {
  const views = [], loads = [], events = [], calls = [];
  let snapshot = structuredClone(saved);
  const browser = new ChatBrowser({
    getSaved: () => snapshot,
    saveState: (_id, state) => { snapshot = structuredClone(state); },
    emit: event => events.push(event),
    approve,
    createPage: (_id, emit) => {
      let state = { url: '', title: '', loading: false };
      const view = {
        shown: false,
        state: () => state,
        show(value) { this.shown = value; },
        setBounds(value) { this.bounds = value; },
        setWindow(value) { this.window = value; },
        close() { this.closed = true; },
        async call(name) { calls.push(name); return state.url; },
        async navigate(url, _signal, options) {
          loads.push({ url, options });
          state = { ...state, loading: true };
          await Promise.resolve();
          emit({ type: 'browser.state' });
          if (hold) {
            await new Promise((resolve, reject) => {
              view.finish = resolve;
              view.fail = reject;
            });
          }
          state = { url, title: savedTabs.find(tab => tab.url === url)?.title, loading: false };
          emit({ type: 'browser.state' });
          return state;
        },
      };
      views.push(view);
      return view;
    },
  });
  t.after(() => browser.close());
  return { browser, views, loads, events, calls, saved: () => snapshot };
}

test('opening saved tabs materializes only the selected page and keeps the tab list', async t => {
  const { browser, views, loads, saved } = fixture(t, { hold: true });
  browser.select('tab-fixture');
  assert.equal(browser.state().tabs.length, 8);
  assert.equal(views.length, 0);

  const opened = browser.show(true);
  assert.equal(views.length, 1);
  assert.deepEqual(loads.map(load => load.url), [savedTabs[firstTab].url]);
  assert.equal(loads[0].options.keepFocus, true);
  assert.equal(opened.activeTabId, opened.tabs[firstTab].id);
  assert.deepEqual(opened.tabs.map(({ url, title }) => ({ url, title })), savedTabs);
  assert.equal(views[0].shown, true);

  await Promise.resolve();
  const persisted = saved();
  assert.deepEqual(persisted.tabs, savedTabs, 'save during the active load');
  assert.equal(persisted.activeTab, firstTab);
  views[0].finish();
  await browser.page().restore;
  assert.deepEqual(saved(), initial);
});

test('selecting a dormant tab loads it once with the last window and bounds', async t => {
  const { browser, views, loads } = fixture(t);
  const opened = browser.show(true, 'tab-fixture');
  await browser.page().restore;
  const window = {};
  const bounds = { x: 0, y: 0, width: 600, height: 400 };
  browser.setWindow(window);
  browser.setBounds(bounds);

  browser.selectTab(opened.tabs[1].id);
  await browser.page().restore;
  assert.deepEqual(loads.map(load => load.url), [savedTabs[firstTab].url, savedTabs[1].url]);
  assert.equal(views.length, 2);
  assert.equal(views[0].shown, false);
  assert.equal(views[1].shown, true);
  assert.equal(views[1].window, window);
  assert.equal(views[1].bounds, bounds);

  browser.selectTab(opened.tabs[firstTab].id);
  assert.equal(views[0].shown, true);
  assert.equal(views[1].shown, false);
  assert.equal(views.length, 2);
  assert.equal(loads.length, 2);
});

test('closing a dormant tab uses its saved label for approval and does no native work', async t => {
  const approvals = [];
  const { browser, views, loads, saved } = fixture(t, {
    approve: async request => { approvals.push(request); return approvals.length > 1; },
  });
  const { tabs } = browser.show(true, 'tab-fixture');
  await browser.page().restore;
  const args = { tab_id: tabs[1].id };
  await assert.rejects(browser.call('browser_tab_close', args, 'tab-fixture'), /declined/);
  assert.equal(browser.state().tabs.length, 8);
  await browser.call('browser_tab_close', args, 'tab-fixture');
  assert.match(approvals[1].detail, /Saved report 1\nhttps:\/\/example\.test\/report-1/);
  assert.equal(views.length, 1);
  assert.equal(loads.length, 1);
  const remaining = savedTabs.filter((_, index) => index !== 1);
  assert.deepEqual(saved().tabs, remaining);
  assert.equal(saved().activeTab, firstTab - 1);

  const reopened = fixture(t, { saved: saved() });
  const state = reopened.browser.show(true, 'tab-fixture');
  assert.deepEqual(state.tabs.map(({ url, title }) => ({ url, title })), remaining);
  assert.equal(state.activeTabId, state.tabs[firstTab - 1].id);
  assert.deepEqual(reopened.loads.map(load => load.url), [savedTabs[firstTab].url]);
});

test('page tools reuse the restore and stay on the tab captured before a switch', async t => {
  const { browser, loads, views } = fixture(t, { hold: true });
  browser.select('tab-fixture');
  const read = browser.call('browser_snapshot', {}, 'tab-fixture');
  const secondRead = browser.call('browser_snapshot', {});
  const { tabs } = browser.state('tab-fixture');
  browser.selectTab(tabs[5].id, 'tab-fixture');
  await Promise.resolve();

  assert.deepEqual(loads.map(load => load.url), [savedTabs[firstTab].url, savedTabs[5].url]);
  views[1].finish();
  views[0].finish();
  assert.deepEqual(await Promise.all([read, secondRead]), [
    savedTabs[firstTab].url, savedTabs[firstTab].url,
  ]);
  assert.equal(browser.state('tab-fixture').activeTabId, tabs[5].id);
});

test('closing a restoring tab invalidates waiting tools and its late callbacks', async t => {
  const { browser, views, calls, events } = fixture(t, { hold: true });
  const { tabs } = browser.show(true, 'tab-fixture');
  const read = browser.call('browser_snapshot', {}, 'tab-fixture');
  const rejected = assert.rejects(read, /closed/);
  await Promise.resolve();
  browser.closeTab(tabs[firstTab].id);
  assert.equal(views[0].closed, true);
  await Promise.resolve();
  const before = events.length;
  views[0].fail(new Error('Late fixture failure'));
  await rejected;
  assert.equal(events.length, before);
  assert.deepEqual(calls, []);
  assert.equal(browser.state().activeTabId, tabs[firstTab + 1].id);
  views[1].finish();
  await browser.page().restore;
});
