import assert from "node:assert/strict";
import { applyFixedChatGptIdentity, upstreamHeaders } from "../src/lib/chatgpt-proxy.server";

const writer = new Request("https://x.test/", {
  headers: { "user-agent": "WriterBrowser/1", "sec-ch-ua": '"Safari"', "sec-ch-ua-platform": '"iOS"', "oai-device-id": "writer-device" },
});
const cookie = "a=1; oai-did=shared-device-123; b=2";

// off by default: writer details pass through
const off = new Headers({ "User-Agent": "WriterBrowser/1", "oai-device-id": "writer-device" });
applyFixedChatGptIdentity(off, cookie, "https://chatgpt.com", {});
assert.equal(off.get("User-Agent"), "WriterBrowser/1");
assert.equal(off.get("oai-device-id"), "writer-device");

// on: fixed browser and saved device id
const on = new Headers({ "User-Agent": "WriterBrowser/1", "oai-device-id": "writer-device" });
applyFixedChatGptIdentity(on, cookie, "https://chatgpt.com", { CHATGPT_FIXED_IDENTITY: "1" });
assert.match(on.get("User-Agent")!, /Chrome\/142/);
assert.equal(on.get("sec-ch-ua-platform"), '"Windows"');
assert.equal(on.get("oai-device-id"), "shared-device-123");

// on, no saved device id: writer's id is dropped, none sent
const none = new Headers({ "oai-device-id": "writer-device" });
applyFixedChatGptIdentity(none, "a=1", "https://chatgpt.com", { CHATGPT_FIXED_IDENTITY: "1" });
assert.equal(none.get("oai-device-id"), null);

// third-party host: no device id added
const cdn = new Headers();
applyFixedChatGptIdentity(cdn, cookie, "https://cdn.oaistatic.com", { CHATGPT_FIXED_IDENTITY: "1" });
assert.equal(cdn.get("oai-device-id"), null);

// The proxy omits writer metadata regardless of the legacy identity setting.
const previousIdentitySetting = process.env.CHATGPT_FIXED_IDENTITY;
try {
  for (const setting of ["0", "1"]) {
    process.env.CHATGPT_FIXED_IDENTITY = setting;
    for (const origin of ["https://chatgpt.com", "https://cdn.oaistatic.com"]) {
      const headers = upstreamHeaders(writer, cookie, origin, origin === "https://chatgpt.com");
      for (const name of ["User-Agent", "oai-device-id", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform"]) {
        assert.equal(headers.get(name), null, name + " must stay private");
      }
    }
  }
} finally {
  if (previousIdentitySetting === undefined) delete process.env.CHATGPT_FIXED_IDENTITY;
  else process.env.CHATGPT_FIXED_IDENTITY = previousIdentitySetting;
}
console.log("chatgpt-fixed-identity ok");
