import {oneClickDevices} from "./oneclick-devices.server";
import { CODA_HOST, codaAccess, codaDocumentId, codaOwnerKey, codaFormBody, filterCodaDocuments, filterCodaBootstrap, isCodaRootPath, codaSocketParams, codaReferencedDocuments } from "./grammarly-coda.server";
import { mergeGrammarlyCookies } from "./grammarly-cookie-rotation.server";
import { openCodaSid, sealCodaHandshake } from "../../scripts/grammarly-coda-protocol.mjs";
import {assignedGrammarlyAccount} from "./grammarly-accounts.server";
import {grammarlyAccountMatches,isGrammarlyProviderAccount,type GrammarlyProviderAccount} from "./grammarly-account-policy";
/*
 * Grammarly one-click proxy (dedicated host, e.g. grammarly.topratedseotools.com).
 *
 * Writers launch from their dashboard, exchange a 60-second ticket for an
 * HttpOnly proxy cookie, and use the Grammarly editor through this host. The
 * shared Grammarly login never leaves the server: every upstream request gets
 * the vault cookies and CSRF token added here. The live checking WebSocket is
 * relayed by scripts/grammarly-ws-relay.mjs (nginx routes /__ws/ to it).
 *
 * Shared-account protections:
 *   - account, billing, logout, password and admin surfaces are blocked;
 *   - each writer only sees and opens the documents they created.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  decryptGrammarlySession,
  encryptGrammarlySession,
  normaliseGrammarlySession,
  type GrammarlySessionState,
} from "@/lib/grammarly-session.server";

export const GRAMMARLY_APP_ORIGIN = "https://app.grammarly.com";
export const GRAMMARLY_PROXY_COOKIE = "trst_gr_proxy";
const TOOL_SLUG = "grammarly";
const HANDOFF_TTL_SECONDS = 60;
const SESSION_HOURS = 12;
const MAX_REQUEST_BYTES = 25 * 1024 * 1024;
const CACHE_MS = 30_000;

// ------------------------------------------------------------------ origins

export function grammarlyProxyPublicOrigin() {
  const raw = String(process.env.GRAMMARLY_PROXY_PUBLIC_ORIGIN ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isDedicatedGrammarlyProxyRequest(request: Request) {
  const origin = grammarlyProxyPublicOrigin();
  return !!origin && new URL(request.url).origin === origin;
}

// -------------------------------------------------------------- host rules

/** Grammarly hosts that writers must never reach through the proxy. */
const BLOCKED_HOSTS = new Set([
  "account.grammarly.com",
  "api.payments.grammarly.com",
  "sso.grammarly.com",
  "redirect.grammarly.com",
  "support.grammarly.com",
  "download-windows.grammarly.com",
  "download-mac.grammarly.com",
  "g-mail.grammarly.com",
  "coda.grammarly.com",
]);

export function isGrammarlyHost(host: string) {
  const h = host.toLowerCase();
  return (
    /^[a-z0-9.-]+$/.test(h) &&
    (h === "grammarly.com" || h.endsWith(".grammarly.com") || h.endsWith(".grammarly.io") || h === "codacontent.io")
  );
}

export function isBlockedGrammarlyHost(host: string) {
  return BLOCKED_HOSTS.has(host.toLowerCase());
}

const ALWAYS_BLOCKED_PATH = /(?:^|\/)(?:logout|log_out|log-out|signout|sign_out|sign-out|logout_all)(?:\/|$|\?)/i;

/**
 * Requests that would change or end the shared account for everyone.
 * Reading is allowed; changing account, billing, security or team settings is not.
 */
export function isGrammarlySignOutPath(pathname: string) {
  return ALWAYS_BLOCKED_PATH.test(pathname);
}

/** The main TopRated site for a proxy origin such as https://grammarly.example.com. */
export function grammarlyDashboardUrl(publicOrigin: string) {
  try {
    const u = new URL(publicOrigin);
    const parts = u.hostname.split(".");
    if (parts.length > 2) parts.shift();
    return `${u.protocol}//${parts.join(".")}${u.port ? ":" + u.port : ""}/dashboard`;
  } catch {
    return "/";
  }
}

export function isBlockedGrammarlyRequest(method: string, host: string, pathname: string) {
  const h = host.toLowerCase();
  const m = method.toUpperCase();
  if (isBlockedGrammarlyHost(h)) return true;
  if (ALWAYS_BLOCKED_PATH.test(pathname)) return true;
  const write = !["GET", "HEAD", "OPTIONS"].includes(m);
  if (!write) return false;
  if (h === "auth.grammarly.com") {
    // Token refresh / session checks are fine; anything else (password,
    // email, delete account, profile) is refused.
    return !/(?:^|\/)(?:tokens?|oranonymous|refresh|csrf|grauth)(?:\/|$)/i.test(pathname);
  }
  if (h === "subscription.grammarly.com") return !(m === "POST" && pathname === "/api/v1/referrals/info");
  if (h === "irbis.grammarly.com") return true;
  if (h === "gateway.grammarly.com") {
    return /^\/(?:institution|passport|auth|client-controls|analytics\/api\/institution|cheetah\/v1\/institution|vox\/v2\/institution|knowledge-hub\/v1\/institution)/i.test(pathname);
  }
  if (h === "www.grammarly.com") return true;
  return false;
}

// ------------------------------------------------------------- URL mapping

/** Absolute upstream URL → URL on the proxy host (or null if not Grammarly). */
export function toProxyUrl(absolute: string, publicOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(absolute);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (!isGrammarlyHost(host)) return null;
  const rest = u.pathname + u.search + u.hash;
  if (u.protocol === "wss:" || u.protocol === "ws:") {
    return publicOrigin.replace(/^https:/, "wss:") + "/__ws/" + host + rest;
  }
  if (host === "app.grammarly.com" || host === CODA_HOST) return publicOrigin + rest;
  return publicOrigin + "/__host/" + host + rest;
}

