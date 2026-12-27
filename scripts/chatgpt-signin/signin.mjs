// Super Admin sign-in window for the ChatGPT Account 1 server browser.
// /control/* is loopback only (never proxied by Nginx); /signin/* is the public one-time window.
import http from 'node:http';
import net from 'node:net';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TTL_MS = 15 * 60_000;
const UNITS = ['trst-chatgpt-signin-vnc.service', 'trst-chatgpt-signin-web.service'];
const digest = value => createHash('sha256').update(String(value)).digest();
const same = (a, b) => !!a && !!b && timingSafeEqual(digest(a), digest(b));

export function createSignInServer({ secret, publicOrigin, webPort, browser, display, baseline, clock = Date.now, ttlMs = TTL_MS }) {
  let window_ = null; // { adminId, ticket, cookie, expires, sockets }
  let timer;
  let queue = Promise.resolve();
  const exclusive = job => (queue = queue.then(job, job));
  async function close() {
    const old = window_;
    window_ = null;
    clearTimeout(timer);
    for (const socket of old?.sockets ?? []) socket.destroy();
    await display.stop();
  }
  const current = () => (window_ && window_.expires > clock() ? window_ : null);
  async function loginState() {
    try {
      const { signedIn, identity } = await browser.check();
      if (!signedIn) return { login: 'signed_out' };
      const expected = baseline.read();
      return { login: expected && identity !== expected ? 'different_account' : 'signed_in', identity };
    } catch {
      return { login: 'unavailable' };
    }
  }
  async function control(path, body) {
    if (path === '/control/status') {
      const state = await loginState();
      const open = current();
      return [200, { login: state.login, open: !!open, expires_at: open ? open.expires : null }];
    }
    if (typeof body.admin_id !== 'string' || !body.admin_id) return [400, { error: 'admin' }];
    if (path === '/control/open') {
      return exclusive(async () => {
        if (current() && window_.adminId !== body.admin_id) return [409, { error: 'in_use' }];
        await close();
        // Remember which ChatGPT account this is before anyone touches the browser.
        const state = await loginState();
        if (state.login === 'signed_in' && !baseline.read()) baseline.write(state.identity);
        await display.start();
        const ticket = randomBytes(32).toString('base64url');
        window_ = { adminId: body.admin_id, ticket, cookie: null, expires: clock() + ttlMs, sockets: new Set() };
        timer = setTimeout(() => exclusive(close).catch(() => {}), ttlMs);
        timer.unref?.();
        return [200, { url: `${publicOrigin}/signin/enter?ticket=${ticket}`, expires_at: window_.expires }];
      });
    }
    if (path === '/control/close') {
      return exclusive(async () => {
        const state = await loginState();
        if (state.login === 'different_account' && body.accept_new_account !== true) return [200, { login: state.login, closed: false }];
        if (state.identity && (state.login === 'different_account' || !baseline.read())) baseline.write(state.identity);
        await close();
        return [200, { login: state.login === 'different_account' ? 'signed_in' : state.login, closed: true }];
      });
    }
    return [404, { error: 'not_found' }];
  }
  const cookieOf = req => /(?:^|;\s*)__Secure-trst_signin=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  const allowed = req => { const open = current(); return !!open && same(cookieOf(req), open.cookie); };
  const upstreamPath = url => url.startsWith('/signin/view/') ? url.slice('/signin/view'.length) : null;
  const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };

  const server = http.createServer(async (req, res) => {
    const reply = (status, text, headers = {}) => { res.writeHead(status, { ...noStore, ...headers }); res.end(text); };
    try {
      const url = new URL(req.url, 'http://local');
      if (url.pathname.startsWith('/control/')) {
        // Nginx adds X-Forwarded-For, so a proxied request can never reach control.
        if (req.headers['x-forwarded-for'] || !same(req.headers['x-trst-signin-secret'], secret)) return reply(403, 'Forbidden');
        let raw = '';
        for await (const chunk of req) { raw += chunk; if (raw.length > 4096) return reply(413, 'Too large'); }
        const [status, data] = await control(url.pathname, raw ? JSON.parse(raw) : {});
        return reply(status, JSON.stringify(data), { 'Content-Type': 'application/json' });
      }
      if (url.pathname === '/signin/enter') {
        const open = current();
        if (req.method !== 'GET' || !open || !same(url.searchParams.get('ticket'), open.ticket)) return reply(403, 'This sign-in link has expired. Open a new one from the Admin dashboard.');
        open.ticket = null;
        open.cookie = randomBytes(32).toString('base64url');
        return reply(302, '', {
          'Set-Cookie': `__Secure-trst_signin=${open.cookie}; Path=/signin/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.ceil((open.expires - clock()) / 1000)}`,
          Location: '/signin/view/vnc.html?autoconnect=1&resize=scale&path=signin/view/websockify',
        });
      }
      const path = upstreamPath(req.url);
      if (!path || !['GET', 'HEAD'].includes(req.method) || !allowed(req)) return reply(403, 'This sign-in window is closed.');
      const upstream = http.request({ host: '127.0.0.1', port: webPort, method: req.method, path }, r => {
        res.writeHead(r.statusCode, { ...r.headers, ...noStore });
        r.pipe(res);
      });
      upstream.on('error', () => { if (!res.headersSent) reply(503, 'The window is starting. Reload this page.'); else res.destroy(); });
      upstream.end();
    } catch {
      if (!res.headersSent) reply(500, 'Sign-in window error.'); else res.destroy();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const path = upstreamPath(req.url);
    if (!path || !allowed(req) || req.headers.origin !== publicOrigin) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const sockets = window_.sockets;
    const upstream = net.connect(webPort, '127.0.0.1', () => {
      const headers = Object.entries(req.headers).filter(([k]) => k !== 'cookie').map(([k, v]) => `${k}: ${v}`).join('\r\n');
      upstream.write(`GET ${path} HTTP/1.1\r\n${headers}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    sockets.add(socket);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); upstream.destroy(); });
  });
  return server;
}

/** Asks the live ChatGPT page who is signed in. The access token never leaves the page. */
export async function checkBrowser(cdpPort) {
  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  const target = targets.find(t => t.type === 'page' && t.url.startsWith('https://chatgpt.com/'));
  if (!target) return { signedIn: false, identity: null };
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    const value = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('browser timeout')), 15000);
      const done = (fn, v) => { clearTimeout(timer); fn(v); };
      socket.addEventListener('error', () => done(reject, Error('browser connection')), { once: true });
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
        awaitPromise: true, returnByValue: true,
        expression: `(async()=>{const r=await fetch('/api/auth/session',{credentials:'include',cache:'no-store'});if(!r.ok)throw Error('session');const d=await r.json();return {signedIn:!!(d&&d.accessToken&&!d.error),id:d&&d.user&&d.user.id||null}})()`,
      } })), { once: true });
      socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        if (message.error || message.result?.exceptionDetails) return done(reject, Error('browser check'));
        done(resolve, message.result.result.value);
      });
    });
    return {
      signedIn: value.signedIn && !!value.id,
      identity: value.id ? createHash('sha256').update('chatgpt-user:' + value.id).digest('hex') : null,
    };
  } finally {
    socket.close();
  }
}

const systemctl = action => new Promise((resolve, reject) =>
  execFile('sudo', ['-n', 'systemctl', action, ...UNITS], { timeout: 20000 }, error => (error ? reject(error) : resolve())));
async function waitForPort(port) {
  for (let i = 0; i < 40; i++) {
    const open = await new Promise(resolve => {
      const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (open) return;
    await new Promise(r => setTimeout(r, 250));
  }
  throw Error('window did not start');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = readFileSync('/etc/trst-chatgpt-signin/secret', 'utf8').trim();
  if (secret.length < 32) throw Error('Sign-in secret missing');
  const baselineFile = '/var/lib/trst-chatgpt-signin/account-identity';
  const webPort = 6097;
  // A restart must not leave a window open.
  await systemctl('stop');
  createSignInServer({
    secret,
    publicOrigin: 'https://chatgpt-pilot.topratedseotools.com',
    webPort,
    browser: { check: () => checkBrowser(9239) },
    display: { start: async () => { await systemctl('start'); await waitForPort(webPort); }, stop: () => systemctl('stop') },
    baseline: {
      read: () => { try { return readFileSync(baselineFile, 'utf8').trim() || null; } catch { return null; } },
      write: value => writeFileSync(baselineFile, value + '\n', { mode: 0o600 }),
    },
  }).listen(6190, '127.0.0.1');
}
