import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {BrowserWindow,session as electronSession,ipcMain} from 'electron';
import {FEATURE_SCHEME} from './feature-sandbox.mjs';

const isFeatureUrl=value=>typeof value==='string'&&value.startsWith(FEATURE_SCHEME+':');
const hostOf=value=>{try{return new URL(value).host;}catch{return '';}};

/** Keeps a feature frame on its own mount: it may reload itself but never navigate elsewhere. */
export function guardFeatureNavigation(contents){
  contents.on('will-frame-navigate',event=>{
    if(event.isMainFrame)return;
    let from='',initiator='';try{from=event.frame?.url||'';}catch{/* Frame already gone. */}try{initiator=event.initiator?.url||'';}catch{/* No initiator. */}
    const featureSide=isFeatureUrl(from)||isFeatureUrl(initiator);
    if(featureSide&&!(isFeatureUrl(event.url)&&hostOf(event.url)===hostOf(isFeatureUrl(from)?from:initiator)))event.preventDefault();
  });
}
/** Cancels any request a feature frame makes outside its own scheme. The content policy already blocks these; this is the second wall. */
export function blockFeatureRequests(session){
  session.webRequest.onBeforeRequest((details,callback)=>{
    let from='';try{from=details.frame?.url||'';}catch{/* Frame already gone. */}
    if((isFeatureUrl(from)||isFeatureUrl(details.referrer))&&!isFeatureUrl(details.url))return callback({cancel:true});
    callback({});
  });
}

/** A hidden window, in its own in-memory session with all networking cut off,
 * that runs each feature's logic script in an opaque-origin sandboxed frame. */
export class FeatureLogicHost {
  constructor({sandbox, runtimeRoot}) {
    Object.assign(this, {sandbox, runtimeRoot});
    this.closed = false;
    this.window = null;
    this.starting = null;
    this.frames = new Map();
    this.pending = new Map();
    this.startups = new Map();
    sandbox.logic = this;

    ipcMain.handle('feature-host:call', async (event, token, method, args) => {
      if (!this.trusted(event)) {
        throw Error('Refused.');
      }
      const frame = [...this.frames.values()].find(item => item.token === token);
      return this.sandbox.call(token, String(method), args, {
        source: 'logic', signal: frame?.controller.signal,
      });
    });
    ipcMain.on('feature-host:message', (event, token, message) => {
      if (this.trusted(event)) {
        this.receive(token, message);
      }
    });
  }

  /** Messages count only from the loaded host page itself. */
  trusted(event) {
    return !this.starting && !!this.window && !this.window.isDestroyed()
      && event.sender === this.window.webContents && event.senderFrame?.parent === null;
  }

  async open() {
    if (this.closed) {
      throw Error('Exomina is closing.');
    }
    if (this.starting) {
      return this.starting;
    }
    if (this.window && !this.window.isDestroyed()) {
      return this.window;
    }
    this.starting = (async () => {
      const session = electronSession.fromPartition('feature-logic');
      if (!this.sessionReady) {
        this.sessionReady = true;
        session.protocol.handle(FEATURE_SCHEME, request => this.sandbox.serve(request));
        // Only the host page, its script and feature documents load in this session.
        const hostFiles = new Set(['feature-host.html', 'feature-host-page.js'].map(name =>
          pathToFileURL(path.join(this.runtimeRoot, 'desktop', name)).href.toLowerCase()));
        session.webRequest.onBeforeRequest(({url}, callback) => {
          const allowed = isFeatureUrl(url) || hostFiles.has(url.toLowerCase())
            || url.startsWith('devtools:');
          callback(allowed ? {} : {cancel: true});
        });
        session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
        session.setPermissionCheckHandler(() => false);
        await session.setProxy({
          proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9',
          proxyBypassRules: '',
        }).catch(() => {
          // The request filter above still limits this session if proxy setup fails.
        });
      }
      if (this.closed) {
        throw Error('Exomina is closing.');
      }

      const window = new BrowserWindow({
        show: false, width: 400, height: 300,
        webPreferences: {
          partition: 'feature-logic',
          preload: path.join(this.runtimeRoot, 'desktop', 'feature-host-preload.cjs'),
          contextIsolation: true, nodeIntegration: false, sandbox: true,
          backgroundThrottling: false, spellcheck: false, webgl: false, enableWebSQL: false,
        },
      });
      // Keep the staging window reachable for shutdown while its document loads.
      this.window = window;
      try {
        window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
        window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
        window.webContents.on('will-navigate', event => event.preventDefault());
        guardFeatureNavigation(window.webContents);
        window.webContents.on('render-process-gone', () => {
          if (this.window === window) {
            this.lost('The feature host stopped.');
          }
        });
        window.on('closed', () => {
          if (this.window === window) {
            this.lost('The feature host closed.');
          }
        });
        await window.loadFile(path.join(this.runtimeRoot, 'desktop', 'feature-host.html'));
        if (this.window !== window) {
          throw Error('The feature host closed.');
        }
        return window;
      } catch (error) {
        if (this.window === window) {
          this.lost(error.message);
        }
        throw error;
      }
    })();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  lost(reason) {
    const window = this.window;
    this.window = null;
    for (const id of new Set([...this.startups.keys(), ...this.frames.keys()])) {
      this.drop(id, reason);
    }
    if (window && !window.isDestroyed()) {
      window.destroy();
    }
  }

  drop(id, reason = 'The feature was stopped.') {
    const startup = this.startups.get(id);
    if (startup) {
      this.startups.delete(id);
      startup.reject(Error(reason));
    }
    const frame = this.frames.get(id);
    if (!frame) {
      return;
    }
    this.frames.delete(id);
    frame.controller.abort();
    for (const entry of this.pending.values()) {
      if (entry.token === frame.token) {
        entry.finish(Error(reason));
      }
    }
    frame.loaded.reject(Error(reason));
    this.sandbox.unmount(frame.token);
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('feature-host:command', {op: 'stop', token: frame.token});
    }
  }