/** Proxy request path → upstream target. */
export function upstreamTarget(requestUrl: string): { url: URL; host: string } | null {
  const req = new URL(requestUrl);
  const m = req.pathname.match(/^\/__host\/([^/]+)(\/.*)?$/);
  if (m) {
    const host = m[1].toLowerCase();
    if (!isGrammarlyHost(host)) return null;
    const url = new URL(`https://${host}${m[2] || "/"}${req.search}`);
    return { url, host };
  }
  const host = isCodaRootPath(req.pathname) ? CODA_HOST : "app.grammarly.com";
  return { url: new URL(`https://${host}${req.pathname}${req.search}`), host };
}

const HOST_RE = "([a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.grammarly\\.(?:com|io)|codacontent\\.io)";

/** Point every absolute Grammarly URL in a text body at the proxy host. */
export function rewriteGrammarlyBody(text: string, publicOrigin: string, debug = false) {
  const wsOrigin = publicOrigin.replace(/^https:/, "wss:");
  const proxyHost = new URL(publicOrigin).hostname;
  const esc = (s: string) => s.replaceAll("/", "\\/");
  const httpTarget = (host: string) =>
    (host.toLowerCase() === "app.grammarly.com" || host.toLowerCase() === CODA_HOST) ? publicOrigin : `${publicOrigin}/__host/${host.toLowerCase()}`;
  return text
    .replace(new RegExp(`https://${HOST_RE}`, "gi"), (_, host) => httpTarget(host))
    .replace(new RegExp(`https:\\\\/\\\\/${HOST_RE}`, "gi"), (_, host) => esc(httpTarget(host)))
    .replace(new RegExp(`wss://${HOST_RE}`, "gi"), (_, host) => `${wsOrigin}/__ws/${host.toLowerCase()}`)
    .replace(new RegExp(`wss:\\\\/\\\\/${HOST_RE}`, "gi"), (_, host) => esc(`${wsOrigin}/__ws/${host.toLowerCase()}`))
    .replace(new RegExp(`(["'(=\\s])//${HOST_RE}`, "gi"), (_, pre, host) => `${pre}${httpTarget(host)}`)
    // The editor writes its cookies for ".grammarly.com"; on the proxy host the
    // browser would refuse them and the editor never finishes starting.
    // Keep the leading dot required by Grammarly's cookie-domain validator.
    .replace(/("cookie"\s*:\s*")\.grammarly\.com(")/g, `$1.${proxyHost}$2`)
    .replace(/(\\"cookie\\"\s*:\s*\\")\.grammarly\.com(\\")/g, `$1.${proxyHost}$2`)
    // Debug switch (cookie trst_debug=1): copy the editor's own log to the console.
    .replace(/"copyLogsToConsole"\s*:\s*false/g, debug ? '"copyLogsToConsole":true' : '"copyLogsToConsole":false');
}

/**
 * Runs before Grammarly's own scripts: maps URLs the editor builds at runtime
 * (fetch, XHR, WebSocket, EventSource, beacons) onto the proxy host, and gives
 * the editor a readable CSRF cookie (the real token is added server-side).
 */
export function grammarlyBootstrapScript(debug = false, formNonce = "trst-proxy") {
  return `<script>(function(){try{${debug ? GRAMMARLY_DEBUG_CAPTURE : ""}
var O=location.origin,W=O.replace(/^https:/,"wss:");
var R=/^(https?|wss?):\\/\\/([a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.grammarly\\.(?:com|io)|codacontent\\.io)(\\/[^]*)?$/i;
function map(u){try{var s=String(u instanceof URL?u.href:u);var local=new URL(s,O);if(/^wss?:$/.test(local.protocol)&&local.host===location.host&&/^\\/(?:collab|document_server)\\/?$/.test(local.pathname))return W+"/__ws/coda.grammarly.com"+local.pathname+local.search;if(/^wss?:$/.test(local.protocol)&&local.host===location.host&&/^\\/documents\\/\\d+\\/ws$/.test(local.pathname))return W+"/__ws/dox.grammarly.com"+local.pathname+local.search;var m=s.match(R);if(!m)return u;var h=m[2].toLowerCase(),r=m[3]||"/";
if(/^wss?$/i.test(m[1]))return W+"/__ws/"+h+r;if(h==="app.grammarly.com"||h==="coda.grammarly.com")return O+r;return O+"/__host/"+h+r;}catch(e){return u}}
var F=window.fetch;window.fetch=function(i,n){if(typeof i==="string"||i instanceof URL)return F.call(this,map(i),n);if(i&&i.url){var t=map(i.url);if(t!==i.url)i=new Request(t,i)}return F.call(this,i,n)};
var X=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=map(u);return X.apply(this,arguments)};
var S=window.WebSocket;function WS(u,p){return p===undefined?new S(map(u)):new S(map(u),p)}WS.prototype=S.prototype;["CONNECTING","OPEN","CLOSING","CLOSED"].forEach(function(k){WS[k]=S[k]});window.WebSocket=WS;
if(window.EventSource){var E=window.EventSource;window.EventSource=function(u,c){return new E(map(u),c)};window.EventSource.prototype=E.prototype}
if(navigator.sendBeacon){var B=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return B(map(u),d)}}
var WO=window.open;window.open=function(u){if(u){var t=map(u);if(t===u&&/^https?:/i.test(String(u))&&!String(u).startsWith(O))return null;arguments[0]=t}return WO.apply(this,arguments)};
var CD=Object.getOwnPropertyDescriptor(Document.prototype,"cookie");if(CD&&CD.set){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return CD.get.call(document)},set:function(v){CD.set.call(document,String(v).replace(/;\\s*domain=[^;]*/ig,""))}})}
document.cookie="csrf-token="+${JSON.stringify(formNonce)}+"; path=/; secure; samesite=lax";
document.cookie="csrf_token="+${JSON.stringify(formNonce)}+"; path=/; secure; samesite=lax";
}catch(e){}})();</script>`;
}

