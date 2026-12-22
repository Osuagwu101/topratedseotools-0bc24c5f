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

test('public hashed bundles cannot starve the browser or forward writer metadata', async () => {
  const saved={...process.env}, original=globalThis.fetch;
  const seen:Array<{url:string,init?:RequestInit}>=[];
  globalThis.fetch=(async(url,init)=>{seen.push({url:String(url),init});return new Response('fixture');}) as typeof fetch;
  try {
    Object.assign(process.env,{CHATGPT_BROWSER_PILOT:'1',CHATGPT_PROXY_PUBLIC_ORIGIN:'https://chatgpt-pilot.topratedseotools.com',
      CHATGPT_PILOT_RELAY_URL:'http://127.0.0.1:6139/request',CHATGPT_PILOT_RELAY_KEY:'test'.padEnd(40,'x'),
      CHATGPT_STRICT_BROWSER_PRIVACY:'1',CHATGPT_PILOT_USER_IDS:'test-owner'});
    await fetchChatGptPilot('https://chatgpt.com/cdn/assets/startup/123.a7053fbbf9.js?email=synthetic@example.test',{
      headers:{accept:'application/javascript',cookie:'private','authorization':'Bearer private','user-agent':'writer','x-forwarded-for':'192.0.2.1'},
    });
    assert.equal(seen[0].url,'https://chatgpt.com/cdn/assets/startup/123.a7053fbbf9.js');
    assert.deepEqual(Object.fromEntries(new Headers(seen[0].init?.headers)),{accept:'application/javascript'});
    assert.equal(seen[0].init?.credentials,'omit');
    assert.equal(seen[0].init?.referrerPolicy,'no-referrer');
    await fetchChatGptPilot('https://chatgpt.com/cdn/assets/async/7c7ffac3462a.css');
    assert.equal(seen[1].url,'https://chatgpt.com/cdn/assets/async/7c7ffac3462a.css');
    for (const [path,method] of [['/backend-api/me','GET'],['/api/auth/session','GET'],['/cdn/assets/startup/not-versioned.js','GET'],['/cdn/assets/startup/123.a7053fbbf9.js','POST']]) {
      await fetchChatGptPilot('https://chatgpt.com'+path,{method});
      assert.equal(seen.at(-1)?.url,'http://127.0.0.1:6139/request');
    }
  } finally {process.env=saved;globalThis.fetch=original;}
});
