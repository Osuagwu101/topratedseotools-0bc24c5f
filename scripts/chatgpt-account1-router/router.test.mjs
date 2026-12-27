import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { createAccountRouter } from './router.mjs';
import { hideBlockedApps, BLOCKED_CONNECTORS } from './guard.mjs';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const token = 'q'.repeat(43), cookie = 'trst_cg_proxy=' + token;

async function setup() {
  const state = { mode: 'open', row: { user_id: 'customer', provider_account_key: 'account_1', status: 'active', expires_at: new Date(Date.now() + 60000).toISOString() } };
  const hits = [];
  const app = name => http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; hits.push(name); res.end(name + ':' + body); });
  const pilot = app('pilot'), legacy = app('legacy');
  const router = createAccountRouter({ lookup: async () => ({ ...state.row }), mode: () => state.mode, ownerId: 'owner', pilotPort: await listen(pilot), legacyPort: await listen(legacy), diagnostic: () => {} });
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

test('closed and test modes admit only the owner; test mode treats the owner as a customer', async () => {
  const t = await setup();
  t.state.mode = 'closed';
  assert.equal((await t.call('/')).status, 503);
  t.state.row = { ...t.state.row, provider_account_key: 'account_2' };
  const other = { cookie: 'trst_cg_proxy=' + 'c'.repeat(43) };
  assert.equal((await t.call('/', { headers: other })).text, 'legacy:');
  assert.equal((await t.call('/backend-api/settings/x', { method: 'PATCH', headers: other })).status, 403);
  t.state.row = { ...t.state.row, user_id: 'owner', provider_account_key: 'account_1' };
  const owner = { cookie: 'trst_cg_proxy=' + 'o'.repeat(43), 'content-type': 'application/json' };
  const approve = () => t.call('/backend-api/f/conversation', { method: 'POST', headers: owner, body: '{"jit_plugin_data":{"from_client":{}}}' });
  assert.equal((await approve()).status, 200);
  t.state.mode = 'test';
  assert.equal((await approve()).status, 403);
  t.stop();
});

test('customers cannot approve an app action in any form', async () => {
  const t = await setup();
  for (const body of [
    '{"messages":[{"metadata":{"jit_plugin_data":{"from_client":{"user_action":{"data":{"type":"allow","target_message_id":"a"}}}}}}]}',
    '{"messages":[{"metadata":{"jit_plugin_data":{"from\\u005fclient":{}}}}]}',
    '{"x":{"codex_mcp_elicitation_response":{"action":"accept"}}}',
  ]) assert.equal((await t.post('/backend-api/f/conversation', body)).status, 403, body);
  assert.equal((await t.post('/backend-api/f/conversation', 'from_client', { 'content-type': 'application/x-other' })).status, 403);
  assert.equal(t.hits.length, 0);
  assert.equal((await t.post('/backend-api/f/conversation', '{"text":"what does \\"from_client\\": mean?"}')).status, 200);
  t.stop();
});

test('customers cannot change apps or settings, or use live voice', async () => {
  const t = await setup();
  assert.equal((await t.call('/backend-api/settings/account_user_setting', { method: 'PATCH' })).status, 403);
  assert.equal((await t.post('/backend-api/flora/browser/config', '{}')).status, 403);
  assert.equal((await t.post('/realtime/wm', '{}')).status, 403);
  assert.equal(t.hits.length, 0);
  t.stop();
});

test('the four apps are removed from listings', () => {
  const out = hideBlockedApps({ links: [{ name: 'GitHub', connector_id: 'x' }, { name: 'Canva', connector_id: 'c' }],
    plugins: [{ plugin: { name: 'Supabase' } }, { id: BLOCKED_CONNECTORS.Gmail }], byId: { [BLOCKED_CONNECTORS['Remote Desktop Commander']]: {} } });
  assert.deepEqual(out, { links: [{ name: 'Canva', connector_id: 'c' }], plugins: [], byId: {} });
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

