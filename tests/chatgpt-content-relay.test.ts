import assert from "node:assert/strict";
import { issueChatGptContentLink, relayChatGptContent, rewriteChatGptContentLinks } from "../src/lib/chatgpt-content-relay.server";
const owner = { userId: "writer-a", sessionId: "session-a", account: "account_2" };
const signed = "https://files.oaiusercontent.com/file-test?sig=original-signature&device_id=signed-value";
let calls = 0;
const captured: any[] = [];
const provider = (async (url: any, init: any) => {
  calls++; captured.push({ url: String(url), headers: new Headers(init.headers), body: init.body, redirect: init.redirect });
  return new Response("original bytes", { headers: { "content-type": "text/plain", "set-cookie": "provider-cookie=secret" } });
}) as typeof fetch;
const link = issueChatGptContentLink(signed, owner, "");
const request = new Request("https://local.test" + link, { headers: {
  cookie: "writer-cookie", authorization: "writer-bearer", "user-agent": "private-browser",
  "oai-device-id": "private-device", "x-forwarded-for": "192.0.2.1", referer: "private-referrer",
} });
for (const other of [{ ...owner, userId: "writer-b" }, { ...owner, sessionId: "session-b" }, { ...owner, account: "account_1" }]) {
  assert.equal((await relayChatGptContent(request, link, other, undefined, provider))!.status, 404);
}
assert.equal(calls, 0, "A foreign grant must not contact the upstream service");
const response = (await relayChatGptContent(request, link, owner, undefined, provider))!;
assert.equal(await response.text(), "original bytes"); assert.equal(calls, 1);
assert.equal(captured[0].url, signed, "Do not corrupt signed provider URL fields");
for (const key of ["cookie", "authorization", "user-agent", "oai-device-id", "x-forwarded-for", "referer"]) assert.equal(captured[0].headers.get(key), null);
assert.equal(response.headers.get("set-cookie"), null); assert.equal(captured[0].redirect, "error");
const uploadLink = issueChatGptContentLink(signed, owner, "", true);
const body = new TextEncoder().encode("file content remains exactly intact").buffer;
const put = new Request("https://local.test" + uploadLink, { method: "PUT", headers: { "content-type": "text/plain", cookie: "writer-cookie" }, body });
assert.equal((await relayChatGptContent(put, uploadLink, { ...owner, readOnly: true }, body, provider))!.status, 405);
assert.equal((await relayChatGptContent(put, uploadLink, owner, body, provider))!.status, 200);
assert.equal(captured[1].body, body); assert.equal(captured[1].headers.get("x-ms-blob-type"), "BlockBlob");
assert.equal((await relayChatGptContent(put, link, owner, body, provider))!.status, 405);
for (const url of ["http://files.oaiusercontent.com/file", "https://evil.test/file", "https://files.oaiusercontent.com.evil.test/file", "https://user:secret@files.oaiusercontent.com/file", "https://files.oaiusercontent.com:8443/file"]) {
  assert.throws(() => issueChatGptContentLink(url, owner, ""));
}
const mapped: any = rewriteChatGptContentLinks({ upload_url: signed, download_url: signed, user_text: "unchanged" }, owner, "/api/chatgpt-proxy");
assert(mapped.upload_url.startsWith("/api/chatgpt-proxy/__trst/content/")); assert(mapped.download_url !== mapped.upload_url);
assert.equal(mapped.user_text, "unchanged");
const originalNow = Date.now; const expire = issueChatGptContentLink(signed, owner, "");
try {
  Date.now = () => originalNow() + 16 * 60_000;
  assert.equal((await relayChatGptContent(new Request("https://local.test" + expire), expire, owner, undefined, provider))!.status, 404);
} finally { Date.now = originalNow; }
console.log("chatgpt scoped content relay checks passed");
