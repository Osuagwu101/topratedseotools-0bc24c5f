import assert from "node:assert/strict";
import { mock } from "bun:test";
import { encryptChatGptSession, normaliseChatGptSession } from "../src/lib/chatgpt-session.server";
process.env.CHATGPT_SESSION_ENCRYPTION_KEY = "11".repeat(32);
process.env.CHATGPT_PROXY_PUBLIC_ORIGIN = "https://chatgpt.topratedseotools.com";
const origin = process.env.CHATGPT_PROXY_PUBLIC_ORIGIN;
const userId = "writer",
  fingerprint = "1".repeat(32),
  cookieToken = "t".repeat(43);
const owned = "11111111-1111-4111-8111-111111111111",
  foreign = "22222222-2222-4222-8222-222222222222";
const diagnostic: any = {
  id: "diagnostic",
  customer_id: userId,
  admin_id: "admin",
  auth_session_id: "auth-session",
  expires_at: new Date(Date.now() + 900_000).toISOString(),
  ended_at: null,
};
const proxy: any = {
  id: "proxy",
  user_id: userId,
  source_kind: "grant",
  source_id: "grant",
  status: "active",
  device_fingerprint: fingerprint,
  expires_at: diagnostic.expires_at,
  provider_account_key: "account_2",
  diagnostic_session_id: diagnostic.id,
};
const controls: any = {
  user_id: userId,
  status: "active",
  device_limit: 2,
  provider_account_key: "account_2",
};
const devices = [
  { id: "device1", user_id: userId, device_fingerprint: "2".repeat(32) },
  { id: "device2", user_id: userId, device_fingerprint: "3".repeat(32) },
];
const tables: any = {
  customer_diagnostic_sessions: [diagnostic],
  profiles: [
    { id: userId, account_status: "active" },
    { id: "admin", account_status: "active" },
  ],
  chatgpt_proxy_sessions: [proxy],
  chatgpt_user_controls: [controls],
  chatgpt_devices: devices,
  tool_settings: [{ tool_slug: "chatgpt", enabled: true, one_click_auth_enabled: true }],
  tool_access_grants: [
    { id: "grant", user_id: userId, tool_slug: "chatgpt", status: "active", expires_at: null },
  ],
  chatgpt_conversation_owners: [
    { user_id: userId, provider_account_key: "account_2", conversation_id: owned },
    { user_id: "other", provider_account_key: "account_2", conversation_id: foreign },
  ],
  chatgpt_provider_accounts: [
    {
      account_key: "account_2",
      status: "stored",
      verified_at: new Date().toISOString(),
      encrypted_payload: encryptChatGptSession(
        normaliseChatGptSession(
          JSON.stringify({
            cookies: [
              {
                name: "__Secure-next-auth.session-token",
                value: "upstream",
                domain: ".chatgpt.com",
                path: "/",
              },
            ],
          }),
        ),
      ),
    },
  ],
};
let adminActive = true,
  deviceWrites = 0;
