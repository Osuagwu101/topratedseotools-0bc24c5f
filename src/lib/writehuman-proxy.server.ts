/* eslint-disable @typescript-eslint/no-explicit-any */
/*
 * WriteHuman one-click proxy (dedicated host, e.g. writehuman.topratedseotools.com).
 * Writers get a 60-second ticket, then only our HttpOnly cookie. The shared
 * WriteHuman login stays in the encrypted vault; every upstream request gets
 * the vault cookies added here, and renewed cookies are saved back.
 */
import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  decryptWriteHumanSession,
  encryptWriteHumanSession,
} from "@/lib/writehuman-session.server";
import {
  WRITEHUMAN_ORIGIN,
  cookieHeaderFromJar,
  isBlockedWriteHumanPath,
  buildPlaceholderSession,
  injectWriteHumanGuard,
  placeholderCookieName,
  isWriteHumanSignInPath,
  jarFromVault,
  mergeSetCookies,
  redactWriteHumanJson,
  rewriteWriteHumanBody,
  shouldRedactJson,
  vaultFromJar,
  writeHumanLoginIsExpiredResponse,
} from "@/lib/writehuman-proxy-core";

export const WRITEHUMAN_PROXY_COOKIE = "trst_wh_proxy";
const TOOL_SLUG = "writehuman";
const HANDOFF_TTL_SECONDS = 60;
const SESSION_HOURS = 12;
const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

export function writeHumanProxyPublicOrigin() {
  const raw = String(process.env.WRITEHUMAN_PROXY_PUBLIC_ORIGIN ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isDedicatedWriteHumanProxyRequest(request: Request) {
  const origin = writeHumanProxyPublicOrigin();
  return !!origin && new URL(request.url).origin === origin;
}

const hash = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const unexpired = (v: string | null | undefined) => !v || new Date(v).getTime() > Date.now();

function plain(status: number, message: string) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function notice(title: string, message: string, status = 503) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#111"><h1 style="font-size:20px">${title}</h1><p style="line-height:1.5">${message}</p></body>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ------------------------------------------------------------------ vault

async function loadVault() {
  const { data, error } = await (supabaseAdmin as any)
    .from("tool_authorized_sessions")
    .select("encrypted_payload,status")
    .eq("tool_slug", TOOL_SLUG)
    .maybeSingle();
  if (error || data?.status !== "stored" || !data.encrypted_payload) {
    throw new Error("WriteHuman login is not saved. Admin must save a session.");
  }
  const snapshot = String(data.encrypted_payload);
  return { snapshot, jar: jarFromVault(decryptWriteHumanSession(snapshot)) };
}

let meCache: { at: number; user: any } | null = null;

/** Who the shared account is, as WriteHuman reports it (used only to build the placeholder login). */
async function sharedAccountUser(jar: { name: string; value: string }[]) {
  if (meCache && Date.now() - meCache.at < 10 * 60_000) return meCache.user;
  try {
    const r = await fetch(`${WRITEHUMAN_ORIGIN}/api/me`, {
      headers: { cookie: cookieHeaderFromJar(jar), accept: "application/json" },
      redirect: "manual", signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const user = (await r.json())?.data?.user ?? null;
    if (user) meCache = { at: Date.now(), user };
    return user;
  } catch {
    return null;
  }
}

let persistChain: Promise<unknown> = Promise.resolve();

/** Saves renewed cookies. Runs one at a time so two requests cannot overwrite each other. */
function persistRenewal(setCookies: string[]) {
  const run = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { snapshot, jar } = await loadVault();
      const merged = mergeSetCookies(jar, setCookies, Date.now(), true);
      if (!merged.changed) return;
      const encrypted = encryptWriteHumanSession(vaultFromJar(merged.jar));
      const now = new Date().toISOString();
      const { data } = await (supabaseAdmin as any)
        .from("tool_authorized_sessions")
        .update({ encrypted_payload: encrypted, updated_at: now, rotated_at: now })
        .eq("tool_slug", TOOL_SLUG)
        .eq("status", "stored")
        .eq("encrypted_payload", snapshot)
        .select("tool_slug")
        .maybeSingle();
      if (data) return;
    }
  };
  persistChain = persistChain.then(run, run).catch((e) => console.error("[writehuman-proxy] could not save renewed login", e));
  return persistChain;
}

// ----------------------------------------------------------------- access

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
    .eq("user_id", userId).eq("tool_slug", TOOL_SLUG).eq("status", "approved")
    .order("created_at", { ascending: false }).limit(20);
  const order = ((orders ?? []) as any[]).find(isActiveOrder);
  if (order) return { kind: "order", id: String(order.id) };
  const { data: grants } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("id, expires_at, status")
    .eq("user_id", userId).eq("tool_slug", TOOL_SLUG).eq("status", "active")
    .order("granted_at", { ascending: false }).limit(20);
  const grant = ((grants ?? []) as any[]).find((g) => unexpired(g.expires_at));
  return grant ? { kind: "grant", id: String(grant.id) } : null;
}

async function sourceStillActive(userId: string, source: Source) {
  if (source.kind === "order") {
    const { data } = await (supabaseAdmin as any)
      .from("tool_orders")
      .select("expires_at, access_type, fulfilment_status, payment_status, status")
      .eq("id", source.id).eq("user_id", userId).maybeSingle();
    return !!(data && isActiveOrder(data));
  }
  const { data } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("expires_at, status")
    .eq("id", source.id).eq("user_id", userId).maybeSingle();
  return !!(data && data.status === "active" && unexpired(data.expires_at));
}

async function requireToolEnabled() {
  const { data } = await (supabaseAdmin as any)
    .from("tool_settings")
    .select("enabled, one_click_auth_enabled")
    .eq("tool_slug", TOOL_SLUG).maybeSingle();
  if (!data || data.enabled === false || !data.one_click_auth_enabled) {
    throw new Error("WriteHuman One-Click Login is not enabled yet.");
  }
}

export async function createWriteHumanProxyLaunch(userId: string) {
  const origin = writeHumanProxyPublicOrigin();
  if (!origin) throw new Error("WriteHuman is not configured on this server yet.");
  await requireToolEnabled();
  const source = await findActiveAccess(userId);
  if (!source) throw new Error("An active WriteHuman subscription or grant is required for One-Click Login.");
  await loadVault();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000).toISOString();
  const { error } = await (supabaseAdmin as any).from("writehuman_proxy_sessions").insert({
    token_hash: hash(token), user_id: userId, source_kind: source.kind, source_id: source.id,
    status: "issued", expires_at: expiresAt,
  });
  if (error) throw new Error("Could not start WriteHuman. Please try again.");
  await (supabaseAdmin as any).from("tool_usage").insert({ tool_slug: TOOL_SLUG, user_id: userId });
  return { launchUrl: `${origin}/__trst/enter?ticket=${encodeURIComponent(token)}`, proxyPublicOrigin: origin, handoffExpiresAt: expiresAt };
}