/** Troubleshooting only (cookie trst_debug=1): surface editor errors and log uploads in the console. */
const GRAMMARLY_DEBUG_CAPTURE = `
window.addEventListener("error",function(e){console.warn("[trst] error",e.message,e.filename,e.lineno,e.error&&e.error.stack&&String(e.error.stack).slice(0,600))});
window.addEventListener("unhandledrejection",function(e){var r=e.reason;console.warn("[trst] rejection",r&&(r.message||String(r)).slice(0,300),r&&r.stack&&String(r.stack).slice(0,600))});
(function(){
function show(tag,u,b){try{
var out=function(t){console.warn("[trst] "+tag,String(u).slice(0,80),String(t).slice(0,6000))};
if(b==null)return;if(typeof b==="string")return out(b);
var toBuf=b instanceof Blob?b.arrayBuffer():Promise.resolve(b instanceof ArrayBuffer?b:(b.buffer?b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength):null));
toBuf.then(function(buf){if(!buf)return;var u8=new Uint8Array(buf);
if(u8[0]===31&&u8[1]===139&&window.DecompressionStream){return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"))).text().then(out)}
out(new TextDecoder().decode(u8))}).catch(function(){})}catch(x){}}
var F0=window.fetch;window.fetch=function(i,n){try{var u=String(typeof i==="string"?i:i&&i.url);if(/f-log|logv2|crash/.test(u))show("log-upload",u,n&&n.body)}catch(x){}var pending=F0.apply(this,arguments);try{var label=new URL(String(typeof i==="string"?i:i&&i.url),location.href).pathname;console.warn("[trst] request",label);pending.then(function(r){console.warn("[trst] response",label,r.status)},function(e){console.warn("[trst] fetch-failed",label,String(e).slice(0,120))})}catch(x){}return pending};
var XO0=XMLHttpRequest.prototype.open,XS0=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__trstU=String(u);return XO0.apply(this,arguments)};XMLHttpRequest.prototype.send=function(b){try{if(/f-log|logv2|crash/.test(this.__trstU||""))show("log-upload",this.__trstU,b)}catch(x){}try{var xhr=this,label=new URL(this.__trstU||"",location.href).pathname;console.warn("[trst] xhr-request",label);this.addEventListener("loadend",function(){console.warn("[trst] xhr-response",label,xhr.status)},{once:true})}catch(x){}return XS0.apply(this,arguments)};
if(navigator.sendBeacon){var SB0=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){try{if(/f-log|logv2|crash/.test(String(u)))show("beacon",u,d)}catch(x){}return SB0(u,d)}}
})();
`;

// --------------------------------------------------------------- the vault

export async function loadEncryptedSession(account:GrammarlyProviderAccount="account_1",allowUnverified=false) {
 if(!isGrammarlyProviderAccount(account))throw Error("Invalid Grammarly account.");
 const {data,error}=await (supabaseAdmin as any).from("grammarly_provider_accounts")
 .select("encrypted_payload,status,verified_at").eq("account_key",account).maybeSingle();
 if(error||data?.status!=="stored"||!data.encrypted_payload||(account==="account_2"&&!allowUnverified&&!data.verified_at))throw Error("Assigned Grammarly account requires an Admin connection refresh.");
 return String(data.encrypted_payload);
}

