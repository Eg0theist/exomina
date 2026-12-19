import { randomUUID } from 'node:crypto';

const keyOf = id => id || null;
export const MAX_TABS = 8;
const emptyState = id => ({ conversationId: id, url: '', title: 'Browser', loading: false, pageReady: false, canGoBack: false, canGoForward: false, error: null, tabs: [], activeTabId: null });
const args = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
export const TAB_TOOLS = [
  { name: 'browser_tabs', description: 'List the open tabs of the current chat’s embedded browser with their ids, titles and addresses, after user approval to share them. browser_snapshot, browser_click, browser_type and browser_key act on the active tab.', inputSchema: args({}) },
  { name: 'browser_tab_new', description: `Open a new tab in the current chat’s embedded browser and make it active. With url, the page opens after the same approval as browser_open. At most ${MAX_TABS} tabs per chat.`, inputSchema: args({ url: { type: 'string' } }, []) },
  { name: 'browser_tab_select', description: 'Make one tab from browser_tabs the active tab, so later browser tools act on it.', inputSchema: args({ tab_id: { type: 'string' } }) },
  { name: 'browser_tab_close', description: 'Close one tab from browser_tabs after user approval. Closing the last tab leaves one empty tab.', inputSchema: args({ tab_id: { type: 'string' } }) },
];
const TAB_NAMES = new Set(TAB_TOOLS.map(tool => tool.name));
export const isTabTool = name => TAB_NAMES.has(name);
const savedTabs = saved => Array.isArray(saved?.tabs) && saved.tabs.length ? saved.tabs.slice(0, MAX_TABS) : saved?.url ? [{ url: saved.url, title: saved.title }] : [];
const savedActive = (saved, count) => Math.min(Math.max(0, Math.trunc(Number(saved?.activeTab)) || 0), Math.max(0, count - 1));
const tabRecord = ({ url = '', title = '' } = {}) => ({
  id: randomUUID().slice(0, 8), saved: { url, title },
});

function tabState(tab) {
  const live = tab.page?.state();
  if (!tab.saved) {
    return live || {};
  }
  // Loading events can arrive before the first navigation commits.
  if (!live?.url || live.url === 'about:blank') {
    return { ...live, ...tab.saved };
  }
  if (!live.title && live.url === tab.saved.url) {
    return { ...live, title: tab.saved.title };
  }
  return live;
}

