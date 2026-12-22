#!/usr/bin/env node
// Run on the server with the private relay EnvironmentFile. Output contains no session payload.
import assert from "node:assert/strict";

const relay = "http://127.0.0.1:6139";
const app = "http://127.0.0.1:3379";
const key = process.env.CHATGPT_PILOT_RELAY_KEY;
if (!key || key.length < 32) throw Error("The private pilot relay key is unavailable.");

async function relayRequest(body, path = "/request", authorised = true) {
  return fetch(relay + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorised ? { Authorization: "Bearer " + key } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
    redirect: "error",
  });
}
const result = {};
const appResponse = await fetch(app + "/api/chatgpt-proxy/", {
  headers: { Host: "chatgpt-pilot.topratedseotools.com" },
  redirect: "manual", signal: AbortSignal.timeout(10000),
});
result.appAnonymousStatus = appResponse.status;
await appResponse.body?.cancel();
assert.equal(result.appAnonymousStatus, 401, "The app must reject unsigned pilot access.");

const missing = await relayRequest({}, "/request", false);
result.missingRelayKeyStatus = missing.status;
await missing.body?.cancel();
assert.equal(missing.status, 401);

const second = await relayRequest({ account: "account_2", path: "/", method: "GET" });
result.accountTwoStatus = second.status;
await second.body?.cancel();
assert.equal(second.status, 400, "The pilot cannot serve Account 2.");

const imported = await relayRequest({ cookies: [] }, "/session");
result.cookieImportStatus = imported.status;
await imported.body?.cancel();
assert.equal(imported.status, 404, "The pilot must have no cookie-import endpoint.");

const targetsResponse = await fetch("http://127.0.0.1:9239/json/list", {
  signal: AbortSignal.timeout(10000),
});
const targets = await targetsResponse.json();
const page = targets.find(target => target.type === "page" && target.url.startsWith("https://chatgpt.com/"));
result.providerPagePresent = Boolean(page);
assert(page, "The pilot browser has not reached the normal provider page.");

const sessionResponse = await relayRequest({
  account: "account_1", path: "/api/auth/session", method: "GET", headers: { accept: "application/json" },
});
result.providerSessionStatus = sessionResponse.status;
result.providerChallenge = sessionResponse.headers.get("cf-mitigated") === "challenge";
const json = (sessionResponse.headers.get("content-type") || "").includes("application/json");
let authenticated = false;
if (sessionResponse.ok && json) {
  const payload = await sessionResponse.json();
  authenticated = typeof payload?.accessToken === "string" && payload.accessToken.length > 0 && !payload.error;
} else {
  await sessionResponse.body?.cancel();
}
result.providerAuthenticated = authenticated;
result.nativeAcceptance = authenticated ? "ready-for-signed-in-tests"
  : result.providerChallenge ? "normal-provider-verification-required"
  : sessionResponse.ok && json ? "normal-provider-sign-in-required"
  : "provider-session-check-unavailable";
console.log(JSON.stringify(result));
// An unsigned provider browser is an incomplete acceptance check, even when transport works.
process.exitCode = authenticated ? 0 : 2;
