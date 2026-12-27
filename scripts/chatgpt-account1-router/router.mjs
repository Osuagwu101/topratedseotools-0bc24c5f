// Routes chatgpt.topratedseotools.com. Account 1 goes to the server-browser app,
// accounts 2 and 3 to the older app. The app itself authenticates every request.
import http from 'node:http';
import net from 'node:net';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { blockedByBody, blockedByPath, needsBodyCheck, hideBlockedApps, isListing, MAX_INSPECT_BYTES } from './guard.mjs';

export function routingToken(req) {
  const u = new URL(req.url, 'http://local');
  if (u.pathname === '/__trst/enter') return u.searchParams.getAll('ticket').length === 1 ? u.searchParams.get('ticket') : null;
  const found = String(req.headers.cookie || '').split(';').map(v => v.trim()).filter(v => v.startsWith('trst_cg_proxy='));
  return found.length === 1 ? found[0].slice('trst_cg_proxy='.length) : null;
}
const CLOSED_MESSAGE = 'ChatGPT is paused while the administrator secures connected apps. Please try again shortly.';
const BLOCKED_MESSAGE = 'This action is not available on this account.';

const DECODERS = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };
function plain(body, encoding = '') {
  if (!encoding || encoding === 'identity') return body;
  try { return DECODERS[encoding](body, { maxOutputLength: MAX_INSPECT_BYTES }); } catch { return null; }
}

export function createAccountRouter({ lookup, mode, ownerId, clock = Date.now, pilotPort = 3380, legacyPort = 3332, legacyLaunchPort = 3331, diagnostic = e => console.warn(JSON.stringify(e)) }) {
  const cache = new Map();
  async function target(req) {
    const isLaunch = new URL(req.url, 'http://local').pathname === '/__trst/enter';
    const token = routingToken(req);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      // A missing or malformed login never reaches the shared account.
      if (isLaunch || /(?:^|;)\s*trst_cg_proxy\s*=/.test(req.headers.cookie || '')) return { status: 403 };
      return { port: legacyPort };
    }
    const hash = createHash('sha256').update(token).digest('hex');
    let row = !isLaunch && cache.get(hash)?.until > clock() ? cache.get(hash).row : null;
    if (!row) {
      row = await lookup(hash);
      if (cache.size > 2000) cache.clear();
      if (row) cache.set(hash, { row, until: clock() + 10_000 });
    }
    if (!row?.user_id || !['account_1', 'account_2', 'account_3'].includes(row.provider_account_key)) return { status: 403 };
    if (row.status !== (isLaunch ? 'issued' : 'active') || !(Date.parse(row.expires_at) > clock())) return { status: 403 };
    // All three accounts are the same ChatGPT login, so the same rules cover each.
    const current = mode(), owner = row.user_id === ownerId;
    // Account 1 opens only after the block has been proven; 2 and 3 were already open and stay so, with the block.
    if (!owner && current !== 'open' && row.provider_account_key === 'account_1') return { status: 503, message: CLOSED_MESSAGE };
    const customer = !owner || current === 'test';
    if (row.provider_account_key === 'account_1') return { port: pilotPort, customer };
    return { port: isLaunch ? legacyLaunchPort : legacyPort, customer };
  }
  const refuse = (res, status, message) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: message }));
  };
  // Kept from the previous router: remembers which app served the launch.
  function mark(req, r, port) {
    if (new URL(req.url, 'http://local').pathname !== '/__trst/enter' || r.statusCode !== 302) return;
    const marker = '__Host-trst_owner_route=' + (port === pilotPort ? '1' : '; Max-Age=0') + '; Path=/; Secure; HttpOnly; SameSite=Lax';
    r.headers['set-cookie'] = [...(r.headers['set-cookie'] || []), marker];
  }
  function forward(req, res, port, body, scrub) {
    const headers = { ...req.headers };
    if (scrub) { delete headers['accept-encoding']; delete headers['if-none-match']; delete headers['if-modified-since']; }
    if (body) { headers['content-length'] = String(body.length); delete headers['transfer-encoding']; }
    const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers }, r => {
      mark(req, r, port);
      if (!scrub || !/json/i.test(r.headers['content-type'] ?? '')) { res.writeHead(r.statusCode, r.headers); r.pipe(res); return; }
      const parts = [];
      r.on('data', c => parts.push(c));
      r.on('error', () => res.destroy());
      r.on('end', () => {
        try {
          const out = Buffer.from(JSON.stringify(hideBlockedApps(JSON.parse(plain(Buffer.concat(parts), r.headers['content-encoding']).toString('utf8')))));
          const h = { ...r.headers, 'content-length': String(out.length), 'cache-control': 'no-store' };
          delete h['content-encoding']; delete h['transfer-encoding']; delete h.etag;
          res.writeHead(r.statusCode, h);
          res.end(out);
        } catch { refuse(res, 502, 'Please retry.'); }
      });
    });
    upstream.on('error', () => { if (!res.headersSent) refuse(res, 503, 'ChatGPT unavailable. Please retry.'); else res.destroy(); });
    res.on('close', () => upstream.destroy());
    if (body) upstream.end(body); else req.pipe(upstream);
  }
  const server = http.createServer(async (req, res) => {
    if (req.url === '/__trst/router-health') { res.end('ready'); return; }
    try {
      const to = await target(req);
      if (!to.port) return refuse(res, to.status, to.message ?? 'Account access unavailable.');
      if (to.customer && blockedByPath(req.method, req.url)) return refuse(res, 403, BLOCKED_MESSAGE);
      const scrub = to.customer && isListing(req.url);
      if (!to.customer || !needsBodyCheck(req)) return forward(req, res, to.port, undefined, scrub);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_INSPECT_BYTES) return refuse(res, 413, 'Request too large.');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const text = plain(body, req.headers['content-encoding']);
      // A body that cannot be read cannot be checked, so it is refused.
      if (!text || blockedByBody(text)) return refuse(res, 403, BLOCKED_MESSAGE);
      forward(req, res, to.port, body, scrub);
    } catch (error) {
      diagnostic({ component: 'account-router', kind: 'request_failed', errorName: String(error?.name || 'Error') });
      refuse(res, 503, 'Launch unavailable. Please retry.');
    }
  });
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    try {
      const to = await target(req);
      if (!to.port || (to.customer && blockedByPath(req.method, req.url))) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      const upstream = net.connect(to.port, '127.0.0.1', () => {
        upstream.write(req.method + ' ' + req.url + ' HTTP/' + req.httpVersion + '\r\n' + Object.entries(req.headers).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    } catch {
      socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    }
  });
  return server;
}