/** Each chat owns a set of live tabs with their own navigation history; only the selected chat's active tab is attached. */
export class ChatBrowser {
  constructor({ createPage, emit = () => {}, getSaved = () => null, saveState = async () => {}, isEnabled = () => true, approve = async () => true }) {
    Object.assign(this, { createPage, emit, getSaved, saveState, isEnabled, approve });
    this.pages = new Map();
    this.scoped = new Map();
    this.selectedId = null;
    this.visible = false;
    this.bounds = null;
  }
  /** Restore tab metadata before creating any native pages. */
  chat(id) {
    id = keyOf(id);
    if (!this.pages.has(id)) {
      const saved = this.getSaved(id);
      const tabs = savedTabs(saved).map(item => tabRecord(item || undefined));
      if (!tabs.length) {
        tabs.push(tabRecord());
      }
      this.pages.set(id, { tabs, active: tabs[savedActive(saved, tabs.length)].id });
    }
    return this.pages.get(id);
  }
  openPage(id, tab) {
    if (tab.page) {
      return tab.page;
    }
    const entry = this.pages.get(id);
    const owns = () => this.pages.get(id) === entry && entry.tabs.includes(tab);
    const page = this.createPage(id, event => {
      if (!owns()) {
        return;
      }
      if (event.type !== 'browser.state') {
        this.emit({ ...event, conversationId: id });
        return;
      }
      const error = tab.id === entry.active ? event.error : null;
      this.emit({ type: 'browser.state', ...this.state(id), ...(error ? { error } : {}) });
      this.persist(id);
    });
    tab.page = page;
    if (this.ownerWindow) {
      page.setWindow?.(this.ownerWindow);
    }
    if (this.bounds) {
      page.setBounds(this.bounds);
    }
    const url = tab.saved?.url;
    if (url) {
      page.restore = page.navigate(url, undefined, { keepFocus: true }).then(
        () => { tab.saved = null; },
        error => {
          tab.saved = null;
          if (owns() && tab.id === entry.active) {
            this.emit({ type: 'browser.state', ...this.state(id), error: error.message });
          }
        },
      );
    } else {
      tab.saved = null;
    }
    return page;
  }
  addTab(id, url) {
    id = keyOf(id);
    const entry = this.chat(id);
    if (entry.tabs.length >= MAX_TABS) {
      throw Error(`This chat already has ${MAX_TABS} browser tabs. Close one first.`);
    }
    const tab = tabRecord({ url });
    entry.tabs.push(tab);
    this.activate(id, tab.id);
    return tab;
  }
  activate(id, tabId) {
    id = keyOf(id);
    const entry = this.chat(id);
    const next = entry.tabs.find(tab => tab.id === tabId);
    if (!next) {
      throw Error('That browser tab is no longer open.');
    }
    const page = this.openPage(id, next);
    if (entry.active !== tabId) {
      const shown = this.visible && this.selectedId === id;
      if (shown) {
        this.activeTab(id)?.page?.show(false);
      }
      entry.active = tabId;
      if (shown) {
        page.show(true);
      }
      this.persist(id);
    }
    return next;
  }
  activeTab(id = this.selectedId) { const entry = this.pages.get(keyOf(id)); return entry?.tabs.find(tab => tab.id === entry.active); }
  page(id = this.selectedId) {
    this.chat(id);
    return this.openPage(keyOf(id), this.activeTab(id));
  }
  async withPage(id = this.selectedId, operation) {
    id = keyOf(id);
    const page = this.page(id);
    await page.restore;
    if (!this.pages.get(id)?.tabs.some(tab => tab.page === page)) {
      throw Error('The browser tab was closed.');
    }
    return operation(page);
  }
  /** Persist open web tabs and clear an existing session when it becomes blank. */
  persist(id) {
    const entry = this.pages.get(keyOf(id));
    if (!entry) return;
    const tabs = entry.tabs.map(tab => {
      const { url, title } = tabState(tab);
      return { url: /^https?:/.test(url || '') ? url : '', title: title || '' };
    });
    // Clear an existing session when its last web tab closes.
    if (!tabs.some(tab => tab.url) && !this.getSaved(keyOf(id))) {
      return;
    }
    const activeTab = Math.max(0, entry.tabs.findIndex(tab => tab.id === entry.active));
    Promise.resolve(this.saveState(keyOf(id), { url: tabs[activeTab].url, title: tabs[activeTab].title, tabs, activeTab })).catch(() => {});
  }
  select(id) {
    id = keyOf(id);
    if (id !== this.selectedId) {
      this.activeTab(this.selectedId)?.page?.show(false);
      this.selectedId = id;
      if (this.visible) {
        this.page().show(true);
      }
    }
    return this.announce(id);
  }
  state(id = this.selectedId) {
    id = keyOf(id);
    const entry = this.pages.get(id);
    if (!entry) {
      const saved = this.getSaved(id) || {}, restore = savedTabs(saved);
      const tabs = restore.map((tab, index) => ({ id: `saved-${index}`, url: tab?.url || '', title: tab?.title || '', loading: false }));
      return { ...emptyState(id), ...saved, tabs, activeTabId: tabs.length ? `saved-${savedActive(saved, tabs.length)}` : null, conversationId: id };
    }
    const tabs = entry.tabs.map(tab => {
      const { url, title, loading } = tabState(tab);
      return { id: tab.id, url: url || '', title: title || '', loading: !!loading };
    });
    return {
      ...emptyState(id), ...tabState(this.activeTab(id)), tabs,
      activeTabId: entry.active, conversationId: id,
    };
  }
  show(visible, id = this.selectedId) {
    id = keyOf(id);
    this.visible = Boolean(visible);
    if (id !== this.selectedId) {
      return this.select(id);
    }
    if (this.visible) {
      this.page().show(true);
    } else {
      this.activeTab(id)?.page?.show(false);
    }
    return this.announce(id);
  }
  setBounds(bounds) {
    this.bounds = bounds;
    for (const entry of this.pages.values()) {
      for (const tab of entry.tabs) {
        tab.page?.setBounds(bounds);
      }
    }
  }
  setWindow(window) {
    this.ownerWindow = window;
    for (const entry of this.pages.values()) {
      for (const tab of entry.tabs) {
        tab.page?.setWindow?.(window);
      }
    }
  }
  get wc() { return this.page().wc; }
  get runtime() { return this.page().runtime; }
  navigate(url, signal, id = this.selectedId) {
    return this.withPage(id, async page => ({
      ...await page.navigate(url, signal), conversationId: keyOf(id),
    }));
  }
  stop(id = this.selectedId) {
    this.activeTab(id)?.page?.stop();
    return this.state(id);
  }
  /** Tab controls from the browser panel. A saved chat that was never opened restores first. */
  newTab(id = this.selectedId, url = '') {
    id = keyOf(id);
    const fresh = !this.pages.has(id);
    const entry = this.chat(id);
    const first = entry.tabs[0];
    if (fresh && entry.tabs.length === 1 && !tabState(first).url) {
      if (url) {
        first.saved = { url, title: '' };
      }
      const page = this.openPage(id, first);
      if (this.visible && this.selectedId === id) {
        page.show(true);
      }
    } else {
      this.addTab(id, url);
    }
    return this.announce(id);
  }
  selectTab(tabId, id = this.selectedId) { this.activate(id, tabId); return this.announce(id); }
  closeTab(tabId, id = this.selectedId) {
    id = keyOf(id);
    const entry = this.chat(id), index = entry.tabs.findIndex(tab => tab.id === tabId);
    if (index < 0) throw Error('That browser tab is no longer open.');
    const shown = this.visible && this.selectedId === id;
    const [tab] = entry.tabs.splice(index, 1);
    if (!entry.tabs.length) {
      entry.tabs.push(tabRecord());
    }
    const wasActive = entry.active === tabId;
    if (wasActive) {
      entry.active = entry.tabs[Math.min(index, entry.tabs.length - 1)].id;
    }
    tab.page?.show(false);
    tab.page?.close();
    if (wasActive && shown) {
      this.page(id).show(true);
    }
    this.persist(id);
    return this.announce(id);
  }
  announce(id) { const state = this.state(id); this.emit({ type: 'browser.state', ...state }); return state; }
  get definitions() { return this.toolDefinitions ??= [...this.page(null).definitions, ...TAB_TOOLS]; }
  /** A worker shares the browser session while keeping its page separate from chat tabs. */
  scopedPage(parentId, scope) {
    parentId = keyOf(parentId);
    const existing = this.scoped.get(scope);
    if (existing) {
      if (existing.parentId !== parentId) {
        throw Error('That browser worker scope belongs to another chat.');
      }
      return existing.page;
    }
    const page = this.createPage(parentId, event => {
      if (event.type !== 'browser.state') {
        this.emit({ ...event, conversationId: parentId });
      }
    });
    if (this.ownerWindow) {
      page.setWindow?.(this.ownerWindow);
    }
    if (this.bounds) {
      page.setBounds(this.bounds);
    }
    this.scoped.set(scope, { parentId, page });
    return page;
  }
  hasScope(scope) {
    return Boolean(scope && this.scoped.has(scope));
  }
  closeScope(scope) {
    const entry = this.scoped.get(scope);
    if (!entry) {
      return;
    }
    this.scoped.delete(scope);
    entry.page.show(false);
    entry.page.close();
  }
  async call(name, input, id, options = {}) {
    if (!this.isEnabled()) throw Error('Embedded browser tools are off. Enable them in Tools.');
    if (options?.scope) {
      if (isTabTool(name)) {
        throw Error('Tab management is unavailable on an isolated worker browser page.');
      }
      return this.scopedPage(id, options.scope).call(name, input, id);
    }
    if (isTabTool(name)) return this.callTab(name, input || {}, id);
    return this.withPage(id, page => page.call(name, input, id));
  }
  async callTab(name, input, id) {
    const text = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
    const list = () => { const state = this.state(id); return { activeTabId: state.activeTabId, tabs: state.tabs }; };
    if (name === 'browser_tabs') {
      if (!await this.approve({ title: 'Share browser tabs?', detail: 'Share the titles and addresses of this chat’s open browser tabs with the selected AI provider.', conversationId: id })) throw Error('Browser action declined.');
      return text(list());
    }
    if (name === 'browser_tab_new') {
      if (input.url !== undefined && typeof input.url !== 'string') throw Error('A valid address is required.');
      this.chat(id); const tab = this.addTab(id, ''); this.announce(id);
      if (input.url) await tab.page.call('browser_open', { url: input.url }, id);
      return text({ tabId: tab.id, ...list() });
    }
    const tab = typeof input.tab_id === 'string' && this.chat(id).tabs.find(item => item.id === input.tab_id);
    if (!tab) throw Error('That browser tab is no longer open. Use browser_tabs to list the current tabs.');
    if (name === 'browser_tab_select') { this.selectTab(tab.id, id); return text(list()); }
    const state = tabState(tab);
    if (!await this.approve({ title: 'Close browser tab?', detail: `${state.title || 'Untitled tab'}\n${state.url || ''}`.trim(), conversationId: id })) throw Error('Browser action declined.');
    if (this.chat(id).tabs.includes(tab)) this.closeTab(tab.id, id);
    return text(list());
  }
  cancel(id) {
    const key = keyOf(id);
    for (const tab of this.pages.get(key)?.tabs || []) {
      tab.page?.cancel(id);
    }
    for (const { parentId, page } of this.scoped.values()) {
      if (parentId === key) {
        page.cancel(id);
      }
    }
  }
  remove(id) {
    id = keyOf(id);
    const entry = this.pages.get(id);
    if (entry) {
      this.pages.delete(id);
      for (const tab of entry.tabs) {
        tab.page?.show(false);
        tab.page?.close();
      }
    }
    for (const [scope, { parentId }] of [...this.scoped]) {
      if (parentId === id) {
        this.closeScope(scope);
      }
    }
    if (this.selectedId === id) { this.selectedId = null; this.visible = false; }
  }
  close() {
    for (const id of [...this.pages.keys()]) {
      this.remove(id);
    }
    for (const scope of [...this.scoped.keys()]) {
      this.closeScope(scope);
    }
  }
}
