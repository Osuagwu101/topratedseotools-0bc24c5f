import { test } from "node:test";
import assert from "node:assert/strict";
import { assertChatGptPilotAccess, fetchChatGptPilot } from "../src/lib/chatgpt-pilot-transport.server";

test("pilot guards reject account two and a production hostname, with no upstream fallback", async () => {
  const saved = {...process.env};
  const original = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async (url,init) => {
    called++;
    assert.equal(String(url),"http://127.0.0.1:6139/request");
    const payload=JSON.parse(String(init?.body));
    assert.equal(payload.account,"account_1");
    assert.deepEqual(payload.headers,{accept:"application/json"});
    return new Response("fixture reply");
  }) as typeof fetch;
  try {
    process.env.CHATGPT_BROWSER_PILOT="1";
    process.env.CHATGPT_PROXY_PUBLIC_ORIGIN="https://chatgpt-pilot.topratedseotools.com";
    process.env.CHATGPT_PILOT_RELAY_URL="http://127.0.0.1:6139/request";
    process.env.CHATGPT_PILOT_RELAY_KEY="fixture-key".padEnd(40,"x");
    process.env.CHATGPT_STRICT_BROWSER_PRIVACY="1";
    process.env.CHATGPT_PILOT_USER_IDS="synthetic-owner";
    assertChatGptPilotAccess("synthetic-owner","account_1");
    assert.throws(()=>assertChatGptPilotAccess("synthetic-owner","account_2"));
    assert.throws(()=>assertChatGptPilotAccess("other","account_1"));
    const response=await fetchChatGptPilot("https://chatgpt.com/backend-api/me",{
      headers:{accept:"application/json",cookie:"writer",authorization:"Bearer writer","user-agent":"writer"},
    });
    assert.equal(await response.text(),"fixture reply");
    assert.equal(called,1);
    process.env.CHATGPT_PROXY_PUBLIC_ORIGIN="https://chatgpt.topratedseotools.com";
    await assert.rejects(()=>fetchChatGptPilot("https://chatgpt.com/"));
    assert.equal(called,1);
  } finally {
    process.env=saved;
    globalThis.fetch=original;
  }
});