  revoked(tokens) {
    for (const [id, frame] of this.frames) {
      if (tokens.includes(frame.token)) {
        this.drop(id, 'This feature was turned off, removed or updated.');
      }
    }
  }

  async restart(id) {
    this.drop(id, 'Stopped.');
  }

  ensure(id) {
    if (this.closed) {
      throw Error('Exomina is closing.');
    }
    const current = this.startups.get(id);
    if (current) {
      return current.promise;
    }
    const frame = this.frames.get(id);
    if (frame) {
      return frame;
    }
    const startup = Promise.withResolvers();
    this.startups.set(id, startup);
    this.start(id, startup).finally(() => {
      if (this.startups.get(id) === startup) {
        this.startups.delete(id);
      }
    }).then(startup.resolve, startup.reject);
    return startup.promise;
  }

  async start(id, startup) {
    const window = await this.open();
    const isCurrent = () => this.startups.get(id) === startup
      && this.window === window && !window.isDestroyed();
    if (!isCurrent()) {
      throw Error('The feature was stopped.');
    }
    const {token, url, info} = await this.sandbox.mount({id, placement: 'logic'});
    if (!isCurrent()) {
      this.sandbox.unmount(token);
      throw Error('The feature was stopped.');
    }

    const loaded = Promise.withResolvers();
    const frame = {id, token, controller: new AbortController(), loaded};
    this.frames.set(id, frame);
    try {
      window.webContents.send('feature-host:command', {op: 'start', token, url, info});
    } catch (error) {
      this.frames.delete(id);
      this.sandbox.unmount(token);
      throw error;
    }
    const timer = setTimeout(() => {
      if (this.frames.get(id) === frame) {
        this.drop(id, 'The feature’s logic did not start within 10 seconds.');
      }
    }, 10_000);
    try {
      await loaded.promise;
      return frame;
    } finally {
      clearTimeout(timer);
    }
  }

  receive(token, message) {
    if (!message || typeof message !== 'object') {
      return;
    }
    const frame = [...this.frames.values()].find(item => item.token === token);
    if (!frame) {
      return;
    }
    if (message.t === 'loaded') {
      frame.loaded.resolve();
    } else if (message.t === 'done') {
      const entry = this.pending.get(message.id);
      if (entry?.token === token) {
        const error = message.ok ? null
          : Error(String(message.error || 'The feature failed.').slice(0, 2000));
        entry.finish(error, message.value);
      }
    }
  }

  async invoke(id, kind, name, args, {timeoutMs = 60_000, signal, generation} = {}) {
    if (signal?.aborted) {
      throw Error('Stopped.');
    }
    const frame = await this.ensure(id);
    if (signal?.aborted || this.frames.get(id) !== frame) {
      throw Error('Stopped.');
    }
    const {token} = frame;
    if (generation && this.sandbox.mounts.get(token)?.generation !== generation) {
      throw Error('This feature changed before it could run. Nothing was run.');
    }
    const callId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        if (!this.pending.delete(callId)) {
          return false;
        }
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error) {
          reject(error);
        } else {
          resolve(value);
        }
        return true;
      };
      const onAbort = () => finish(Error('Stopped.'));
      const timer = setTimeout(() => {
        const seconds = Math.round(timeoutMs / 1000);
        const error = Error(`The feature did not finish within ${seconds} seconds `
          + 'and was restarted.');
        if (finish(error) && this.frames.get(id) === frame) {
          this.drop(id, 'Timed out.');
        }
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, {once: true});
      this.pending.set(callId, {id, token, finish});
      try {
        this.window.webContents.send('feature-host:command', {
          op: 'post', token, message: {t: 'invoke', id: callId, kind, name, args},
        });
      } catch (error) {
        finish(error);
      }
    });
  }

  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.lost('Exomina is closing.');
  }
}
