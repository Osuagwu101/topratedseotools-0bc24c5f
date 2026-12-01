/** Run: bun tests/writehuman-session.test.ts */
import assert from "node:assert/strict";
import { buildWriteHumanCookieHeader, parseWriteHumanCookies, verifyWriteHumanSession, writeHumanPassExpiry } from "../src/lib/writehuman-session.server";

// Cookie export formats
assert.equal(buildWriteHumanCookieHeader(JSON.stringify([{ name: "a", value: "1", domain: ".writehuman.ai" }, { name: "b", value: "2", domain: "evil.com" }])), "a=1");
assert.equal(buildWriteHumanCookieHeader(JSON.stringify({ cookies: [{ name: "a", value: "1" }] })), "a=1");
assert.equal(buildWriteHumanCookieHeader(JSON.stringify({ a: "1", b: "2" })), "a=1; b=2");
assert.throws(() => buildWriteHumanCookieHeader("nope"));
assert.throws(() => buildWriteHumanCookieHeader("[]"));
// Header injection is dropped, not forwarded
assert.throws(() => buildWriteHumanCookieHeader(JSON.stringify({ a: "1\r\nX: y" })));

const session = JSON.stringify([{ name: "sb-x-auth-token.0", value: "abc", domain: "writehuman.ai" }]);
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

assert.deepEqual(await verifyWriteHumanSession(session, reply(200, { data: { user: { id: "u1" } }, error: null })), { ok: true });
const expired = await verifyWriteHumanSession(session, reply(401, { data: null, error: "Unauthorized" }));
assert.equal(expired.ok === false && expired.reason, "expired");
const empty = await verifyWriteHumanSession(session, reply(200, { data: null, error: null }));
assert.equal(empty.ok === false && empty.reason, "expired");
const down = await verifyWriteHumanSession(session, (async () => { throw new Error("x"); }) as unknown as typeof fetch);
assert.equal(down.ok === false && down.reason, "unreachable");
const server = await verifyWriteHumanSession(session, reply(500, {}));
assert.equal(server.ok === false && server.reason, "unreachable");
const bad = await verifyWriteHumanSession("not json");
assert.equal(bad.ok === false && bad.reason, "invalid");

// The verification request must go to WriteHuman's /api/me only.
let url = "";
await verifyWriteHumanSession(session, (async (u: string) => { url = u; return new Response("{}", { status: 401 }); }) as unknown as typeof fetch);
assert.equal(url, "https://writehuman.ai/api/me");
// Counts are reported without exposing values
const counted = parseWriteHumanCookies(JSON.stringify([{ name: "a", value: "1" }, { name: "b", value: "x y" }]));
assert.equal(counted.used, 1);
assert.equal(counted.skipped, 1);
const rejected = await verifyWriteHumanSession(session, reply(401, { data: null, error: "Unauthorized" }));
assert.equal(rejected.ok === false && /1 cookie sent; answered 401 then 401/.test(rejected.message), true);
// A non-JSON 403 is a block, not an expired login
const blocked = await verifyWriteHumanSession(session, (async () => new Response("<html>challenge</html>", { status: 403, headers: { "content-type": "text/html" } })) as unknown as typeof fetch);
assert.equal(blocked.ok === false && blocked.reason, "blocked");
// Second, browser-like attempt can succeed where the first fails
let n = 0;
const second = await verifyWriteHumanSession(session, (async () => (++n === 1 ? new Response("{}", { status: 401 }) : new Response(JSON.stringify({ data: { user: { id: "u" } } }), { status: 200 }))) as unknown as typeof fetch);
assert.deepEqual(second, { ok: true });
// Expiry is reported from the Supabase cookie without exposing it
const mk = (exp: number) => "base64-" + Buffer.from(JSON.stringify({ expires_at: exp, access_token: "t" })).toString("base64url");
const nowS = Math.floor(Date.now() / 1000);
assert.equal(writeHumanPassExpiry(JSON.stringify([{ name: "sb-x-auth-token.0", value: mk(nowS + 600) }]))?.expired, false);
assert.equal(writeHumanPassExpiry(JSON.stringify([{ name: "sb-x-auth-token.0", value: mk(nowS - 600) }]))?.expired, true);
assert.equal(writeHumanPassExpiry(JSON.stringify([{ name: "a", value: "b" }])), null);
console.log("writehuman-session: ok");
