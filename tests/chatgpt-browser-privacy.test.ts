import assert from "node:assert/strict";
import vm from "node:vm";
import { chatgptProxyBootstrapResponse } from "../src/lib/chatgpt-proxy-bootstrap.server";
const previousPilot = process.env.CHATGPT_BROWSER_PILOT;
process.env.CHATGPT_BROWSER_PILOT = "1";
const previous = process.env.CHATGPT_STRICT_BROWSER_PRIVACY;
process.env.CHATGPT_STRICT_BROWSER_PRIVACY = "1";
try {
  const script = await chatgptProxyBootstrapResponse("").text();
  const calls: { kind: string; url: string; credentials?: string }[] = [];
  class XHR { open(_method: string, url: string) { calls.push({ kind: "xhr", url }); } }
  class Transport { constructor(url: string) { calls.push({ kind: "transport", url }); } }
  const listeners = new Map<string, any>();
  const origin = "https://chatgpt.topratedseotools.com";
  const browser: any = {
    window: null, Request, Response, URL, DOMException, Reflect, XMLHttpRequest: XHR,
    EventSource: Transport, Worker: Transport, SharedWorker: Transport, WebSocket: Transport,
    navigator: { sendBeacon: (url: string) => { calls.push({ kind: "beacon", url }); return true; },
      serviceWorker: { register: async () => ({}) } },
    location: { origin, href: origin + "/" }, history: { pushState() {}, replaceState() {} },
    document: { addEventListener(name: string, handler: any) { listeners.set(name, handler); }, documentElement: {}, querySelectorAll() { return []; } },
    MutationObserver: class { observe() {} },
  };
  browser.window = browser;
  browser.fetch = async (url: string, init?: RequestInit) => { calls.push({ kind: "fetch", url, credentials: init?.credentials }); return new Response("{}"); };
  vm.createContext(browser); vm.runInContext(script, browser);
  await browser.fetch("https://chatgpt.com/backend-api/me");
  assert.equal(calls[0].url, "/backend-api/me");
  await browser.fetch(origin + "/__trst/content/local-capability");
  assert.equal(calls[1].url, origin + "/__trst/content/local-capability");
  await browser.fetch("https://persistent.oaistatic.com/voice/model.onnx", { credentials: "omit" });
  assert.equal(calls.at(-1)!.credentials, "same-origin");
  assert.equal(calls.at(-1)!.url, "/__host/persistent.oaistatic.com/voice/model.onnx");
  const before = calls.length;
  await assert.rejects(browser.fetch("https://tracking.example.test/events"));
  assert.throws(() => new browser.XMLHttpRequest().open("POST", "https://tracking.example.test/events"));
  assert.equal(browser.navigator.sendBeacon("https://tracking.example.test/events", "private"), false);
  for (const kind of ["EventSource", "Worker", "SharedWorker"]) assert.throws(() => new browser[kind]("https://tracking.example.test/a.js"));
  assert.throws(() => new browser.WebSocket("wss://realtime.chatgpt.com/socket"));
  await assert.rejects(browser.navigator.serviceWorker.register("/worker.js"));
  assert.equal(calls.length, before, "Blocked transports must make no native network call");
  let prevented = false;
  listeners.get("click")({ target: { closest: () => ({ getAttribute: () => "https://tracking.example.test/", setAttribute() {} }) }, preventDefault() { prevented = true; } });
  assert(prevented);
  assert.equal(browser.navigator.sendBeacon("https://chatgpt.com/ces/v1/telemetry/intake", "private"), true);
  assert.equal(calls.at(-1)!.url, "/ces/v1/telemetry/intake", "First-party beacon goes through the authenticated server telemetry filter");
  process.env.CHATGPT_BROWSER_PILOT = "0";
  browser.fetch = async (url: string, init?: RequestInit) => { calls.push({ kind: "fetch", url, credentials: init?.credentials }); return new Response("{}"); };
  vm.runInContext(await chatgptProxyBootstrapResponse("").text(), browser);
  await browser.fetch("https://persistent.oaistatic.com/voice/model.onnx", { credentials: "omit" });
  assert.equal(calls.at(-1)!.credentials, "omit", "Production fetch credential semantics stay unchanged");
} finally {
  if (previousPilot === undefined) delete process.env.CHATGPT_BROWSER_PILOT;
  else process.env.CHATGPT_BROWSER_PILOT = previousPilot;
  if (previous === undefined) delete process.env.CHATGPT_STRICT_BROWSER_PRIVACY;
  else process.env.CHATGPT_STRICT_BROWSER_PRIVACY = previous;
}
console.log("chatgpt strict browser containment harness passed (not a full browser certification)");