function cookieValue(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function requireProxySession(request: Request) {
  const token = cookieValue(request, WRITEHUMAN_PROXY_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { data: row } = await (supabaseAdmin as any)
    .from("writehuman_proxy_sessions")
    .select("id, user_id, source_kind, source_id, status, expires_at")
    .eq("token_hash", hash(token)).eq("status", "active").maybeSingle();
  if (!row || new Date(String(row.expires_at)).getTime() <= Date.now()) return null;
  await requireToolEnabled();
  if (!(await sourceStillActive(String(row.user_id), { kind: row.source_kind, id: String(row.source_id) }))) {
    await (supabaseAdmin as any).from("writehuman_proxy_sessions").update({ status: "revoked" }).eq("id", row.id);
    return null;
  }
  return row;
}

async function exchangeTicket(ticket: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return plain(403, "This WriteHuman link is invalid. Launch again from your account.");
  const { data: row } = await (supabaseAdmin as any)
    .from("writehuman_proxy_sessions")
    .select("id,user_id,source_kind,source_id,status,expires_at")
    .eq("token_hash", hash(ticket)).maybeSingle();
  if (!row || row.status !== "issued" || new Date(row.expires_at).getTime() <= Date.now()) {
    return plain(403, "This WriteHuman link has expired. Launch again from your account.");
  }
  await requireToolEnabled();
  if (!(await sourceStillActive(String(row.user_id), { kind: row.source_kind, id: String(row.source_id) }))) {
    return plain(403, "Your WriteHuman access has expired.");
  }
  await loadVault();
  const sessionToken = randomBytes(32).toString("base64url");
  const { data: activated, error } = await (supabaseAdmin as any)
    .from("writehuman_proxy_sessions")
    .update({
      token_hash: hash(sessionToken), status: "active", activated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString(),
    })
    .eq("id", row.id).eq("status", "issued").select("id").maybeSingle();
  if (error || !activated) return plain(503, "WriteHuman is temporarily unavailable. Please try again.");
  const h = new Headers({ Location: "/", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  h.append("Set-Cookie", `${WRITEHUMAN_PROXY_COOKIE}=${sessionToken}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`);
  return new Response(null, { status: 302, headers: h });
}

// ---------------------------------------------------------------- handler

const DROP_REQUEST = new Set([
  "authorization", "host", "cookie", "origin", "referer", "connection", "content-length", "accept-encoding",
  "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "forwarded", "te", "upgrade",
  "keep-alive", "proxy-authorization", "transfer-encoding",
]);
const DROP_RESPONSE = new Set([
  "set-cookie", "content-length", "content-encoding", "transfer-encoding", "connection",
  "content-security-policy", "content-security-policy-report-only", "strict-transport-security",
  "x-frame-options", "alt-svc", "report-to", "nel", "access-control-allow-origin",
  "access-control-allow-credentials", "cross-origin-opener-policy", "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
]);

export async function handleWriteHumanProxyRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const publicOrigin = url.origin;

  if (url.pathname === "/__trst/enter") {
    const ticket = url.searchParams.get("ticket");
    try {
      return ticket ? await exchangeTicket(ticket) : plain(401, "Open WriteHuman from your Top Rated SEO Tools account.");
    } catch {
      return notice("WriteHuman is unavailable", "The WriteHuman connection needs an Admin refresh. Please try again later.");
    }
  }

  let session: any;
  try {
    session = await requireProxySession(request);
  } catch {
    return notice("WriteHuman is unavailable", "The WriteHuman connection needs an Admin refresh. Please try again later.");
  }
  if (!session) return plain(401, "Open WriteHuman from your Top Rated SEO Tools account.");

  if (isBlockedWriteHumanPath(url.pathname)) {
    if (/^\/api\//i.test(url.pathname)) return plain(403, "This WriteHuman feature is not available here.");
    return notice("Not available here", "Account, billing and history pages are managed by Top Rated SEO Tools. Go back and use the humanizer.", 403);
  }

  let body: ArrayBuffer | undefined;
  if (!["GET", "HEAD"].includes(request.method)) {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) return plain(413, "Request too large");
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_REQUEST_BYTES) return plain(413, "Request too large");
  }

  let jar;
  try {
    jar = (await loadVault()).jar;
  } catch {
    return notice("WriteHuman is unavailable", "The WriteHuman connection needs an Admin refresh. Please try again later.");
  }

  const headers = new Headers();
  request.headers.forEach((v, k) => {
    if (!DROP_REQUEST.has(k.toLowerCase())) headers.set(k, v);
  });
  headers.set("cookie", cookieHeaderFromJar(jar));
  if (request.headers.get("origin")) headers.set("origin", WRITEHUMAN_ORIGIN);
  headers.set("referer", `${WRITEHUMAN_ORIGIN}${url.pathname === "/" ? "/" : url.pathname}`);

  let upstream: Response;
  try {
    upstream = await fetch(`${WRITEHUMAN_ORIGIN}${url.pathname}${url.search}`, {
      method: request.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return notice("WriteHuman is unavailable", "Could not reach WriteHuman. Please try again in a moment.");
  }

  const setCookies = typeof (upstream.headers as any).getSetCookie === "function" ? (upstream.headers as any).getSetCookie() as string[] : [];
  if (setCookies.length) void persistRenewal(setCookies);

  if (writeHumanLoginIsExpiredResponse(upstream.status, url.pathname)) {
    console.warn("[writehuman-proxy] saved login rejected by WriteHuman (401)");
  }

  const out = new Headers();
  upstream.headers.forEach((v, k) => {
    if (!DROP_RESPONSE.has(k.toLowerCase())) out.set(k, v);
  });
  out.set("Cache-Control", "no-store");

  if (upstream.status >= 300 && upstream.status < 400) {
    const loc = upstream.headers.get("location");
    if (loc) {
      let target: URL | null = null;
      try { target = new URL(loc, WRITEHUMAN_ORIGIN); } catch { /* ignore */ }
      if (target && /(^|\.)writehuman\.ai$/i.test(target.hostname)) {
        if (isWriteHumanSignInPath(target.pathname) || isBlockedWriteHumanPath(target.pathname)) {
          return notice("WriteHuman login needs a refresh", "The shared WriteHuman login has expired. Please tell Admin to save a fresh session.");
        }
        out.set("location", `${publicOrigin}${target.pathname}${target.search}${target.hash}`);
      }
    }
    return new Response(null, { status: upstream.status, headers: out });
  }

  const type = (upstream.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("json") && shouldRedactJson(url.pathname)) {
    const text = await upstream.text();
    let next = text;
    try { next = JSON.stringify(redactWriteHumanJson(JSON.parse(text))); } catch { /* keep as is */ }
    return new Response(next, { status: upstream.status, headers: out });
  }
  if (/(text\/html|javascript|text\/css|json|xml)/.test(type)) {
    let text = rewriteWriteHumanBody(await upstream.text(), publicOrigin);
    if (type.includes("text/html")) {
      text = injectWriteHumanGuard(text);
      const name = placeholderCookieName(jar);
      if (cookieValue(request, name) === null) {
        const user = await sharedAccountUser(jar);
        if (user) {
          out.append("Set-Cookie", `${name}=${buildPlaceholderSession(user)}; Path=/; Secure; SameSite=Lax; Max-Age=86400`);
        }
      }
    }
    return new Response(text, { status: upstream.status, headers: out });
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: out });
}
