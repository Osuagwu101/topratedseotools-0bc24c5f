import { test, mock } from "bun:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import vm from "node:vm";

let currentSession: any = null;
mock.module("../src/lib/chatgpt-proxy.server", () => ({
  requireProxySession: async () => currentSession,
}));
const {
  issuePilotVoiceConfiguration, pilotVoiceBootstrap, handlePilotVoiceConfiguration, pilotChatGptBootstrap,
} = await import("../src/lib/chatgpt-pilot-voice.server");

const saved = { ...process.env };
const origin = "https://chatgpt-pilot.topratedseotools.com";
process.env.CHATGPT_BROWSER_PILOT = "1";
process.env.CHATGPT_PROXY_PUBLIC_ORIGIN = origin;
process.env.CHATGPT_STRICT_BROWSER_PRIVACY = "1";
process.env.CHATGPT_PILOT_RELAY_URL = "http://127.0.0.1:6139/request";
process.env.CHATGPT_PILOT_RELAY_KEY = "synthetic-http-key".padEnd(40, "x");
process.env.CHATGPT_PILOT_USER_IDS = "synthetic-owner";
process.env.CHATGPT_PILOT_TURN_URLS = "turn:voice-pilot.topratedseotools.com:3478?transport=udp,turns:voice-pilot.topratedseotools.com:5349?transport=tcp";
process.env.CHATGPT_PILOT_TURN_SECRET = "synthetic-turn-key".padEnd(40, "x");

test("TURN credentials expire, match coturn, and do not contain writer identity", () => {
  const issued = issuePilotVoiceConfiguration(1_000_000)!;
  const server = issued.iceServers[0];
  assert.equal(issued.expiresAt, 1900);
  assert.match(server.username!, /^1900:[a-f0-9]{32}$/);
  assert.equal(server.credential, createHmac("sha1", process.env.CHATGPT_PILOT_TURN_SECRET!)
    .update(server.username!).digest("base64"));
  assert.notEqual(issuePilotVoiceConfiguration(1_000_000)!.iceServers[0].username, server.username);
  assert.doesNotMatch(JSON.stringify(issued), /synthetic-owner|synthetic-turn-key/);
  const url = process.env.CHATGPT_PILOT_TURN_URLS;
  for (const invalid of ["stun:outside.test:3478", "turn:outside.test:3478", "", "turn:voice-pilot.topratedseotools.com:22"]) {
    process.env.CHATGPT_PILOT_TURN_URLS = invalid;
    assert.throws(() => issuePilotVoiceConfiguration());
  }
  process.env.CHATGPT_PILOT_TURN_URLS = url;
});

test("native peer construction and reconfiguration always use the pilot relay", () => {
  let clock = 1_000_000;
  const issued = issuePilotVoiceConfiguration(clock)!;
  const calls: any[] = [];
  class NativePeer {
    constructor(config: unknown) { calls.push(config); }
    setConfiguration(config: unknown) { calls.push(config); }
  }
  const browser: any = {
    window: null, RTCPeerConnection: NativePeer, webkitRTCPeerConnection: NativePeer,
    Date: { now: () => clock }, DOMException,
    setInterval() {},
  };
  browser.window = browser;
  vm.runInNewContext(pilotVoiceBootstrap(issued, ""), browser);
  const peer = new browser.RTCPeerConnection({
    iceServers: [{ urls: "stun:outside.test" }], iceTransportPolicy: "all",
    bundlePolicy: "max-bundle",
  });
  peer.setConfiguration({ iceServers: [], iceTransportPolicy: "all", iceCandidatePoolSize: 10 });
  new browser.webkitRTCPeerConnection();
  for (const config of calls) {
    assert.equal(config.iceTransportPolicy, "relay");
    assert.equal(config.iceCandidatePoolSize, 0);
    assert.equal(config.iceServers[0].username, issued.iceServers[0].username);
    assert.doesNotMatch(JSON.stringify(config), /outside/);
  }
  assert.equal(calls[0].bundlePolicy, "max-bundle");
  clock = issued.expiresAt * 1000;
  assert.throws(() => new browser.RTCPeerConnection(), /private voice relay is unavailable/);
  assert.throws(() => peer.setConfiguration({}), /private voice relay is unavailable/);
  assert.equal(calls.length, 3);
});

test("voice configuration and bootstrap require the pilot owner and reject other accounts", async () => {
  const request = (path = "/__trst/voice-config", site = "same-origin") =>
    new Request(origin + path, { headers: { "sec-fetch-site": site } });
  currentSession = null;
  assert.equal((await handlePilotVoiceConfiguration(request())).status, 403);
  currentSession = { user_id: "synthetic-owner", provider_account_key: "account_2" };
  assert.equal((await handlePilotVoiceConfiguration(request())).status, 403);
  currentSession = { user_id: "unknown", provider_account_key: "account_1" };
  assert.equal((await handlePilotVoiceConfiguration(request())).status, 403);
  currentSession = { user_id: "synthetic-owner", provider_account_key: "account_1" };
  assert.equal((await handlePilotVoiceConfiguration(request(undefined, "cross-site"))).status, 403);
  const response = await handlePilotVoiceConfiguration(request());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  const content = await response.text();
  assert.doesNotMatch(content, /synthetic-owner|synthetic-turn-key/);
  const bootstrap = await pilotChatGptBootstrap(request("/api/chatgpt-proxy-bootstrap"), "");
  assert.equal(bootstrap.status, 200);
  assert.match(bootstrap.headers.get("cache-control")!, /no-store/);
  assert.match(await bootstrap.text(), /PrivatePeerConnection/);
  currentSession.diagnostic_session_id = "read-only";
  assert.equal((await handlePilotVoiceConfiguration(request())).status, 403);
  process.env = saved;
  mock.restore();
});