export function grammarlyCookieHeader(state: GrammarlySessionState, host: string) {
  const h = host.toLowerCase();
  return state.cookies
    .filter((c) => {
      const d = c.domain.toLowerCase().replace(/^\./, "");
      return (h === d || h.endsWith("." + d)) && !(c.expires && c.expires>0 && c.expires*1000<=Date.now());
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

/** Keep the vault in step when Grammarly rotates its auth cookies. */
export async function persistRotatedCookies(setCookies: string[],account:GrammarlyProviderAccount,snapshot:string,sourceHost?:string) {
  if (!setCookies.length) return snapshot;
  const state:GrammarlySessionState = JSON.parse(decryptGrammarlySession(snapshot));
  const next = sourceHost ? mergeGrammarlyCookies(state,setCookies,sourceHost) : mergeGrammarlyCookies(state,setCookies,"grammarly.com");
  if(JSON.stringify(next)===JSON.stringify(state))return snapshot;
  const encrypted = encryptGrammarlySession(normaliseGrammarlySession(JSON.stringify(next)));
  const now = new Date().toISOString();
  const {error}=await (supabaseAdmin as any)
    .from(account==="account_1"?"tool_authorized_sessions":"grammarly_provider_accounts")
    .update({ encrypted_payload: encrypted, updated_at: now,rotated_at:now })
    .eq(account==="account_1"?"tool_slug":"account_key",account==="account_1"?TOOL_SLUG:account)
    .eq("status", "stored").eq("encrypted_payload",snapshot);
  if(error)throw Error("Could not preserve Grammarly session rotation.");
  return encrypted;
}

// --------------------------------------------------------------- access

const unexpired = (v: string | null | undefined) => !v || new Date(v).getTime() > Date.now();

function isActiveOrder(o: any) {
  return (
    o.status === "approved" &&
    String(o.payment_status ?? "") === "successful" &&
    unexpired(o.expires_at) &&
    (String(o.access_type ?? "shared") !== "private" || String(o.fulfilment_status ?? "") === "active")
  );
}

type Source = { kind: "order" | "grant"; id: string };

async function findActiveAccess(userId: string): Promise<Source | null> {
  const { data: orders } = await (supabaseAdmin as any)
    .from("tool_orders")
    .select("id, expires_at, access_type, fulfilment_status, payment_status, status")
    .eq("user_id", userId)
    .eq("tool_slug", TOOL_SLUG)
    .eq("status", "approved")
    .order("created_at", { ascending: false })
    .limit(20);
  const order = ((orders ?? []) as any[]).find(isActiveOrder);
  if (order) return { kind: "order", id: String(order.id) };
  const { data: grants } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("id, expires_at, status")
    .eq("user_id", userId)
    .eq("tool_slug", TOOL_SLUG)
    .eq("status", "active")
    .order("granted_at", { ascending: false })
    .limit(20);
  const grant = ((grants ?? []) as any[]).find((g) => unexpired(g.expires_at));
  return grant ? { kind: "grant", id: String(grant.id) } : null;
}

async function sourceStillActive(userId: string, source: Source) {
  if (source.kind === "order") {
    const { data } = await (supabaseAdmin as any)
      .from("tool_orders")
      .select("expires_at, access_type, fulfilment_status, payment_status, status")
      .eq("id", source.id)
      .eq("user_id", userId)
      .maybeSingle();
    return !!(data && isActiveOrder(data));
  }
  const { data } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("expires_at, status")
    .eq("id", source.id)
    .eq("user_id", userId)
    .maybeSingle();
  return !!(data && data.status === "active" && unexpired(data.expires_at));
}

async function requireToolEnabled() {
  const { data } = await (supabaseAdmin as any)
    .from("tool_settings")
    .select("enabled, one_click_auth_enabled")
    .eq("tool_slug", TOOL_SLUG)
    .maybeSingle();
  if (!data || data.enabled === false || !data.one_click_auth_enabled) {
    throw new Error("Grammarly One-Click Login is not enabled yet.");
  }
}

export const hashGrammarlyProxyToken = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

export async function createGrammarlyProxyLaunch(userId: string) {
  const origin = grammarlyProxyPublicOrigin();
  if (!origin) throw new Error("Grammarly is not configured on this server yet.");
  await requireToolEnabled();
  const source = await findActiveAccess(userId);
  if (!source) throw new Error("An active Grammarly subscription or grant is required for One-Click Login.");
  const account=await assignedGrammarlyAccount(userId);
  await loadEncryptedSession(account);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000).toISOString();
  const { error } = await (supabaseAdmin as any).from("grammarly_proxy_sessions").insert({
    provider_account_key:account,
    token_hash: hashGrammarlyProxyToken(token),
    user_id: userId,
    source_kind: source.kind,
    source_id: source.id,
    status: "issued",
    expires_at: expiresAt,
  });
  if (error) throw new Error("Could not start Grammarly. Please try again.");
  await (supabaseAdmin as any).from("tool_usage").insert({ tool_slug: TOOL_SLUG, user_id: userId });
  return {
    launchUrl: `${origin}/__trst/enter?ticket=${encodeURIComponent(token)}`,
    proxyPublicOrigin: origin,
    handoffExpiresAt: expiresAt,
  };
}

function parseCookies(request: Request) {
  const out = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return out;
}



async function requireProxySession(request: Request) {
  const token = parseCookies(request).get(GRAMMARLY_PROXY_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = hashGrammarlyProxyToken(token);
  const { data: row } = await (supabaseAdmin as any)
    .from("grammarly_proxy_sessions")
    .select("id, user_id, source_kind, source_id, status, expires_at, provider_account_key")
    .eq("token_hash", hash)
    .eq("status", "active")
    .maybeSingle();
  if (!row || new Date(String(row.expires_at)).getTime() <= Date.now()) return null;
  await requireToolEnabled();
  const account=await assignedGrammarlyAccount(String(row.user_id));
  if(!grammarlyAccountMatches(account,row.provider_account_key))return null;
  await loadEncryptedSession(account);
  const ok = await sourceStillActive(String(row.user_id), { kind: row.source_kind, id: String(row.source_id) });
  if (!ok) {
    await (supabaseAdmin as any).from("grammarly_proxy_sessions").update({ status: "revoked" }).eq("id", row.id);
    return null;
  }
  if(!await oneClickDevices.check(request,"grammarly",String(row.user_id),String(row.id)))return null;
  await (supabaseAdmin as any)
    .from("grammarly_proxy_sessions")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", row.id);
  return row;
}

async function exchangeTicket(request: Request, ticket: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return plain(403, "This Grammarly link is invalid. Launch again from your account.");
  const hash = hashGrammarlyProxyToken(ticket);
  const { data: row } = await (supabaseAdmin as any)
    .from("grammarly_proxy_sessions")
    .select("id,user_id,source_kind,source_id,status,expires_at,provider_account_key")
    .eq("token_hash", hash)
    .maybeSingle();
  if (!row || row.status !== "issued" || new Date(row.expires_at).getTime() <= Date.now()) {
    return plain(403, "This Grammarly link has expired. Launch again from your account.");
  }
  await requireToolEnabled();
  const account=await assignedGrammarlyAccount(String(row.user_id));
  if(!grammarlyAccountMatches(account,row.provider_account_key))return plain(403,"Account changed. Launch Grammarly again from your dashboard.");
  if(!await sourceStillActive(String(row.user_id),{kind:row.source_kind,id:String(row.source_id)}))return plain(403,"Your Grammarly access has expired.");
  await loadEncryptedSession(account);
  if(!await oneClickDevices.check(request,"grammarly",String(row.user_id),String(row.id)))return plain(403,"Device limit reached. Contact Admin.");
  const sessionToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
  const { data:activated,error } = await (supabaseAdmin as any)
    .from("grammarly_proxy_sessions")
    .update({
      token_hash: hashGrammarlyProxyToken(sessionToken),
      status: "active",
      activated_at: new Date().toISOString(),
      expires_at: expiresAt,
    })
    .eq("id", row.id)
    .eq("status", "issued").select("id").maybeSingle();
  if (error||!activated) return plain(503, "Grammarly is temporarily unavailable. Please try again.");
  const h = new Headers({ Location: "/__trst/reset", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  h.append(
    "Set-Cookie",
    `${GRAMMARLY_PROXY_COOKIE}=${sessionToken}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`,
  );
  h.append("Set-Cookie", "csrf-token=trst-proxy; Path=/; Secure; SameSite=Lax");
  return new Response(null, { status: 302, headers: h });
}

// ------------------------------------------------------- document isolation

export async function grammarlyDocumentOwner(documentId:string,account:GrammarlyProviderAccount="account_1"){
 const {data,error}=await (supabaseAdmin as any).from("grammarly_document_owners").select("user_id")
 .eq("provider_account_key",account).eq("document_id",documentId).maybeSingle();
 if(error)throw Error("Could not verify document ownership.");return data?.user_id?String(data.user_id):null;
}
async function ownedDocumentIds(userId:string,account:GrammarlyProviderAccount){
 const {data,error}=await (supabaseAdmin as any).from("grammarly_document_owners").select("document_id").eq("provider_account_key",account).eq("user_id",userId).limit(5000);
 if(error)throw Error("Could not load your Grammarly documents.");
 return new Set<string>((data??[]).map((d:any)=>String(d.document_id)));
}
export async function claimDocument(documentId:string,userId:string,account:GrammarlyProviderAccount){
 const {error}=await (supabaseAdmin as any).from("grammarly_document_owners").upsert({document_id:documentId,user_id:userId,provider_account_key:account},{onConflict:"provider_account_key,document_id",ignoreDuplicates:true});
 if(error||await grammarlyDocumentOwner(documentId,account)!==userId)throw Error("Could not reserve Grammarly document ownership.");
}

/** Document id addressed by a dox API path or an editor page URL. */
export function grammarlyDocumentIdFromPath(host: string, pathname: string) {
  const h = host.toLowerCase();
  if (h === "dox.grammarly.com") {
    const m = pathname.match(/^\/documents\/(\d+)(?:\/|$)/);
    return m ? m[1] : null;
  }
  if (h === "app.grammarly.com") {
    const m = pathname.match(/^\/(?:ddocs|docs)\/(\d+)(?:\/|$)/);
    return m ? m[1] : null;
  }
  return null;
}

const isDocLike = (v: any) =>
  v && typeof v === "object" && !Array.isArray(v) &&
  (typeof v.id === "number" || /^\d+$/.test(String(v.id ?? ""))) &&
  ("user_id" in v || "first_content" in v || "title" in v);

/** Keep only the writer's own documents in any document list payload. */
export function filterGrammarlyDocuments(payload: any, owned: { has(id: string): boolean }, depth = 0): any {
  if (depth > 6 || payload === null || typeof payload !== "object") return payload;
  if (Array.isArray(payload)) {
    return payload
      .filter((d) => !isDocLike(d) || owned.has(String(d.id)))
      .map((d) => filterGrammarlyDocuments(d, owned, depth + 1));
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) out[k] = filterGrammarlyDocuments(v, owned, depth + 1);
  return out;
}

// ---------------------------------------------------------------- helpers

function plain(status: number, message: string) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function json(status: number, payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const DROP_REQUEST_HEADERS = new Set([
  "authorization", "host", "cookie", "origin", "referer", "connection", "content-length", "accept-encoding",
  "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "forwarded",
  "te", "upgrade", "keep-alive", "proxy-authorization", "transfer-encoding",
]);

const DROP_RESPONSE_HEADERS = new Set([
  "set-cookie", "content-length", "content-encoding", "transfer-encoding", "connection",
  "content-security-policy", "content-security-policy-report-only", "strict-transport-security",
  "x-frame-options", "alt-svc", "report-to", "nel", "access-control-allow-origin",
  "access-control-allow-credentials", "access-control-allow-headers", "access-control-allow-methods",
  "access-control-expose-headers", "cross-origin-opener-policy", "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
]);

const STATIC_HOSTS = new Set(["denali-static.grammarly.com", "static-web.grammarly.com", "assets.grammarly.com", "static.institution.grammarly.com"]);
const assetCache = new Map<string, { body: string | ArrayBuffer; type: string; bytes: number }>();
let assetBytes = 0;
function cacheAsset(key: string, body: string | ArrayBuffer, type: string) {
  const bytes = typeof body === "string" ? body.length * 2 : body.byteLength;
  if (bytes > 16 * 1024 * 1024) return;
  assetCache.set(key, { body, type, bytes });
  assetBytes += bytes;
  for (const [k, v] of assetCache) {
    if (assetBytes <= 96 * 1024 * 1024) break;
    assetCache.delete(k);
    assetBytes -= v.bytes;
  }
}

// ----------------------------------------------------------------- handler

export async function handleGrammarlyProxyRequest(request: Request): Promise<Response> {
  return oneClickDevices.wrap(request,"grammarly",()=>handleGrammarlyProxyWithDevices(request));
}

async function handleGrammarlyProxyWithDevices(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const publicOrigin = url.origin;

  if (url.pathname === "/__trst/enter") {
    const ticket = url.searchParams.get("ticket");
    try{return ticket ? await exchangeTicket(request, ticket) : plain(401, "Open Grammarly from your Top Rated SEO Tools account.");}catch{return plain(503,"Grammarly account requires an Admin refresh.");}
  }
  if (url.pathname.startsWith("/__ws/")) {
    return plain(426, "WebSocket upgrade required.");
  }

  let body: ArrayBuffer | undefined;
  if (!["GET", "HEAD"].includes(request.method)) {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_REQUEST_BYTES) return plain(413, "Request too large");
    try {
      body = await request.arrayBuffer();
    } catch {
      return plain(400, "Request body unavailable");
    }
    if (body.byteLength > MAX_REQUEST_BYTES) return plain(413, "Request too large");
  }

  let session: any;
  try {
    session = await requireProxySession(request);
  } catch {
    return plain(503, "Grammarly is temporarily unavailable. Please try again.");
  }
  if (!session) {
    // After sign-out (or expiry) a page navigation returns to the dashboard
    // instead of showing a bare message. API calls keep the 401.
    const wantsPage = request.method === "GET" &&
      ((request.headers.get("sec-fetch-dest") ?? "") === "document" || (request.headers.get("accept") ?? "").includes("text/html"));
    if (wantsPage) return new Response(null, { status: 302, headers: { Location: grammarlyDashboardUrl(publicOrigin), "Cache-Control": "no-store" } });
    return plain(401, "Open Grammarly from your Top Rated SEO Tools account.");
  }
  const writerId = String(session.user_id);
  const account:GrammarlyProviderAccount=session.provider_account_key;
  if(url.pathname==="/__trst/reset")return grammarlyStorageResetPage(writerId,account);
  const formNonce=createHmac("sha256",process.env.SUPABASE_SERVICE_ROLE_KEY || "").update(JSON.stringify(["grammarly-newdoc",session.id,writerId,account])).digest("hex");
  if(!["GET","HEAD"].includes(request.method)&&request.headers.get("origin")!==publicOrigin){
    // Native document creation submits from an iframe and redirects across
    // provider origins. Accept its opaque origin only with this session's CSRF.
    const nativeForm=request.method==="POST" && /^\/newdoc(?:\/|$)/.test(url.pathname) && request.headers.get("content-type")?.includes("application/x-www-form-urlencoded") && new URLSearchParams(new TextDecoder().decode(body)).get("csrfToken")===formNonce;
    if(!nativeForm)return plain(403,"Invalid request origin.");
  }

  const target = upstreamTarget(request.url);
  if (!target) return plain(403, "This Grammarly address is not allowed.");
  const { url: upstreamUrl, host } = target;
  const isDocument =
    request.method === "GET" &&
    ((request.headers.get("sec-fetch-dest") ?? "") === "document" ||
      (request.headers.get("accept") ?? "").includes("text/html"));

  // Sign-out ends only this writer's TopRated Grammarly session. It is never
  // forwarded, so the shared Grammarly login and other writers are untouched.
  if (isGrammarlySignOutPath(upstreamUrl.pathname) && !(host === CODA_HOST || host === "codacontent.io")) {
    try {
      await (supabaseAdmin as any).from("grammarly_proxy_sessions").update({ status: "revoked" }).eq("id", session.id);
    } catch {
      return plain(503, "Could not sign out. Please try again.");
    }
    const h = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    h.append("Set-Cookie", `${GRAMMARLY_PROXY_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    h.append("Set-Cookie", "trst_gr_storage_marker=; Path=/; Secure; SameSite=Lax; Max-Age=0");
    const dashboard = grammarlyDashboardUrl(publicOrigin);
    if (isDocument) {
      h.set("Location", dashboard);
      return new Response(null, { status: 302, headers: h });
    }
    h.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ ok: true, signedOut: true, redirect: dashboard }), { status: 200, headers: h });
  }

  const storageMarker=hashGrammarlyProxyToken(writerId+":"+account).slice(0,24);
  if(isDocument&&parseCookies(request).get("trst_gr_storage_marker")!==storageMarker)return new Response(null,{status:302,headers:{Location:"/__trst/reset","Cache-Control":"no-store"}});

  const coda = (host === CODA_HOST || host === "codacontent.io") ? codaAccess(request.method, upstreamUrl) : null;
  if (coda && (coda.kind === "blocked")) return json(403, { error: "This action is not available in the Grammarly AI editor." });
  if (coda?.id && await grammarlyDocumentOwner(codaOwnerKey(coda.id),account).catch(() => null) !== writerId) return json(404, { error: "Document not found" });
  if (coda) {
    let refs = new Set<string>();
    try {
      const query = Object.fromEntries(upstreamUrl.searchParams);
      refs = codaReferencedDocuments(query);
      if (body && (request.headers.get("content-type") || "").includes("application/json")) codaReferencedDocuments(JSON.parse(new TextDecoder().decode(body)), refs);
    } catch { return json(400, { error: "Invalid document request" }); }
    for (const id of refs) if (await grammarlyDocumentOwner(codaOwnerKey(id),account).catch(() => null) !== writerId) return json(404, { error: "Document not found" });
  }

  if ((!coda && isBlockedGrammarlyRequest(request.method, host, upstreamUrl.pathname)) || (isDocument && host !== "app.grammarly.com" && host !== CODA_HOST)) {
    if (isDocument) {
      return new Response(null, { status: 302, headers: { Location: "/", "Cache-Control": "no-store" } });
    }
    return json(403, { error: "This action is disabled on the shared Grammarly account." });
  }

  // Per-writer documents.
  const docId = grammarlyDocumentIdFromPath(host, upstreamUrl.pathname);
  if (docId) {
    const owner = await grammarlyDocumentOwner(docId,account).catch(() => null);
    if (owner !== writerId) {
      if (isDocument) {
        return new Response(null, { status: 302, headers: { Location: "/", "Cache-Control": "no-store" } });
      }
      return json(404, { error: "Document not found" });
    }
  }

  const cacheable = request.method === "GET" && STATIC_HOSTS.has(host);
  const cacheKey = `${account}|${publicOrigin}|${upstreamUrl.toString()}`;
  if (cacheable) {
    const hit = assetCache.get(cacheKey);
    if (hit) {
      return new Response(hit.body, {
        status: 200,
        headers: { "Content-Type": hit.type, "Cache-Control": "private, max-age=31536000, immutable" },
      });
    }
  }

  let state: GrammarlySessionState;
  let snapshot:string;
  try {
    snapshot=await loadEncryptedSession(account);
    state=JSON.parse(decryptGrammarlySession(snapshot));
  } catch {
    return plain(503, "Grammarly needs to be refreshed by Admin. Please try again later.");
  }

  const headers = new Headers();
  for (const [name, value] of request.headers) {
    const n = name.toLowerCase();
    if (DROP_REQUEST_HEADERS.has(n) || n.startsWith("cf-") || n.startsWith("sec-fetch-") || n.startsWith("x-forwarded")) continue;
    headers.set(name, value);
  }
  headers.set("Accept-Encoding", "identity");
  const cookie = grammarlyCookieHeader(state, host);
  if (cookie) headers.set("Cookie", cookie);
  if (request.headers.has("origin") || !["GET", "HEAD"].includes(request.method)) {
    headers.set("Origin", coda ? `https://${CODA_HOST}` : GRAMMARLY_APP_ORIGIN);
  }
  headers.set("Referer", coda ? `https://${CODA_HOST}${upstreamUrl.pathname}` : `${GRAMMARLY_APP_ORIGIN}/ddocs`);
  const csrf = host.endsWith(".grammarly.com") ? state.cookies.find(c => c.name === (coda ? "csrf_token" : "csrf-token"))?.value : undefined;
  if (csrf && (headers.has("x-csrf-token") || !["GET", "HEAD"].includes(request.method))) {
    headers.set("x-csrf-token", csrf);
  }

  if (coda?.kind === "new" && request.method === "POST") {
    const type = request.headers.get("content-type") || "";
    if (!type.includes("application/x-www-form-urlencoded")) return json(400, { error: "Invalid document creation request" });
    const form = new URLSearchParams(new TextDecoder().decode(body));
    if ([...form.keys()].some(k => k !== "csrfToken")) return json(400, { error: "Invalid document creation request" });
    body = codaFormBody(body, type, csrf);
  }
  const socketParams = coda ? codaSocketParams(upstreamUrl) : null;
  if (socketParams && upstreamUrl.searchParams.has("sid")) {
    const sid = openCodaSid(upstreamUrl.searchParams.get("sid"), writerId+":"+account, socketParams.documentId, process.env.SUPABASE_SERVICE_ROLE_KEY || "");
    if (!sid) return json(404, { error: "Document connection not found" });
    upstreamUrl.searchParams.set("sid", sid);
  }
  if (socketParams && csrf) {
    socketParams.csrfToken = csrf;
    upstreamUrl.searchParams.set("params", Buffer.from(JSON.stringify(socketParams)).toString("base64url"));
  }


  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { method: request.method, headers, body, redirect: "manual" });
  } catch {
    return plain(503, "Grammarly is temporarily unavailable. Please try again.");
  }

  const setCookies = (upstream.headers as any).getSetCookie?.() ?? [];
  if (setCookies.length) {try{await persistRotatedCookies(setCookies,account,snapshot,host);}catch{return plain(503,"Could not refresh Grammarly. Contact Admin.");}}

  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location") ?? "/";
    const absolute = new URL(location, upstreamUrl).toString();
    if (/\/(?:signin|login)(?:[/?#]|$)/i.test(new URL(absolute).pathname)) {
      return plain(503, "Grammarly needs to be refreshed by Admin. Please try again later.");
    }
    if (coda?.kind === "new" && request.method === "POST" && upstream.ok === false && upstream.status >= 300 && upstream.status < 400) {
      const created = new URL(absolute);
      const id = created.hostname === CODA_HOST ? codaDocumentId(created.pathname) : null;
      if (id) await claimDocument(codaOwnerKey(id), writerId,account);
    }
    const mapped = toProxyUrl(absolute, publicOrigin);
    if (!mapped) return plain(403, "This Grammarly link leads outside Grammarly.");
    return new Response(null, { status: upstream.status, headers: { Location: mapped, "Cache-Control": "no-store" } });
  }

  const out = new Headers();
  for (const [name, value] of upstream.headers) {
    if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) out.set(name, value);
  }
  out.set("Referrer-Policy", "no-referrer");
  out.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (coda) {
    // This is Coda's non-secret numeric user marker, not its session cookie.
    // Its startup check compares this marker with the authenticated HTML user.
    const current:GrammarlySessionState = JSON.parse(decryptGrammarlySession(await loadEncryptedSession(account)));
    const flag = current.cookies.find(c => c.name === "auth_flag" && (c.domain.replace(/^\./, "") === CODA_HOST || c.domain.replace(/^\./, "") === "grammarly.com"))?.value;
    if (flag && /^[A-Za-z0-9%:_."-]{1,80}$/.test(flag)) out.append("Set-Cookie", `auth_flag=${flag}; Path=/; Secure; SameSite=Lax`);
  }

  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });

  const type = upstream.headers.get("content-type") ?? "application/octet-stream";
  if (type.includes("text/event-stream")) {
    out.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  const textual = /text\/|javascript|json|xml|svg/i.test(type);
  if (!textual) {
    if (cacheable && upstream.ok) {
      const bytes = await upstream.arrayBuffer();
      cacheAsset(cacheKey, bytes, type);
      out.set("Cache-Control", "private, max-age=31536000, immutable");
      return new Response(bytes, { status: upstream.status, headers: out });
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  const debug = !coda && parseCookies(request).get("trst_debug") === "1";
  let text = rewriteGrammarlyBody(await upstream.text(), publicOrigin, debug);

  if (socketParams && upstream.ok) text = sealCodaHandshake(text, writerId+":"+account, socketParams.documentId, process.env.SUPABASE_SERVICE_ROLE_KEY || "");

  if (type.includes("text/html")) {
    text = text.replace(/<head([^>]*)>/i, (m) => m + grammarlyWriterMarker(writerId,account) + grammarlyBootstrapScript(debug,formNonce));
    out.set("Cache-Control", "no-store");
  }

  if (coda?.kind === "bootstrap" && upstream.ok && type.includes("json")) {
    try { text = JSON.stringify(filterCodaBootstrap(JSON.parse(text), await ownedDocumentIds(writerId,account))); }
    catch { return json(502, { error: "Could not read Grammarly editor settings" }); }
  }

  if (coda?.kind === "list" && upstream.ok && type.includes("json")) {
    try { text = JSON.stringify(filterCodaDocuments(JSON.parse(text), await ownedDocumentIds(writerId,account))); }
    catch { return json(502, { error: "Could not read your Grammarly documents" }); }
  }

  if (host === "dox.grammarly.com" && type.includes("json") && upstream.ok) {
    try {
      const payload = JSON.parse(text);
      // A new document (create / upload / copy) belongs to its creator.
      if (request.method === "POST" && isDocLike(payload)) {
        await claimDocument(String(payload.id), writerId,account);
      }
      if (request.method === "GET" && /^\/documents\/?$/.test(upstreamUrl.pathname)) {
        const owned = await ownedDocumentIds(writerId,account);
        if (upstreamUrl.searchParams.get("onlyCnt") === "true" && payload && typeof payload === "object" && !Array.isArray(payload)) {
          for (const k of Object.keys(payload)) if (typeof payload[k] === "number") payload[k] = owned.size;
          text = JSON.stringify(payload);
        } else {
          text = JSON.stringify(filterGrammarlyDocuments(payload, owned));
        }
      }
    } catch {
      return plain(503,"Could not verify your Grammarly documents. Please try again.");
    }
  }

  if (cacheable && upstream.ok) {
    cacheAsset(cacheKey, text, type);
    out.set("Cache-Control", "private, max-age=31536000, immutable");
  }
  return new Response(text, { status: upstream.status, headers: out });
}

export function grammarlyWriterMarker(writer:string,account:GrammarlyProviderAccount){
 const marker=hashGrammarlyProxyToken(writer+":"+account).slice(0,24);
 return "<script>(()=>{try{const m="+JSON.stringify(marker)+";if(localStorage.getItem('trstGrammarlyAccount')!==m){localStorage.clear();sessionStorage.clear();localStorage.setItem('trstGrammarlyAccount',m)}}catch{}})();</script>";
}
async function authenticatedGrammarlyResponse(snapshot:string){
 const state:GrammarlySessionState=JSON.parse(decryptGrammarlySession(snapshot));
 const response=await fetch("https://auth.grammarly.com/v3/user",{headers:{Cookie:grammarlyCookieHeader(state,"auth.grammarly.com"),Accept:"application/json",Origin:GRAMMARLY_APP_ORIGIN,Referer:GRAMMARLY_APP_ORIGIN+"/", "x-csrf-token":state.cookies.find(c=>c.name==="csrf-token")?.value??"", "User-Agent":"Mozilla/5.0"},redirect:"manual",signal:AbortSignal.timeout(20000)});
 if(!response.ok||!(response.headers.get("content-type")??"").includes("json"))return {ok:false,response};
 const payload=await response.json();
 const ok=!!payload && !!payload.id && payload.id!=="0" && (typeof payload.id==="number"||typeof payload.id==="string") && !payload.anonymous && !payload.isAnonymous && !payload.disabled;
 return {ok,response};
}
export async function verifyGrammarlySession(snapshot:string){return (await authenticatedGrammarlyResponse(snapshot)).ok;}
export async function verifyGrammarlyAccountSession(snapshot:string,account:GrammarlyProviderAccount){
 const {ok,response}=await authenticatedGrammarlyResponse(snapshot);
 if(!ok)return {ok:false,encrypted:snapshot};
 const headers=response.headers as Headers & {getSetCookie?:()=>string[]};
 const cookies=headers.getSetCookie?.()??[];
 const encrypted=await persistRotatedCookies(cookies,account,snapshot);
 return {ok:true,encrypted};
}

export function grammarlyStorageResetPage(writer:string,account:GrammarlyProviderAccount){
 const marker=hashGrammarlyProxyToken(writer+":"+account).slice(0,24);
 const html=`<!doctype html><html><head><meta charset="utf-8"><title>Opening Grammarly</title></head><body><p id="status">Preparing your Grammarly workspace…</p><script>
(async()=>{try{
 const marker=${JSON.stringify(marker)};
 if(localStorage.getItem('trstGrammarlyAccount')!==marker){
  localStorage.clear();sessionStorage.clear();
  if('serviceWorker' in navigator)await Promise.all((await navigator.serviceWorker.getRegistrations()).map(r=>r.unregister()));
  if('caches' in window)await Promise.all((await caches.keys()).map(k=>caches.delete(k)));
  if(indexedDB.databases){for(const db of await indexedDB.databases()){if(!db.name)continue;await new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase(db.name);request.onsuccess=resolve;request.onerror=reject;request.onblocked=()=>{document.getElementById('status').textContent='Close other Grammarly tabs, then reload this page to finish switching accounts.';};});}}
  localStorage.setItem('trstGrammarlyAccount',marker);
 }
 document.cookie='trst_gr_storage_marker='+marker+'; Path=/; Secure; SameSite=Lax';
 location.replace('/');
}catch{document.getElementById('status').textContent='Could not prepare your private workspace. Reload this page to try again.';}})();
</script></body></html>`;
 return new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"}});
}