mock.module("../src/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async () => ({ data: adminActive, error: null }),
    from(table: string) {
      const filters: any = {};
      let patch: any, insert: any;
      const result = () => {
        let rows = (tables[table] ?? []).filter((r: any) =>
          Object.entries(filters).every(([k, v]) =>
            Array.isArray(v) ? v.includes(r[k]) : r[k] === v,
          ),
        );
        if (patch) {
          if (table === "chatgpt_devices") deviceWrites++;
          rows.forEach((r: any) => Object.assign(r, patch));
        }
        if (insert) {
          if (table === "chatgpt_devices") deviceWrites++;
          insert = { id: "issued" + (tables[table]?.length ?? 0), ...insert };
          rows = [insert];
          (tables[table] ??= []).push(insert);
        }
        return { data: rows, error: null };
      };
      const q: any = {
        select() {
          return q;
        },
        eq(k: string, v: any) {
          filters[k] = v;
          return q;
        },
        in(k: string, v: any) {
          filters[k] = v;
          return q;
        },
        gt() {
          return q;
        },
        gte() {
          return q;
        },
        order() {
          return q;
        },
        limit() {
          return q;
        },
        update(p: any) {
          patch = p;
          return q;
        },
        insert(p: any) {
          insert = p;
          return q;
        },
        upsert(p: any) {
          insert = p;
          return q;
        },
        maybeSingle: async () => {
          const r = result();
          return { ...r, data: r.data[0] ?? null };
        },
        then(fn: any) {
          return Promise.resolve(result()).then(fn);
        },
      };
      return q;
    },
  },
}));
const {
  handleChatGPTProxyRequest: handle,
  hashChatGPTProxyToken,
  createChatGPTProxyLaunch,
} = await import("../src/lib/chatgpt-proxy.server");
proxy.token_hash = hashChatGPTProxyToken(cookieToken);
let upstreamCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const path = new URL(String(input)).pathname;
  upstreamCalls.push(`${init.method} ${path}`);
  if (path === "/api/auth/session") return Response.json({ accessToken: "valid-upstream" });
  if (path === "/backend-api/conversation/" + owned)
    return Response.json({
      conversation_id: owned,
      title: "Existing chat",
      mapping: { node: { message: { content: { parts: ["Previous conversation is present"] } } } },
    });
  return Response.json({ items: [] });
}) as typeof fetch;
function request(path: string, method = "GET") {
  return new Request(origin + path, {
    method,
    headers: {
      Cookie: `trst_cg_proxy=${cookieToken}; trst_cg_device=${fingerprint}`,
      Origin: origin,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
  });
}
try {
  const result = await handle(request("/backend-api/conversation/" + owned));
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Previous conversation/);
  const privateChat = await handle(request("/backend-api/conversation/" + foreign));
  assert.equal(privateChat.status, 404);
  for (const [path, method] of [
    ["/backend-api/conversation", "POST"],
    ["/backend-api/files", "POST"],
    ["/backend-api/conversation/" + owned, "PATCH"],
    ["/__trst/history/continue", "POST"],
    ["/backend-api/sentinel/chat-requirements", "PUT"],
  ]) {
    const count = upstreamCalls.length;
    const response = await handle(request(path, method));
    assert.equal(response.status, 403, path);
    assert.equal(upstreamCalls.length, count, "diagnostic mutation reached upstream");
  }
  assert.equal(
    (await handle(request("/backend-api/sentinel/chat-requirements", "POST"))).status,
    200,
  );
  const before = JSON.stringify(devices);
  const launch = await createChatGPTProxyLaunch(userId, fingerprint, "diagnostic");
  const enter = await handle(new Request(launch.launchUrl));
  assert.equal(enter.status, 302);
  assert.equal(deviceWrites, 0);
  assert.equal(JSON.stringify(devices), before);
  assert.equal(controls.status, "active");
  assert.equal(controls.device_limit, 2);
  assert.equal(tables.tool_usage, undefined);
  diagnostic.ended_at = new Date().toISOString();
  assert.equal((await handle(request("/backend-api/conversation/" + owned))).status, 401);
  diagnostic.ended_at = null;
  diagnostic.expires_at = new Date(0).toISOString();
  assert.equal((await handle(request("/backend-api/conversation/" + owned))).status, 401);
  diagnostic.expires_at = new Date(Date.now() + 900_000).toISOString();
  adminActive = false;
  assert.equal((await handle(request("/backend-api/conversation/" + owned))).status, 401);
  adminActive = true;
  controls.status = "suspended";
  await assert.rejects(
    () => createChatGPTProxyLaunch(userId, fingerprint, "diagnostic"),
    /suspended/,
  );
  console.log(
    "diagnostic proxy: owned reads, foreign isolation, mutation denial, device preservation, expiry and admin revocation passed",
  );
} finally {
  globalThis.fetch = realFetch;
}
