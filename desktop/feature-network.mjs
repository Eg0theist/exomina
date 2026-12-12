import dns from 'node:dns';
import https from 'node:https';
import {isIP} from 'node:net';

const BAD_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.onion'];
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const DROP_HEADERS = new Set(['host', 'cookie', 'cookie2', 'connection', 'transfer-encoding', 'te', 'upgrade', 'content-length', 'keep-alive', 'origin', 'referer', 'via', 'forwarded', 'accept-encoding']);
const MAX_BODY = 1024 * 1024;

export function normalizeNetworkHosts(list) {
  if (!Array.isArray(list)) throw new Error('Network hosts must be a list.');
  if (list.length > 16) throw new Error('A feature may list at most 16 network hosts.');
  const out = new Set();
  for (const item of list) {
    if (typeof item !== 'string') throw new Error('Each network host must be text.');
    const host = item.trim().toLowerCase();
    const shown = JSON.stringify(item.slice(0, 80));
    if (!host) throw new Error(`Network host ${shown} is empty.`);
    const bare = host.startsWith('*.') ? host.slice(2) : host;
    if (bare.length > 253) throw new Error(`Network host ${shown} is too long.`);
    if (/[:/\\@?#\s\[\]]/.test(bare)) throw new Error(`Network host ${shown} must be a bare hostname without a scheme, port, path or login.`);
    if (isIP(bare) || /^[0-9.]+$/.test(bare)) throw new Error(`Network host ${shown} must be a name, not an IP address.`);
    if (!bare.includes('.')) throw new Error(`Network host ${shown} must contain a dot.`);
    const labels = bare.split('.');
    for (const label of labels) {
      if (!/^[a-z0-9-]{1,63}$/.test(label) || label.startsWith('-') || label.endsWith('-')) throw new Error(`Network host ${shown} is not a valid hostname.`);
    }
    if (bare === 'localhost' || BAD_SUFFIXES.some(suffix => bare.endsWith(suffix))) throw new Error(`Network host ${shown} refers to a local or private name.`);
    out.add(host);
  }
  return [...out].sort();
}

const clean = name => String(name).toLowerCase().replace(/\.$/, '');

export function hostAllowed(hostname, allowed) {
  if (typeof hostname !== 'string' || !Array.isArray(allowed)) return false;
  const host = clean(hostname);
  if (!host) return false;
  for (const entry of allowed) {
    if (typeof entry !== 'string') continue;
    const rule = clean(entry);
    if (rule.startsWith('*.')) {
      const base = rule.slice(2);
      if (base && (host === base || host.endsWith('.' + base))) return true;
    } else if (rule === host) return true;
  }
  return false;
}

function parseV4(text) {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function parseV6(text) {
  let s = text;
  let tail = [];
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const v4 = parseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    s = s.slice(0, lastColon + 1) + '0:0';
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const toGroups = part => part === '' ? [] : part.split(':');
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...Array(fill).fill('0'), ...rest];
  } else groups = head;
  if (groups.length !== 8) return null;
  const nums = groups.map(g => /^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN);
  if (nums.some(Number.isNaN)) return null;
  if (tail.length) { nums[6] = tail[0]; nums[7] = tail[1]; }
  return nums;
}

function publicV4([a, b, c]) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192) {
    if (b === 168) return false;
    if (b === 0 && (c === 0 || c === 2)) return false;
    if (b === 88 && c === 99) return false;
  }
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

export function isPublicAddress(ip) {
  if (typeof ip !== 'string') return false;
  const kind = isIP(ip);
  if (kind === 4) {
    const v4 = parseV4(ip);
    return v4 ? publicV4(v4) : false;
  }
  if (kind !== 6) return false;
  const g = parseV6(ip);
  if (!g) return false;
  const embedded = (hi, lo) => publicV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  const first5Zero = g.slice(0, 5).every(x => x === 0);
  if (first5Zero && g[5] === 0xffff) return embedded(g[6], g[7]); // ::ffff:0:0/96
  if (g.slice(0, 6).every(x => x === 0)) return embedded(g[6], g[7]); // ::/96 (also :: and ::1)
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    if (g.slice(2, 6).every(x => x === 0)) return embedded(g[6], g[7]); // 64:ff9b::/96
    if (g[2] === 1) return false; // 64:ff9b:1::/48 is for local translation, so the whole range stays private.
  }
  if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return false;
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false;
  if ((g[0] & 0xff00) === 0xff00) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false;
  if (g[0] === 0x2001 && g[1] < 0x200) return false; // 2001::/23
  return true;
}

function refusal(allowed) {
  return new Error(allowed.length ? 'This feature may only contact: ' + allowed.join(', ') : 'This feature has no internet access.');
}

function validateUrl(text, base, allowed) {
  let url;
  try { url = new URL(text, base); } catch { throw new Error('The web address is not valid.'); }
  if (url.protocol !== 'https:') throw new Error('Only https:// addresses are allowed.');
  if (url.username || url.password) throw new Error('Web addresses may not contain a username or password.');
  if (url.port !== '' && url.port !== '443') throw new Error('Only the standard https port is allowed.');
  const host = clean(url.hostname);
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(bare) || !allowed.length || !hostAllowed(host, allowed)) throw refusal(allowed);
  return url;
}

