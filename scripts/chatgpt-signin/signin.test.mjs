import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createSignInServer } from './signin.mjs';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const secret = 's'.repeat(48);
const origin = 'https://window.example';

async function setup() {
  const web = http.createServer((req, res) => res.end('screen ' + req.url));
  web.on('upgrade', (req, socket) => socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
  const webPort = await listen(web);
  const state = { signedIn: true, identity: 'owner', running: false, stored: null, now: 1000 };
  const server = createSignInServer({
    secret, publicOrigin: origin, webPort, clock: () => state.now,
    browser: { check: async () => ({ signedIn: state.signedIn, identity: state.identity }) },
    display: { start: async () => { state.running = true; }, stop: async () => { state.running = false; } },
    baseline: { read: () => state.stored, write: v => { state.stored = v; } },
  });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const control = async (path, body = {}, headers = {}) => {
    const r = await fetch(base + '/control/' + path, { method: 'POST', headers: { 'x-trst-signin-secret': secret, ...headers }, body: JSON.stringify(body) });
    return { status: r.status, data: r.headers.get('content-type') === 'application/json' ? await r.json() : null };
  };
  const enter = async url => {
    const r = await fetch(base + new URL(url).pathname + new URL(url).search, { redirect: 'manual' });
    return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const stop = () => { server.closeAllConnections(); server.close(); web.closeAllConnections(); web.close(); };
  return { state, base, port, control, enter, stop };
}
const upgrade = (port, cookie, from = origin) => new Promise(resolve => {
  const s = net.connect(port, '127.0.0.1', () => s.write(`GET /signin/view/websockify HTTP/1.1\r\nHost: x\r\nOrigin: ${from}\r\nCookie: ${cookie}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`));
  s.once('data', d => resolve({ line: String(d).split('\r\n')[0], socket: s }));
});

test('control needs the secret and refuses proxied requests', async () => {
  const t = await setup();
  assert.equal((await t.control('status', {}, { 'x-trst-signin-secret': 'no' })).status, 403);
  assert.equal((await t.control('open', { admin_id: 'a' }, { 'x-forwarded-for': '1.2.3.4' })).status, 403);
  assert.equal(t.state.running, false);
  t.stop();
});

test('link works once, window needs the cookie, only one admin at a time', async () => {
  const t = await setup();
  const opened = await t.control('open', { admin_id: 'a' });
  assert.equal(t.state.stored, 'owner');
  assert.equal((await t.control('open', { admin_id: 'b' })).status, 409);
  assert.equal((await fetch(t.base + '/signin/view/vnc.html')).status, 403);
  const first = await t.enter(opened.data.url);
  assert.equal(first.status, 302);
  assert.equal((await t.enter(opened.data.url)).status, 403);
  const page = await fetch(t.base + '/signin/view/vnc.html', { headers: { cookie: first.cookie } });
  assert.equal(await page.text(), 'screen /vnc.html');
  const bad = await upgrade(t.port, first.cookie, 'https://evil.example');
  assert.match(bad.line, /403/);
  const good = await upgrade(t.port, first.cookie);
  assert.match(good.line, /101/);
  const closed = new Promise(r => good.socket.once('close', r));
  assert.deepEqual((await t.control('close', { admin_id: 'a' })).data, { login: 'signed_in', closed: true });
  await closed;
  assert.equal(t.state.running, false);
  assert.equal((await fetch(t.base + '/signin/view/vnc.html', { headers: { cookie: first.cookie } })).status, 403);
  t.stop();
});

test('expiry closes access', async () => {
  const t = await setup();
  const opened = await t.control('open', { admin_id: 'a' });
  const { cookie } = await t.enter(opened.data.url);
  t.state.now += 15 * 60_000 + 1;
  assert.equal((await fetch(t.base + '/signin/view/vnc.html', { headers: { cookie } })).status, 403);
  assert.equal((await t.control('status')).data.open, false);
  t.stop();
});

test('a different ChatGPT account must be confirmed', async () => {
  const t = await setup();
  await t.control('open', { admin_id: 'a' });
  t.state.identity = 'someone-else';
  assert.deepEqual((await t.control('close', { admin_id: 'a' })).data, { login: 'different_account', closed: false });
  assert.equal(t.state.running, true);
  assert.deepEqual((await t.control('close', { admin_id: 'a', accept_new_account: true })).data, { login: 'signed_in', closed: true });
  assert.equal(t.state.stored, 'someone-else');
  t.stop();
});
