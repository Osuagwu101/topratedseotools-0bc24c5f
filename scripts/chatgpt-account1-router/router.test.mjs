import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { createAccountRouter } from './router.mjs';
import { appsAreClear, createAppWatch, BLOCKED_CONNECTORS } from './guard.mjs';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const token = 'q'.repeat(43), cookie = 'trst_cg_proxy=' + token;

async function setup() {
  const state = { clear: true, row: { user_id: 'customer', provider_account_key: 'account_1', status: 'active', expires_at: new Date(Date.now() + 60000).toISOString() } };
  const hits = [];
  const app = name => http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; hits.push(name); res.end(name + ':' + body); });
  const pilot = app('pilot'), legacy = app('legacy');
  const router = createAccountRouter({ lookup: async () => ({ ...state.row }), appsClear: () => state.clear, ownerId: 'owner', pilotPort: await listen(pilot), legacyPort: await listen(legacy), diagnostic: () => {} });
  const base = 'http://127.0.0.1:' + await listen(router);
  const call = async (path, options = {}) => {
    const r = await fetch(base + path, { ...options, headers: { cookie, ...options.headers } });
    return { status: r.status, text: await r.text() };
  };
  const post = (path, body, headers = {}) => call(path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
  const stop = () => { for (const s of [router, pilot, legacy]) { s.closeAllConnections(); s.close(); } };
  return { state, hits, call, post, stop };
}

test('every active Account 1 customer reaches the server-browser app', async () => {
  const t = await setup();
  assert.equal((await t.call('/')).text, 'pilot:');
  const chat = '{"messages":[{"content":{"parts":["how do I use github and gmail?"]}}]}';
  assert.equal((await t.post('/backend-api/f/conversation', chat)).text, 'pilot:' + chat);
  t.stop();
});

test('customers are closed out while any blocked app is linked; the owner is not', async () => {
  const t = await setup();
  t.state.clear = false;
  assert.equal((await t.call('/')).status, 503);
  assert.equal(t.hits.length, 0);
  t.state.row = { ...t.state.row, user_id: 'owner' };
  assert.equal((await t.call('/', { headers: { cookie: 'trst_cg_proxy=' + 'o'.repeat(43) } })).status, 200);
  t.stop();
});

test('blocked apps cannot be named, connected or installed', async () => {
  const t = await setup();
  for (const id of Object.values(BLOCKED_CONNECTORS)) {
    assert.equal((await t.post('/backend-api/f/conversation', `{"selected_connector_ids":["${id}"]}`)).status, 403);
    assert.equal((await t.call('/backend-api/aip/connectors/' + id)).status, 403);
  }
  assert.equal((await t.post('/backend-api/aip/connectors/links/oauth', '{}')).status, 403);
  assert.equal((await t.post('/backend-api/ps/plugins/x/install', '{}')).status, 403);
  assert.equal((await t.post('/backend-api/f/conversation', 'x', { 'content-encoding': 'gzip' })).status, 403);
  assert.equal((await t.post('/backend-api/f/conversation', gzipSync(`{"a":"${BLOCKED_CONNECTORS.GitHub}"}`), { 'content-encoding': 'gzip' })).status, 403);
  assert.equal(t.hits.length, 0);
  assert.equal((await t.post('/backend-api/aip/connectors/links/list_accessible', '{}')).status, 200);
  assert.equal((await t.call('/backend-api/ps/plugins/installed')).status, 200);
  assert.equal((await t.post('/backend-api/f/conversation', gzipSync('{"a":1}'), { 'content-encoding': 'gzip' })).status, 200);
  t.stop();
});

test('bad, expired or unknown logins are refused', async () => {
  const t = await setup();
  assert.equal((await t.call('/', { headers: { cookie: 'trst_cg_proxy=bad' } })).status, 403);
  t.state.row = { ...t.state.row, expires_at: new Date(0).toISOString() };
  assert.equal((await t.call('/')).status, 403);
  assert.equal(t.hits.length, 0);
  t.stop();
});

test('accounts 2 and 3 stay on the older app', async () => {
  const t = await setup();
  t.state.row = { ...t.state.row, provider_account_key: 'account_2' };
  assert.equal((await t.call('/')).text, 'legacy:');
  t.stop();
});

test('the app watch fails closed', async () => {
  assert.equal(appsAreClear([]), true);
  assert.equal(appsAreClear([{ name: 'GitHub', connector_id: 'x' }]), false);
  assert.equal(appsAreClear([{ name: 'other', connector_id: BLOCKED_CONNECTORS.Supabase }]), false);
  assert.equal(appsAreClear(undefined), false);
  let now = 1000, fail = false;
  const watch = createAppWatch({ list: async () => { if (fail) throw Error(); return []; }, clock: () => now });
  assert.equal(watch.clear(), false);
  await watch.refresh();
  assert.equal(watch.clear(), true);
  fail = true; now += 91000;
  await watch.refresh();
  assert.equal(watch.clear(), false);
});