function sanitizeHeaders(headers) {
  if (headers === undefined || headers === null) return new Map();
  if (typeof headers !== 'object' || Array.isArray(headers) || Object.getPrototypeOf(headers) !== Object.prototype && Object.getPrototypeOf(headers) !== null) throw new Error('Headers must be a plain object.');
  const entries = Object.entries(headers);
  if (entries.length > 32) throw new Error('At most 32 headers are allowed.');
  const out = new Map();
  for (const [name, value] of entries) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) throw new Error(`Header name ${JSON.stringify(name.slice(0, 40))} is not valid.`);
    if (typeof value !== 'string') throw new Error(`Header ${name} must be text.`);
    if (Buffer.byteLength(value) > 8192) throw new Error(`Header ${name} is too long.`);
    if (/[\r\n\0]/.test(value)) throw new Error(`Header ${name} contains forbidden characters.`);
    const lower = name.toLowerCase();
    if (DROP_HEADERS.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-') || lower.startsWith('x-forwarded-')) continue;
    out.set(lower, [name, value]);
  }
  return out;
}

function makeLookup(lookup) {
  return (hostname, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    const wantAll = !!(opts && opts.all);
    let done = false;
    const finish = (...args) => { if (!done) { done = true; cb(...args); } };
    try {
      lookup(hostname, {all: true}, (err, addresses) => {
        if (err) return finish(err);
        if (!Array.isArray(addresses) || !addresses.length) return finish(new Error('The host name could not be resolved.'));
        for (const item of addresses) {
          if (!item || !isPublicAddress(item.address)) return finish(new Error('That host resolves to a private or local address, so it was blocked.'));
        }
        const first = addresses[0];
        const family = first.family || isIP(first.address);
        if (wantAll) finish(null, [{address: first.address, family}]);
        else finish(null, first.address, family);
      });
    } catch (error) { finish(error); }
  };
}

const isTextType = type => !type || /^text\//i.test(type) || /json|xml|javascript/i.test(type);

export async function guardedFetch(input, options = {}) {
  const {allowed = [], timeoutMs = 15000, maxBytes = 2 * 1024 * 1024, maxRedirects = 3, lookup = dns.lookup, request = https.request, signal} = options;
  if (!input || typeof input !== 'object') throw new Error('The request is not valid.');
  let url = validateUrl(String(input.url), undefined, allowed);
  let method = String(input.method ?? 'GET').toUpperCase();
  if (!METHODS.has(method)) throw new Error('That request method is not allowed.');
  let body = input.body;
  if (body !== undefined && body !== null && typeof body !== 'string') throw new Error('The request body must be text.');
  if (body === null) body = undefined;
  if (body !== undefined && Buffer.byteLength(body) > MAX_BODY) throw new Error('The request body is larger than 1 MiB.');
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) throw new Error(`${method} requests cannot have a body.`);
  let headers = sanitizeHeaders(input.headers);
  if (signal?.aborted) throw new Error('The request was stopped.');

  let active = null;
  let fail;
  const guard = new Promise((_, reject) => { fail = reject; });
  guard.catch(() => {});
  let finished = false;
  const stop = error => {
    if (finished) return;
    finished = true;
    for (const item of [active?.res, active?.req]) { try { item?.destroy(); } catch {} }
    fail(error);
  };
  const timer = setTimeout(() => stop(new Error('The request timed out.')), timeoutMs);
  const onAbort = () => stop(new Error('The request was stopped.'));
  signal?.addEventListener('abort', onAbort, {once: true});

  const exchange = (target, verb, hdrs, payload) => new Promise((resolve, reject) => {
    const out = {};
    for (const [name, value] of hdrs.values()) out[name] = value;
    if (!hdrs.has('user-agent')) out['User-Agent'] = 'Exomina-Feature/1';
    out['Accept-Encoding'] = 'identity';
    if (payload !== undefined) out['Content-Length'] = String(Buffer.byteLength(payload));
    const hostname = clean(target.hostname);
    const state = active = {req: null, res: null};
    let req;
    try {
      req = request({
        protocol: 'https:', hostname, port: 443, path: target.pathname + target.search, method: verb,
        headers: out, servername: hostname, agent: false, lookup: makeLookup(lookup)
      }, res => {
        state.res = res;
        if (finished) { try { res.destroy(); } catch {} return; }
        resolve(res);
      });
    } catch (error) { return reject(error); }
    state.req = req;
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });

  const readBody = res => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', chunk => {
      if (finished) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        try { res.destroy(); } catch {}
        try { active?.req?.destroy(); } catch {}
        return reject(new Error(`The response exceeded ${maxBytes / 1048576} MiB.`));
      }
      chunks.push(buf);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
    res.on('aborted', () => reject(new Error('The connection was closed early.')));
  });

  try {
    for (let hops = 0; ; hops++) {
      const res = await Promise.race([exchange(url, method, headers, body), guard]);
      const status = res.statusCode;
      const location = res.headers?.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        try { res.resume(); res.destroy(); } catch {}
        if (hops >= maxRedirects) throw new Error('Too many redirects.');
        const next = validateUrl(String(Array.isArray(location) ? location[0] : location), url, allowed);
        if (status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD')) {
          method = 'GET';
          body = undefined;
          headers = new Map([...headers].filter(([name]) => !name.startsWith('content-')));
        }
        if (clean(next.hostname) !== clean(url.hostname)) headers.delete('authorization');
        url = next;
        continue;
      }
      const raw = await Promise.race([readBody(res), guard]);
      const outHeaders = {};
      for (const [name, value] of Object.entries(res.headers || {})) {
        const key = name.toLowerCase();
        if (key === 'set-cookie' || value === undefined) continue;
        outHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
      const result = {status, statusText: res.statusMessage || '', url: url.href, headers: outHeaders};
      if (isTextType(outHeaders['content-type'])) result.body = raw.toString('utf8');
      else result.bodyBase64 = raw.toString('base64');
      return result;
    }
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
