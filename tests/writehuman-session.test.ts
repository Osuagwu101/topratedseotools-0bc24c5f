/** Run: bun tests/writehuman-session.test.ts */
import assert from "node:assert/strict";
import { buildWriteHumanCookieHeader, verifyWriteHumanSession } from "../src/lib/writehuman-session.server";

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
console.log("writehuman-session: ok");
