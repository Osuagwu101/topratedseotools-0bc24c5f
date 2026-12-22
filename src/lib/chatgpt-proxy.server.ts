import { assertChatGptPilotAccess, assertChatGptPilotConfiguration, chatGptPilotEnabled, fetchChatGptPilot } from "./chatgpt-pilot-transport.server";
import { isChatGptWorkModeRequest, routeToRegularChatGpt } from "./chatgpt-work-mode";
import { readChatGptWorkModeEnabled } from "./chatgpt-work-mode.server";
import { fetchWithNetworkRetry, networkErrorCode } from "./chatgpt-upstream-retry";
import {
  CHATGPT_PROTOCOL_HEADERS, ChatGptPrivacyPayloadError, chatGptPrivacyCsp,
  chatGptStrictBrowserPrivacy, isChatGptTelemetryPath,
  sanitizeChatGptQuery, sanitizeChatGptRequestBody,
} from "./chatgpt-privacy-policy";
import { relayChatGptContent, rewriteChatGptContentLinks } from "./chatgpt-content-relay.server";
import {
  CHATGPT_ACCESS_NOTICE_HEADER,
  chatGptAccessMessage,
  chatGptAccessNoticeHtml,
  chatGptReferenceForDiagnostic,
  isChatGptSignInPath,
  type ChatGptAccessReference,
} from "./chatgpt-access-notice";
import { applyProjectAccess, buildProjectAccess, createdProjectId, isProjectId, NO_PROJECT_ACCESS, projectOfConversationListPath, touchesHiddenProject, type ProjectAccess } from "./chatgpt-project-access";
import {attachmentStorageEnabled,attachmentRows,restoreAttachments,scheduleAttachmentCapture,registerWriterFile,ownsWriterFile,claimOwnedGeneratedFile} from './chatgpt-attachments.server';
import {durableHistoryEnabled,threadForAlias,historyLink,captureConversation,captureHistoryStream,savedHistoryItems,historyResume,finishHistoryResume,claimHistoryResume} from './chatgpt-history.server';
import {historyPage,historyRoute,historyBootstrap} from './chatgpt-history-ui.server';
import {applyChatGptBootstrapPolicy,applyChatGptWriterModelPolicy,clampChatGptRequestEffort,downgradeRetiredChatGptRequestModel,requestUsesDisabledChatGptModel} from "./chatgpt-model-policy";
import {continuationBody,HistoryContextError,mergeHistoryPage} from './chatgpt-history-model';
import {imagePointerFileId,providerDownloadFileId} from './chatgpt-attachment-model';
import {attachmentFileIds,createdUploadFileId} from './chatgpt-file-reference-model';
import {chatGptAccountAuthorization,chatGptAccountSession,ChatGptLoginExpiredError} from "./chatgpt-account-auth.server";
import {chatGptAccountMatches,isChatGptProviderAccount,type ChatGptProviderAccount} from "./chatgpt-account-policy";
/*
 * Phase 3 — ChatGPT server-side one-click proxy for authorised internal writers.
 *
 * Trust boundaries:
 * - customer/writer entitlement is re-checked server-side;
 * - the Phase 2 ChatGPT session is decrypted only on the server;
 * - upstream ChatGPT cookies are never returned to the writer;
 * - this is a fixed-host proxy for chatgpt.com, never an open proxy;
 * - browser-storage state remains in the vault and is not exposed client-side.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  buildOwnedConversationPage,
  conversationIdFromApiPath,
  conversationIdFromBody,
  conversationIdFromDocumentPath,
  deepFilterConversations,
  filterServerRenderedHistory,
  hiddenAccountSurface,
  isBlockedConversationMutation,
  isConversationListPath,
  ownedConversationIds,
  ownerOfConversation,
  teeConversationOwnership,
  projectGrants,
  projectConversationIds,
  projectOfConversation,
  rememberProjectConversations,
  rememberCreatedProject,
} from "@/lib/chatgpt-isolation.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  decryptChatGptSession,
  encryptChatGptSession,
  normaliseChatGptSession,
  type ChatGptSessionState,
} from "@/lib/chatgpt-session.server";
import {
  assertChatGptLaunchRateLimit,
  ensureChatGptUserControls,
  isBlockedChatGptApiRequest,
  isBlockedChatGptDocumentPath,
  isChatGptDocumentRequest,
  isValidChatGptDeviceFingerprint,
  registerOrTouchChatGptDevice,
  CHATGPT_APP_DEVICE_COOKIE,
  CHATGPT_DEVICE_COOKIE,
} from "@/lib/chatgpt-controls.server";

export const CHATGPT_PROXY_BASE = "/api/chatgpt-proxy";
export const CHATGPT_LANDING_PATH = "/";
export const CHATGPT_UPSTREAM_ORIGIN = "https://chatgpt.com";
export const CHATGPT_PROXY_COOKIE = "trst_cg_proxy";
const CHATGPT_STORAGE_RESET_COOKIE = "trst_cg_storage_reset";
export const CHATGPT_HANDOFF_TTL_SECONDS = 60;
const MAX_REQUEST_BYTES = 50 * 1024 * 1024;

// Only immutable asset bytes are cached. Writer/account authorization is always fresh.
const CHATGPT_ASSET_CACHE_MAX_BYTES = 96 * 1024 * 1024;
type CachedAsset = { body: string | ArrayBuffer; contentType: string; bytes: number };
const assetCache = new Map<string, CachedAsset>();
let assetCacheBytes = 0;

export function isImmutableChatGPTAssetPath(targetOrigin: string, pathname: string) {
  return targetOrigin === CHATGPT_UPSTREAM_ORIGIN && pathname.startsWith("/cdn/assets/");
}

function getCachedAsset(key: string) {
  const hit = assetCache.get(key);
  if (hit) {
    assetCache.delete(key);
    assetCache.set(key, hit); // LRU refresh
  }
  return hit;
}

function putCachedAsset(key: string, asset: CachedAsset) {
  if (asset.bytes > 16 * 1024 * 1024) return;
  const old = assetCache.get(key);
  if (old) {
    assetCacheBytes -= old.bytes;
    assetCache.delete(key);
  }
  assetCache.set(key, asset);
  assetCacheBytes += asset.bytes;
  for (const [k, v] of assetCache) {
    if (assetCacheBytes <= CHATGPT_ASSET_CACHE_MAX_BYTES) break;
    assetCache.delete(k);
    assetCacheBytes -= v.bytes;
  }
}

export function chatgptProxyPublicOrigin() {
  const raw = String(process.env.CHATGPT_PROXY_PUBLIC_ORIGIN ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isDedicatedChatGPTProxyRequest(request: Request) {
  const publicOrigin = chatgptProxyPublicOrigin();
  return !!publicOrigin && new URL(request.url).origin === publicOrigin;
}

function proxyBaseForRequest(request: Request) {
  return isDedicatedChatGPTProxyRequest(request) ? "" : CHATGPT_PROXY_BASE;
}

function proxyCookiePathForRequest(request: Request) {
  return isDedicatedChatGPTProxyRequest(request) ? "/" : CHATGPT_PROXY_BASE;
}

export function chatgptAllowedAssetHosts() {
  const configured = String(process.env.CHATGPT_ASSET_HOSTS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(["cdn.oaistatic.com", "persistent.oaistatic.com", ...configured])).filter(
    (host) =>
      (host.endsWith(".chatgpt.com") && host !== "chatgpt.com") ||
      host === "oaistatic.com" ||
      host.endsWith(".oaistatic.com"),
  );
}

type AccessSource = {
  kind: "order" | "grant";
  id: string;
};

export function isUnexpiredChatGPTAccess(
  value: string | null | undefined,
  nowMs = Date.now(),
) {
  return !value || new Date(value).getTime() > nowMs;
}

export function isActiveChatGPTOrder(
  order: {
    expires_at?: string | null;
    access_type?: string | null;
    fulfilment_status?: string | null;
    payment_status?: string | null;
    status?: string | null;
  },
  nowMs = Date.now(),
) {
  return (
    order.status === "approved" &&
    String(order.payment_status ?? "") === "successful" &&
    isUnexpiredChatGPTAccess(order.expires_at, nowMs) &&
    (String(order.access_type ?? "shared") !== "private" ||
      String(order.fulfilment_status ?? "") === "active")
  );
}

export function isActiveChatGPTGrant(
  grant: { expires_at?: string | null; status?: string | null },
  nowMs = Date.now(),
) {
  return (
    grant.status === "active" &&
    isUnexpiredChatGPTAccess(grant.expires_at, nowMs)
  );
}

export function hashChatGPTProxyToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function chatgptProxySessionHours() {
  const raw = Number(process.env.CHATGPT_PROXY_SESSION_HOURS ?? 12);
  if (!Number.isFinite(raw)) return 12;
  return Math.max(1, Math.min(24, Math.round(raw)));
}

function cookieMatchesChatGPTTarget(
  cookie: ChatGptSessionState["cookies"][number],
  target: URL,
) {
  const host = target.hostname.toLowerCase();
  const domain = cookie.domain.toLowerCase().replace(/^\./, "");
  const domainMatches =
    host === domain ||
    (cookie.domain.startsWith(".") && host.endsWith(`.${domain}`));
  if (!domainMatches) return false;

  const cookiePath = cookie.path || "/";
  const targetPath = target.pathname || "/";
  if (
    targetPath !== cookiePath &&
    !targetPath.startsWith(cookiePath.endsWith("/") ? cookiePath : cookiePath + "/")
  ) {
    return false;
  }

  if (
    typeof cookie.expires === "number" &&
    Number.isFinite(cookie.expires) &&
    cookie.expires > 0 &&
    cookie.expires * 1000 <= Date.now()
  ) {
    return false;
  }
  return true;
}

export function buildChatGPTCookieHeader(
  plaintext: string,
  targetUrl = CHATGPT_UPSTREAM_ORIGIN + "/",
  requireSession = true,
) {
  const parsed = JSON.parse(
    normaliseChatGptSession(plaintext),
  ) as ChatGptSessionState;
  const target = new URL(targetUrl);

  const cookies = parsed.cookies.filter((cookie) =>
    cookieMatchesChatGPTTarget(cookie, target),
  );

  if (requireSession && cookies.length === 0) {
    throw new Error("The stored ChatGPT session has no reusable first-party cookie for this target.");
  }

  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

async function requireToolEnabled() {
  const { data, error } = await (supabaseAdmin as any)
    .from("tool_settings")
    .select("enabled, one_click_auth_enabled")
    .eq("tool_slug", "chatgpt")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.enabled === false || !data?.one_click_auth_enabled) {
    throw new Error("ChatGPT One-Click Login is not enabled.");
  }
}

async function findActiveAccess(userId: string): Promise<AccessSource | null> {
  const { data: orders, error: orderError } = await (supabaseAdmin as any)
    .from("tool_orders")
    .select("id, expires_at, access_type, fulfilment_status, payment_status, status")
    .eq("user_id", userId)
    .eq("tool_slug", "chatgpt")
    .eq("status", "approved")
    .order("created_at", { ascending: false })
    .limit(20);
  if (orderError) throw new Error(orderError.message);

  const activeOrder = ((orders ?? []) as any[]).find((order) =>
    isActiveChatGPTOrder(order),
  );
  if (activeOrder) return { kind: "order", id: String(activeOrder.id) };

  const { data: grants, error: grantError } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("id, expires_at, status")
    .eq("user_id", userId)
    .eq("tool_slug", "chatgpt")
    .eq("status", "active")
    .order("granted_at", { ascending: false })
    .limit(20);
  if (grantError) throw new Error(grantError.message);

  const activeGrant = ((grants ?? []) as any[]).find((grant) =>
    isActiveChatGPTGrant(grant),
  );
  return activeGrant ? { kind: "grant", id: String(activeGrant.id) } : null;
}

async function sourceStillActive(
  userId: string,
  source: AccessSource,
): Promise<boolean> {
  if (source.kind === "order") {
    const { data } = await (supabaseAdmin as any)
      .from("tool_orders")
      .select("expires_at, access_type, fulfilment_status, payment_status, status")
      .eq("id", source.id)
      .eq("user_id", userId)
      .eq("tool_slug", "chatgpt")
      .maybeSingle();
    return !!(data && isActiveChatGPTOrder(data));
  }

  const { data } = await (supabaseAdmin as any)
    .from("tool_access_grants")
    .select("expires_at, status")
    .eq("id", source.id)
    .eq("user_id", userId)
    .eq("tool_slug", "chatgpt")
    .maybeSingle();
  return !!(data && isActiveChatGPTGrant(data));
}

export async function loadEncryptedChatGPTSession(account:ChatGptProviderAccount="account_1") {
  if(!isChatGptProviderAccount(account))throw Error("Invalid ChatGPT account.");
  const {data,error}=await (supabaseAdmin as any).from("chatgpt_provider_accounts")
    .select("encrypted_payload,status,verified_at").eq("account_key",account).maybeSingle();
  if(error||data?.status!=="stored"||!data.encrypted_payload||(account!=="account_1"&&!data.verified_at))throw Error("Your assigned ChatGPT account needs an Admin refresh.");
  return String(data.encrypted_payload);
}

export function extractChatGPTCookieRotations(
  setCookies: string[],
  allowedNames: Iterable<string>,
) {
  const allowed = new Set(allowedNames);
  const updates: Record<string, string> = {};
  for (const raw of setCookies) {
    const first = raw.split(";", 1)[0] ?? "";
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1);
    if (allowed.has(name) && value !== "") updates[name] = value;
  }
  return updates;
}

export function applyChatGPTCookieRotations(
  plaintext: string,
  setCookies: string[],
) {
  const current = JSON.parse(
    normaliseChatGptSession(plaintext),
  ) as ChatGptSessionState;
  const updates = extractChatGPTCookieRotations(
    setCookies,
    current.cookies.map((cookie) => cookie.name),
  );
  let changed = false;

  for (const cookie of current.cookies) {
    const nextValue = updates[cookie.name];
    if (nextValue && nextValue !== cookie.value) {
      cookie.value = nextValue;
      changed = true;
    }
  }

  return {
    changed,
    plaintext: normaliseChatGptSession(JSON.stringify(current)),
  };
}

export async function persistRotatedChatGPTCookies(upstream: Response, account:ChatGptProviderAccount, encrypted:string) {
  const headers = upstream.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : (() => {
          const raw = headers.get("set-cookie");
          return raw ? [raw] : [];
        })();
  if (!setCookies.length) return;

  const currentPlaintext = decryptChatGptSession(encrypted);
  const rotated = applyChatGPTCookieRotations(currentPlaintext, setCookies);
  if (!rotated.changed) return;

  const nowIso = new Date().toISOString();
  const nextEncrypted = encryptChatGptSession(rotated.plaintext);

  const { error } = await (supabaseAdmin as any)
    .from(account==="account_1"?"tool_authorized_sessions":"chatgpt_provider_accounts")
    .update({
      encrypted_payload: nextEncrypted,
      rotated_at: nowIso,
      updated_at: nowIso,
    })
    .eq(account==="account_1"?"tool_slug":"account_key",account==="account_1"?"chatgpt":account)
    .eq("status", "stored").eq("encrypted_payload",encrypted);
  if (error) throw new Error(error.message);
}

function classifyChatGPT403(upstream: Response): ChatGPTProxyDiagnosticCode {
  const mitigated = String(upstream.headers.get("cf-mitigated") ?? "").toLowerCase();
  if (mitigated === "challenge") return "upstream_403_edge_challenge";
  return "upstream_403";
}

type ChatGPTProxyDiagnosticCode =
  | "session_decrypt_failed"
  | "session_cookie_missing"
  | "upstream_network_error"
  | "upstream_401"
  | "upstream_403"
  | "upstream_403_edge_challenge"
  | "upstream_external_redirect"
  | "upstream_redirect"
  | "upstream_ok";

const okDiagnosticAt = new Map<string, number>();
function shouldRecordOkDiagnostic(sessionId: string) {
  const last = okDiagnosticAt.get(sessionId) ?? 0;
  if (Date.now() - last < 60_000) return false;
  if (okDiagnosticAt.size > 5000) okDiagnosticAt.clear();
  okDiagnosticAt.set(sessionId, Date.now());
  return true;
}

async function recordChatGPTProxyDiagnostic(
  proxySessionId: string,
  code: ChatGPTProxyDiagnosticCode,
  upstreamStatus: number | null = null,
) {
  try {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({
        last_error_code: code === "upstream_ok" ? null : code,
        last_upstream_status: upstreamStatus,
        diagnostic_updated_at: new Date().toISOString(),
      })
      .eq("id", proxySessionId);
  } catch {
    // Diagnostics are non-fatal and must never interrupt writer access.
  }
}

export async function createChatGPTProxyLaunch(
  userId: string,
  appDeviceFingerprint?: string | null,
  diagnosticSessionId?: string,
) {
  await requireToolEnabled();
  const diagnostic = diagnosticSessionId
    ? await (await import("./customer-diagnostics.server")).diagnosticForProxy(diagnosticSessionId, userId)
    : null;

  const controls = await ensureChatGptUserControls(userId);
  if (controls.status !== "active") {
    throw new Error("Your ChatGPT access is suspended. Please contact Admin.");
  }
  await assertChatGptLaunchRateLimit(userId);

  const source = await findActiveAccess(userId);
  if (!source) {
    throw new Error(
      "An active ChatGPT subscription or grant is required for One-Click Login.",
    );
  }

  // Fail before issuing a ticket if Admin has not stored a usable session.
  if(!isChatGptProviderAccount(controls.provider_account_key))throw Error("Invalid ChatGPT account assignment.");
  assertChatGptPilotAccess(userId, controls.provider_account_key);
  if (!chatGptPilotEnabled()) await loadEncryptedChatGPTSession(controls.provider_account_key);

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() + CHATGPT_HANDOFF_TTL_SECONDS * 1000,
  ).toISOString();

  const { error } = await (supabaseAdmin as any)
    .from("chatgpt_proxy_sessions")
    .insert({
      diagnostic_session_id: diagnostic?.id ?? null,
      provider_account_key: controls.provider_account_key,
      token_hash: hashChatGPTProxyToken(token),
      user_id: userId,
      source_kind: source.kind,
      source_id: source.id,
      status: "issued",
      device_fingerprint: isValidChatGptDeviceFingerprint(appDeviceFingerprint)
        ? appDeviceFingerprint
        : null,
      expires_at: expiresAt,
    });
  if (error) throw new Error("Could not start ChatGPT. Please try again.");

  if (!diagnostic) await (supabaseAdmin as any)
    .from("tool_usage")
    .insert({ tool_slug: "chatgpt", user_id: userId });

  const publicOrigin = chatgptProxyPublicOrigin();
  return {
    launchUrl: publicOrigin
      ? `${publicOrigin}/__trst/enter?ticket=${encodeURIComponent(token)}`
      : `${CHATGPT_PROXY_BASE}?ticket=${encodeURIComponent(token)}`,
    proxyPublicOrigin: publicOrigin,
    handoffExpiresAt: expiresAt,
  };
}

const DIAGNOSTIC_NOTICE = '<div role="status" style="position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:12px 16px;border:1px solid #d97706;border-radius:8px;background:#fef3c7;color:#451a03;font:14px system-ui;max-width:90vw">Admin diagnostic · View only · Close this tab, then use Return to Admin on the customer dashboard.</div>';
async function diagnosticHtmlResponse(response: Response, diagnostic: boolean) {
  if (!diagnostic || !response.headers.get("content-type")?.includes("text/html")) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const html = await response.text();
  return new Response(html.replace(/<\/body>/i, DIAGNOSTIC_NOTICE + "</body>"), { status: response.status, headers });
}

function parseCookieHeader(request: Request) {
  const out = new Map<string, string>();
  const raw = request.headers.get("cookie") ?? "";
  for (const chunk of raw.split(";")) {
    const idx = chunk.indexOf("=");
    if (idx <= 0) continue;
    const key = chunk.slice(0, idx).trim();
    const value = chunk.slice(idx + 1).trim();
    if (key) out.set(key, value);
  }
  return out;
}

export function readChatGptAppDeviceFingerprint(request: Request) {
  const value = parseCookieHeader(request).get(CHATGPT_APP_DEVICE_COOKIE);
  return isValidChatGptDeviceFingerprint(value) ? String(value) : null;
}

function appDeviceCookie(fingerprint: string) {
  return [
    `${CHATGPT_APP_DEVICE_COOKIE}=${fingerprint}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Expires=${new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString()}`,
  ].join("; ");
}

export function ensureChatGptAppDeviceResponse(request: Request) {
  const existing = readChatGptAppDeviceFingerprint(request);
  const fingerprint = existing ?? randomBytes(16).toString("hex");
  const headers = standardHeaders();
  if (!existing) headers.append("Set-Cookie", appDeviceCookie(fingerprint));
  return new Response(null, { status: 204, headers });
}

function proxyCookie(token: string, expiresAt: string, cookiePath: string) {
  return [
    `${CHATGPT_PROXY_COOKIE}=${token}`,
    `Path=${cookiePath}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Expires=${new Date(expiresAt).toUTCString()}`,
  ].join("; ");
}

function deviceCookie(fingerprint: string, cookiePath: string) {
  return [
    `${CHATGPT_DEVICE_COOKIE}=${fingerprint}`,
    `Path=${cookiePath}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Expires=${new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString()}`,
  ].join("; ");
}

async function exchangeLaunchTicket(request: Request, ticket: string) {
  const nowIso = new Date().toISOString();
  const { data: row } = await (supabaseAdmin as any)
    .from("chatgpt_proxy_sessions")
    .select("id, user_id, source_kind, source_id, expires_at, status, device_fingerprint, provider_account_key, diagnostic_session_id")
    .eq("token_hash", hashChatGPTProxyToken(ticket))
    .eq("status", "issued")
    .gt("expires_at", nowIso)
    .maybeSingle();

  if (!row) return forbidden("This ChatGPT launch link is no longer valid.");

  await requireToolEnabled();
  const userId = String(row.user_id);
  const assignment = await ensureChatGptUserControls(userId);
  if(!chatGptAccountMatches(assignment.provider_account_key,row.provider_account_key))return forbidden("ChatGPT account changed. Launch again from your dashboard.");
  const stillActive = await sourceStillActive(userId, {
    kind: row.source_kind as "order" | "grant",
    id: String(row.source_id),
  });
  if (!stillActive) {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "revoked" })
      .eq("id", row.id);
    return forbidden("Your ChatGPT access is no longer active.");
  }

  let diagnostic = null;
  if (row.diagnostic_session_id) {
    try { diagnostic = await (await import("./customer-diagnostics.server")).diagnosticForProxy(row.diagnostic_session_id, userId); }
    catch { return forbidden("Diagnostic session ended. Return to Admin."); }
    if (assignment.status !== "active") return forbidden("Customer ChatGPT access is suspended.");
  }
  const cookieDevice = parseCookieHeader(request).get(CHATGPT_DEVICE_COOKIE);
  const deviceFingerprint = isValidChatGptDeviceFingerprint(row.device_fingerprint)
    ? String(row.device_fingerprint)
    : isValidChatGptDeviceFingerprint(cookieDevice)
      ? String(cookieDevice)
      : randomBytes(16).toString("hex");

  try {
    if (!diagnostic) {
    const deviceGate = await registerOrTouchChatGptDevice(
      userId,
      deviceFingerprint,
      "Device",
    );
    if (!deviceGate.ok) {
      return forbidden(
        "Your ChatGPT access is suspended because the device limit was exceeded. Please contact Admin.",
      );
    }
    }
  } catch {
    return unavailable(request);
  }

  try {
    assertChatGptPilotAccess(String(row.user_id), row.provider_account_key);
    if (!chatGptPilotEnabled()) await loadEncryptedChatGPTSession(row.provider_account_key);
  } catch {
    return unavailable(request, "GPT-01");
  }

  const sessionToken = randomBytes(32).toString("base64url");
  const sessionExpiresAt = new Date(
    Math.min(Date.now() + chatgptProxySessionHours() * 60 * 60 * 1000, diagnostic ? Date.parse(diagnostic.expires_at) : Infinity),
  ).toISOString();

  const { data: activated, error } = await (supabaseAdmin as any)
    .from("chatgpt_proxy_sessions")
    .update({
      token_hash: hashChatGPTProxyToken(sessionToken),
      status: "active",
      activated_at: nowIso,
      last_seen_at: nowIso,
      expires_at: sessionExpiresAt,
      device_fingerprint: deviceFingerprint,
    })
    .eq("id", row.id)
    .eq("status", "issued")
    .select("id")
    .maybeSingle();
  if (error || !activated) {
    return forbidden("This ChatGPT launch link was already used.");
  }

  const proxyBase = proxyBaseForRequest(request);
  const cookiePath = proxyCookiePathForRequest(request);
  const target = new URL(
    `${proxyBase}${CHATGPT_LANDING_PATH}`,
    request.url,
  );
  const headers = standardHeaders();
  headers.set("Location", target.toString());
  headers.append(
    "Set-Cookie",
    proxyCookie(sessionToken, sessionExpiresAt, cookiePath),
  );
  headers.append("Set-Cookie", deviceCookie(deviceFingerprint, cookiePath));
  headers.append("Set-Cookie", CHATGPT_STORAGE_RESET_COOKIE + "=1; Path=" + cookiePath + "; Max-Age=300; HttpOnly; Secure; SameSite=Lax");
  return new Response(null, { status: 302, headers });
}

export async function requireProxySession(request: Request) {
  const cookies = parseCookieHeader(request);
  const token = cookies.get(CHATGPT_PROXY_COOKIE);
  const deviceFingerprint = cookies.get(CHATGPT_DEVICE_COOKIE);
  if (!token || !isValidChatGptDeviceFingerprint(deviceFingerprint)) return null;

  const nowIso = new Date().toISOString();
  const { data: row } = await (supabaseAdmin as any)
    .from("chatgpt_proxy_sessions")
    .select("id, user_id, source_kind, source_id, expires_at, status, device_fingerprint, provider_account_key, diagnostic_session_id")
    .eq("token_hash", hashChatGPTProxyToken(token))
    .eq("status", "active")
    .maybeSingle();

  if (!row || row.device_fingerprint !== deviceFingerprint) return null;
  assertChatGptPilotAccess(String(row.user_id), row.provider_account_key);
  if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "expired" })
      .eq("id", row.id);
    return null;
  }

  await requireToolEnabled();

  const controls = await ensureChatGptUserControls(String(row.user_id));
  if (controls.status !== "active" || !chatGptAccountMatches(controls.provider_account_key,row.provider_account_key)) {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "revoked" })
      .eq("id", row.id);
    return null;
  }

  if (row.diagnostic_session_id) {
    try { await (await import("./customer-diagnostics.server")).diagnosticForProxy(row.diagnostic_session_id, String(row.user_id)); }
    catch { return null; }
  } else {
  const { data: registeredDevice } = await (supabaseAdmin as any)
    .from("chatgpt_devices")
    .select("id")
    .eq("user_id", row.user_id)
    .eq("device_fingerprint", deviceFingerprint)
    .maybeSingle();
  if (!registeredDevice?.id) {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "revoked" })
      .eq("id", row.id);
    return null;
  }

  }

  const stillActive = await sourceStillActive(String(row.user_id), {
    kind: row.source_kind as "order" | "grant",
    id: String(row.source_id),
  });
  if (!stillActive) {
    await (supabaseAdmin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "revoked" })
      .eq("id", row.id);
    return null;
  }

  if (!row.diagnostic_session_id) await (supabaseAdmin as any)
    .from("chatgpt_devices")
    .update({ last_seen_at: nowIso })
    .eq("user_id", row.user_id)
    .eq("device_fingerprint", deviceFingerprint);

  await (supabaseAdmin as any)
    .from("chatgpt_proxy_sessions")
    .update({ last_seen_at: nowIso })
    .eq("id", row.id);

  return row;
}

// ChatGPT's client picks its API base from the hostname: "/backend-api" on
// chatgpt.com, otherwise "/__codex-api" (and "/__codex-anon-api" for logged-out
// calls). Those prefixes only exist on chatgpt.com as SPA fallbacks (HTML 200 /
// plain 400), so on our proxy host map them back to the real API paths.
export function mapChatGPTClientApiPath(path: string) {
  const m = path.match(/^\/(__codex-api|__codex-anon-api)(?=\/|$)(.*)$/);
  if (!m) return path;
  return (m[1] === "__codex-api" ? "/backend-api" : "/backend-anon") + (m[2] || "");
}

export function rewriteChatGPTBody(
  text: string,
  contentType: string,
  proxyBase = CHATGPT_PROXY_BASE,
  publicOrigin = "",
) {
  // Absolute upstream URLs must stay absolute: ChatGPT's client calls
  // `new URL("https://chatgpt.com/...")` without a base, so rewriting the
  // origin to "" (dedicated host) or a bare path throws "Invalid URL" and
  // the app never hydrates. Pass the proxy's public origin to keep them valid.
  const absoluteBase = `${publicOrigin}${proxyBase}`;
  const escapedProxy = absoluteBase.replaceAll("/", "\\/");
  let out = text
    .replaceAll(CHATGPT_UPSTREAM_ORIGIN, absoluteBase)
    .replaceAll("https:\\/\\/chatgpt.com", escapedProxy);

  for (const host of chatgptAllowedAssetHosts()) {
    const routed = `${absoluteBase}/__host/${host}`;
    out = out
      .replaceAll(`https://${host}`, routed)
      .replaceAll(
        `https:\\/\\/${host}`,
        routed.replaceAll("/", "\\/"),
      );
  }

  if (contentType.includes("text/html")) {
    out = out
      .replace(
        /(<(?:script|img|link|a|form|source|video|audio)[^>]+(?:src|href|action|poster)=["'])\/(?!\/)/gi,
        `$1${proxyBase}/`,
      )
      .replace(
        /<head([^>]*)>/i,
        `<head$1><base href="${proxyBase}/"><script src="/api/chatgpt-proxy-bootstrap"></script>`,
      );
  }

  if (contentType.includes("text/css")) {
    out = out.replace(
      /url\((['"]?)\/(?!\/)/g,
      `url($1${proxyBase}/`,
    );
  }

  return out;
}

export function buildChatGPTUpstreamUrl(
  requestUrl: string,
  targetPath: string,
  targetOrigin = CHATGPT_UPSTREAM_ORIGIN,
) {
  const incoming = new URL(requestUrl);
  const target = new URL(targetOrigin);
  target.pathname = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
  target.search = incoming.search;
  return sanitizeChatGptQuery(target);
}

export function rewriteChatGPTLocation(
  location: string,
  baseOrigin = CHATGPT_UPSTREAM_ORIGIN,
  proxyBase = CHATGPT_PROXY_BASE,
) {
  const absolute = new URL(location, baseOrigin);
  if (absolute.origin === CHATGPT_UPSTREAM_ORIGIN) {
    return `${proxyBase}${absolute.pathname}${absolute.search}${absolute.hash}`;
  }
  if (
    absolute.protocol === "https:" &&
    chatgptAllowedAssetHosts().includes(absolute.hostname)
  ) {
    return `${proxyBase}/__host/${absolute.hostname}${absolute.pathname}${absolute.search}${absolute.hash}`;
  }
  return null;
}

// ChatGPT's web app authenticates every /backend-api call with
// `Authorization: Bearer <accessToken>` (obtained from /api/auth/session) and
// attaches device, client-version and sentinel headers. The session cookie
// alone is rejected with 401, so these must pass through to chatgpt.com.
export function isForwardedChatGPTClientHeader(name: string) {
  return CHATGPT_PROTOCOL_HEADERS.has(name.toLowerCase());
}

/**
 * Legacy identity helper retained for compatibility with existing imports.
 * upstreamHeaders deliberately does not call it: writer device metadata is omitted,
 * and no replacement browser or device identity is added by this helper.
 */
export function applyFixedChatGptIdentity(
  h: Headers,
  cookieHeader: string,
  targetOrigin: string,
  env: Record<string, string | undefined> = process.env,
) {
  if (env.CHATGPT_FIXED_IDENTITY !== "1") return;
  h.set(
    "User-Agent",
    env.CHATGPT_FIXED_UA ||
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  );
  h.set(
    "sec-ch-ua",
    env.CHATGPT_FIXED_CH_UA ||
      '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
  );
  h.set("sec-ch-ua-mobile", "?0");
  h.set("sec-ch-ua-platform", env.CHATGPT_FIXED_CH_PLATFORM || '"Windows"');
  if (targetOrigin !== CHATGPT_UPSTREAM_ORIGIN) return;
  const did = /(?:^|;\s*)oai-did=([^;]+)/.exec(cookieHeader)?.[1];
  for (const [name] of [...h]) if (name.toLowerCase() === "oai-device-id") h.delete(name);
  if (did) h.set("oai-device-id", decodeURIComponent(did));
}

export function upstreamHeaders(
  request: Request,
  cookieHeader: string,
  targetOrigin = CHATGPT_UPSTREAM_ORIGIN,
  includeMasterCookie = true,
  proxyBase = CHATGPT_PROXY_BASE,
) {
  const h = new Headers();
  const copy = [
    "accept",
    "content-type",
    "if-none-match",
    "if-modified-since",
    "range",
    "rsc",
    "purpose",
    "x-nextjs-data",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site",
    "sec-fetch-user",
    "upgrade-insecure-requests",
  ];
  for (const name of copy) {
    const value = request.headers.get(name);
    if (value) h.set(name, value);
  }
  // Only first-party chatgpt.com calls carry the account's bearer token;
  // never leak it to secondary asset hosts.
  if (targetOrigin === CHATGPT_UPSTREAM_ORIGIN) {
    for (const [name, value] of request.headers) {
      if (value && isForwardedChatGPTClientHeader(name)) h.set(name, value);
    }
  }

  // Service language, never a copy of the writer's language/fingerprint.
  h.set("Accept-Language", "en-US,en;q=0.9");
  h.set("Accept-Encoding", "identity");
  h.set("Origin", targetOrigin);

  // Conversation/file ownership is validated separately. Writer navigation and
  // local launch/resume tokens must not be copied into an upstream referrer.
  h.set("Referer", `${targetOrigin}/`);
  // Writer device metadata stays inside TopRated. Do not substitute another device identity.
  if (includeMasterCookie) h.set("Cookie", cookieHeader);
  return h;
}

function standardHeaders(contentType?: string) {
  const h = new Headers({
    "Cache-Control": "no-store, max-age=0",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  });
  if (contentType) h.set("Content-Type", contentType);
  // Worker responses need their own CSP too; an HTML-only policy would leave
  // same-origin worker fetches outside the document's containment.
  if (chatGptStrictBrowserPrivacy()) {
    h.set("Content-Security-Policy", chatGptPrivacyCsp());
    h.set("Permissions-Policy", "geolocation=(), accelerometer=(), gyroscope=(), magnetometer=(), usb=(), serial=(), bluetooth=(), browsing-topics=()");
  }
  return h;
}

function forbidden(message = "ChatGPT access is not available.") {
  return new Response(message, {
    status: 403,
    headers: standardHeaders("text/plain; charset=utf-8"),
  });
}

function jsonResponse(payload: unknown, status: number) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: standardHeaders("application/json; charset=utf-8"),
  });
}

function unauthorized() {
  return new Response(
    "Open ChatGPT from your Top Rated SEO Tools account.",
    {
      status: 401,
      headers: standardHeaders("text/plain; charset=utf-8"),
    },
  );
}

function unavailable(
  request?: Request,
  code: ChatGptAccessReference = "GPT-09",
) {
  const headers = standardHeaders();
  headers.set(CHATGPT_ACCESS_NOTICE_HEADER, code);
  if (request && isChatGptDocumentRequest(request)) {
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(
      request.method === "HEAD" ? null : chatGptAccessNoticeHtml(code),
      { status: 503, headers },
    );
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(
    JSON.stringify({ detail: chatGptAccessMessage(code), reference: code }),
    { status: 503, headers },
  );
}

export async function handleChatGPTProxyRequest(request: Request) {
  assertChatGptPilotConfiguration();
  const url = new URL(request.url);
  const ticket = url.searchParams.get("ticket");
  const dedicatedProxy = isDedicatedChatGPTProxyRequest(request);
  const proxyBase = dedicatedProxy ? "" : CHATGPT_PROXY_BASE;

  if (
    ((dedicatedProxy && url.pathname === "/__trst/enter") ||
      (!dedicatedProxy && url.pathname === CHATGPT_PROXY_BASE)) &&
    ticket
  ) {
    return exchangeLaunchTicket(request, ticket);
  }

  // Read the request body before any slow checks: the incoming stream can be
  // torn down while we wait ("Response body object should not be disturbed").
  let body: ArrayBuffer | undefined;
  if (!["GET", "HEAD"].includes(request.method)) {
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
      return new Response("This file is too large for ChatGPT here. The limit is 50 MB. Please upload a smaller file.", {
        status: 413,
        headers: standardHeaders("text/plain; charset=utf-8"),
      });
    }
    let bytes: ArrayBuffer;
    try {
      bytes = await request.arrayBuffer();
    } catch {
      return new Response("Request body unavailable", {
        status: 400,
        headers: standardHeaders("text/plain; charset=utf-8"),
      });
    }
    if (bytes.byteLength > MAX_REQUEST_BYTES) {
      return new Response("This file is too large for ChatGPT here. The limit is 50 MB. Please upload a smaller file.", {
        status: 413,
        headers: standardHeaders("text/plain; charset=utf-8"),
      });
    }
    body = bytes;
  }

  let proxySession;
  try {
    proxySession = await requireProxySession(request);
  } catch {
    return unavailable(request);
  }
  if (!proxySession) return unauthorized();

  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(request.method)) {
    return new Response("Method not allowed", {
      status: 405,
      headers: standardHeaders("text/plain; charset=utf-8"),
    });
  }

  if (!["GET", "HEAD"].includes(request.method)) {
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) {
      return forbidden("Cross-site proxy requests are blocked.");
    }
  }

  const suffix = dedicatedProxy
    ? url.pathname
    : url.pathname.startsWith(CHATGPT_PROXY_BASE)
      ? url.pathname.slice(CHATGPT_PROXY_BASE.length)
      : "";

  const contentOwner = {
    userId: String(proxySession.user_id), sessionId: String(proxySession.id),
    account: String(proxySession.provider_account_key), readOnly: !!proxySession.diagnostic_session_id,
  };
  if (chatGptStrictBrowserPrivacy()) {
    const content = await relayChatGptContent(request, suffix, contentOwner, body);
    if (content) return content;
  }

  // Diagnostic sessions can inspect owned history, but cannot send messages,
  // upload files, rename/delete chats, or continue an archived conversation.
  if (proxySession.diagnostic_session_id && !["GET", "HEAD", "OPTIONS"].includes(request.method)
    && !(request.method === "POST" && /^\/(?:backend-api|backend-anon)\/sentinel\/chat-requirements\/?$/.test(mapChatGPTClientApiPath(suffix)))) {
    return jsonResponse({ detail: "Admin diagnostic session is view-only. Return to Admin when finished." }, 403);
  }
  const durable = durableHistoryEnabled();
  if(durable) {
    try {
      const route = await historyRoute(request,suffix,proxyBase,String(proxySession.user_id),String(proxySession.id),jsonResponse);
      if(route) return diagnosticHtmlResponse(route, !!proxySession.diagnostic_session_id);
    } catch { return unavailable(request); }
  }
  let targetOrigin = CHATGPT_UPSTREAM_ORIGIN;
  let targetPath = mapChatGPTClientApiPath(suffix || CHATGPT_LANDING_PATH);
  let isSecondaryHost = false;

  const routedHost = targetPath.match(/^\/__host\/([^/]+)(\/.*)?$/);
  if (routedHost) {
    const host = routedHost[1].toLowerCase();
    if (!chatgptAllowedAssetHosts().includes(host)) {
      return forbidden("This ChatGPT asset host is not allowed.");
    }
    targetOrigin = `https://${host}`;
    targetPath = routedHost[2] || "/";
    isSecondaryHost = true;
  }

  const target = buildChatGPTUpstreamUrl(
    request.url,
    targetPath,
    targetOrigin,
  );

  if (targetOrigin === CHATGPT_UPSTREAM_ORIGIN) {
    // Optional telemetry intake must not receive writer metadata. This never
    // intercepts sentinel/auth requirements or fabricates a verification result.
    if (isChatGptTelemetryPath(target.pathname)) {
      return new Response(null, { status: 204, headers: standardHeaders() });
    }
    try {
      body = sanitizeChatGptRequestBody(body, request.headers.get("content-type") ?? "", target.pathname);
    } catch (error) {
      if (error instanceof ChatGptPrivacyPayloadError) return jsonResponse({ detail: error.message }, 400);
      return unavailable(request);
    }
  }

  if (
    targetOrigin === CHATGPT_UPSTREAM_ORIGIN &&
    isChatGptDocumentRequest(request) &&
    isBlockedChatGptDocumentPath(target.pathname)
  ) {
    return forbidden("This ChatGPT account, settings, or billing page is restricted.");
  }

  // ---- Shared-account protections and per-writer history isolation ----
  let projectAccess: ProjectAccess = NO_PROJECT_ACCESS;
  const sharedProjectChats = new Set<string>();
  const writerId = String(proxySession.user_id);
  const account:ChatGptProviderAccount = proxySession.provider_account_key;
  const isChatGptOrigin = targetOrigin === CHATGPT_UPSTREAM_ORIGIN;
  let bodyText =
    body && body.byteLength <= 2 * 1024 * 1024 &&
    /json|text/i.test(request.headers.get("content-type") ?? "")
      ? new TextDecoder().decode(body)
      : null;
  const workModeEnabled = isChatGptOrigin
    ? await readChatGptWorkModeEnabled().catch(() => false)
    : true;
  if (!workModeEnabled) {
    let payload;
    if (body && /json/i.test(request.headers.get("content-type") ?? "")) {
      try { payload = JSON.parse(bodyText ?? new TextDecoder().decode(body)); } catch { /* invalid JSON */ }
    }
    if (routeToRegularChatGpt(target, payload)) {
      bodyText = JSON.stringify(payload);
      body = new TextEncoder().encode(bodyText).buffer;
    }
    if (isChatGptWorkModeRequest(target, payload)) {
      return new Response(null, { status: 404, headers: standardHeaders() });
    }
  }
  const addressedHistoryId = isChatGptOrigin ? (conversationIdFromApiPath(target.pathname) ?? conversationIdFromDocumentPath(target.pathname) ?? conversationIdFromBody(bodyText)) : null;
  let savedHistory: any = null;
  if(durable && addressedHistoryId) {
    try { savedHistory = await threadForAlias(writerId,addressedHistoryId); }
    catch { return unavailable(request); }
  }
  const savedConversationApiRead = request.method === 'GET' && isChatGptOrigin && /^\/backend-api\/(?:f\/)?conversation\/[0-9a-f-]{36}\/?$/i.test(target.pathname);
  const savedConversationDocumentRead = request.method === 'GET' && isChatGptOrigin && !!conversationIdFromDocumentPath(target.pathname) && isChatGptDocumentRequest(request);
  // Saved data is already decrypted and scoped to this authenticated writer above.
  // An upstream login/network failure must not hide their independently saved work.
  const savedConversationRead = async (): Promise<Response | null> => {
    if (!durable || !savedHistory) return null;
    let response: Response;
    if (savedConversationApiRead) response = jsonResponse({...savedHistory.snapshot,id:addressedHistoryId,conversation_id:addressedHistoryId},200);
    else if (savedConversationDocumentRead) response = new Response(historyPage(proxyBase,[],savedHistory,0,attachmentStorageEnabled()?await attachmentRows(writerId,savedHistory.id):[]),{headers:standardHeaders('text/html; charset=utf-8')});
    else return null;
    response.headers.set('X-TRST-Saved-Conversation','1');
    return diagnosticHtmlResponse(response, !!proxySession.diagnostic_session_id);
  };
  const originalMessages = durable && bodyText ? (()=>{try{return JSON.parse(bodyText).messages;}catch{return undefined;}})() : undefined;
  let continuationThread: string | undefined;
  let resumeToken = durable ? request.headers.get('x-trst-history-resume') : null;
  if(resumeToken) {
    try {
      const intent=await historyResume(writerId,String(proxySession.id),resumeToken);
      if(!intent || intent.upstream_id) return jsonResponse({detail:'Continuation expired or already started. Open Saved chats and choose Continue again.'},409);
      if(request.method!=='POST' || !/^\/backend-api\/(?:f\/)?conversation\/?$/i.test(target.pathname)) return jsonResponse({detail:'Invalid continuation request.'},400);
      const claimed=await claimHistoryResume(writerId,String(proxySession.id),resumeToken);
      if(!claimed) return jsonResponse({detail:'This continuation has already started.'},409);
      continuationThread=intent.thread_id;
    } catch {return unavailable(request);}
  }
  if (isChatGptOrigin) {
    if (isBlockedChatGptApiRequest(request.method, target.pathname)) {
      return forbidden("This action is disabled on the shared ChatGPT account.");
    }
    if (isBlockedConversationMutation(request.method, target.pathname, bodyText)) {
      return jsonResponse({ detail: "Deleting or archiving chats is disabled on this shared account." }, 403);
    }
    const hidden = hiddenAccountSurface(request.method, target.pathname);
    if (hidden) return jsonResponse(hidden, 200);
    // Astra models and the Extra high / Max thinking levels are closed to every writer.
    if (bodyText && request.method !== "GET" && request.method !== "HEAD" && target.pathname.startsWith("/backend-api/")) {
      let modelPayload: any;
      try { modelPayload = JSON.parse(bodyText); } catch { modelPayload = undefined; /* not JSON: leave untouched */ }
      if (modelPayload && typeof modelPayload === "object") {
        if (requestUsesDisabledChatGptModel(modelPayload))
          return jsonResponse({ detail: "Astra models are not available here. Choose another model." }, 403);
        const movedModel = downgradeRetiredChatGptRequestModel(modelPayload);
        if (clampChatGptRequestEffort(modelPayload) || movedModel) {
          bodyText = JSON.stringify(modelPayload);
          body = new TextEncoder().encode(bodyText).buffer;
        }
      }
    }

    const isDocument = isChatGptDocumentRequest(request) && request.method === "GET";
    // Shared projects granted to one writer are invisible to everyone else.
    try {
      projectAccess = buildProjectAccess(await projectGrants(account), writerId);
    } catch {
      return unavailable(request);
    }
    // Shared project reads require both native context headers. Validate the
    // project before forwarding them; headers must not bypass writer grants.
    const headerProject = request.headers.get("chatgpt-project-id");
    const headerOwner = request.headers.get("chatgpt-conv-owner-id");
    if ((headerProject !== null && (!isProjectId(headerProject) || !projectAccess.granted.has(headerProject.toLowerCase()))) ||
        (headerOwner !== null && !headerProject) ||
        touchesHiddenProject(projectAccess, target.pathname + target.search, bodyText)) {
      if (isDocument) {
        const h = standardHeaders();
        h.set("Location", `${proxyBase}/`);
        return new Response(null, { status: 302, headers: h });
      }
      return jsonResponse({ detail: "Project not found" }, 404);
    }
    const addressed =
      conversationIdFromApiPath(target.pathname) ??
      (isDocument ? conversationIdFromDocumentPath(target.pathname) : null) ??
      (request.method === "POST" ? conversationIdFromBody(bodyText) : null);
    if (addressed && !savedHistory) {
      let owner: string | null = null;
      let project: string | null = null;
      try {
        owner = await ownerOfConversation(addressed,account);
        project = await projectOfConversation(addressed,account);
      } catch {
        return unavailable(request);
      }
      if (project && projectAccess.granted.has(project)) sharedProjectChats.add(addressed);
      const allowed = (owner === writerId || sharedProjectChats.has(addressed)) && !(project && !projectAccess.granted.has(project));
      // A client-provided ID cannot claim an existing untracked provider chat.
      if (!allowed || (headerProject && project && headerProject.toLowerCase() !== project.toLowerCase())) {
        if (isDocument) {
          const h = standardHeaders();
          h.set("Location", `${proxyBase}/`);
          return new Response(null, { status: 302, headers: h });
        }
        return jsonResponse({ detail: "Conversation not found" }, 404);
      }
    }
  }
  const listPage =
    isChatGptOrigin && request.method === "GET" && isConversationListPath(target.pathname)
      ? {
          offset: Math.max(0, Number(target.searchParams.get("offset") ?? 0) || 0),
          limit: Math.min(100, Math.max(1, Number(target.searchParams.get("limit") ?? 28) || 28)),
        }
      : null;
  let ownedIds: Set<string> | null = null;
  if (isChatGptOrigin && !isImmutableChatGPTAssetPath(targetOrigin, target.pathname)) {
    try {
      ownedIds = await ownedConversationIds(writerId,account);
      for (const id of await projectConversationIds(projectAccess.granted,account)) ownedIds.add(id);
    } catch {
      return unavailable(request);
    }
  }
  if (!durable && listPage && ownedIds && ownedIds.size === 0) {
    return jsonResponse(buildOwnedConversationPage([], ownedIds, listPage.offset, listPage.limit), 200);
  }
  if (listPage) {
    target.searchParams.set("offset", "0");
    target.searchParams.set("limit", "100");
  }

  const publicOrigin = new URL(request.url).origin;
  const assetCacheable =
    request.method === "GET" &&
    (isSecondaryHost || isImmutableChatGPTAssetPath(targetOrigin, target.pathname));
  const assetKey = `${publicOrigin}${proxyBase}|${target.toString()}`;
  if (assetCacheable) {
    const hit = getCachedAsset(assetKey);
    if (hit) {
      const h = standardHeaders(hit.contentType);
      h.set("Cache-Control", "private, max-age=31536000, immutable");
      return new Response(hit.body, { status: 200, headers: h });
    }
  }

  let cookieHeader = "";
  let sessionSnapshot = "";
  try {
    // The pilot browser owns its login. Never parse an empty export as a vault session.
    if (!chatGptPilotEnabled()) {
      const encrypted = await loadEncryptedChatGPTSession(account);
      sessionSnapshot = encrypted;
      cookieHeader = buildChatGPTCookieHeader(
        decryptChatGptSession(encrypted),
        target.toString(),
        !isSecondaryHost,
      );
    }
  } catch {
    await recordChatGPTProxyDiagnostic(
      String(proxySession.id),
      "session_decrypt_failed",
    );
    return await savedConversationRead() ?? unavailable(request, chatGptReferenceForDiagnostic("session_decrypt_failed"));
  }
  if (!chatGptPilotEnabled() && !isSecondaryHost && !cookieHeader) {
    await recordChatGPTProxyDiagnostic(
      String(proxySession.id),
      "session_cookie_missing",
    );
    return await savedConversationRead() ?? unavailable(request, chatGptReferenceForDiagnostic("session_cookie_missing"));
  }

  let providerHeaders:Headers;
  try {
    providerHeaders=upstreamHeaders(request,cookieHeader,targetOrigin,!!cookieHeader,proxyBase);
    if(!isSecondaryHost && request.headers.has("authorization")){
      providerHeaders.set("Authorization",await chatGptAccountAuthorization(account,sessionSnapshot,providerHeaders));
    }
  }catch{return await savedConversationRead() ?? unavailable(request);}
  let historyIdentity: string | null = null;
  if(durable && isChatGptOrigin && !isImmutableChatGPTAssetPath(targetOrigin,target.pathname)) {
    try {
      const providerSession=await chatGptAccountSession(account,sessionSnapshot,providerHeaders);
      if(!providerSession.identity) return unavailable(request);
      historyIdentity=providerSession.identity;
      providerHeaders.set('Authorization','Bearer '+providerSession.token);
      if(savedHistory) {
        const isCurrent=savedHistory.latest_provider_identity===historyIdentity && savedHistory.latest_upstream_id===addressedHistoryId;
        if(request.method==='GET' && isChatGptDocumentRequest(request) && !isCurrent) {
          return new Response(historyPage(proxyBase,[],savedHistory,0,attachmentStorageEnabled()?await attachmentRows(writerId,savedHistory.id):[]),{headers:standardHeaders('text/html; charset=utf-8')});
        }
        if(request.method==='GET' && !isCurrent && conversationIdFromApiPath(target.pathname)) {
          if(!/^\/backend-api\/(?:f\/)?conversation\/[0-9a-f-]{36}\/?$/i.test(target.pathname)) return jsonResponse({detail:'Open Saved chats to continue this conversation.'},409);
          return jsonResponse({...savedHistory.snapshot,id:addressedHistoryId,conversation_id:addressedHistoryId},200);
        }
        if(!['GET','HEAD'].includes(request.method) && !isCurrent) {
          if(!/^\/backend-api\/(?:f\/)?conversation\/?$/i.test(target.pathname)) return jsonResponse({detail:'Open Saved chats to continue this conversation.'},409);
          continuationThread=savedHistory.id;
        }
      }
      if(continuationThread) {
        const source=savedHistory?.id===continuationThread?savedHistory:await threadForAlias(writerId,continuationThread);
        if(!source) return jsonResponse({detail:'Conversation not found'},404);
        // Validate the text request before making provider uploads.
        const input=JSON.parse(bodyText??'{}');
        if(attachmentStorageEnabled())continuationBody(input,source.snapshot,randomUUID(),[]);
        const restored=attachmentStorageEnabled()?await restoreAttachments(writerId,source.id,source.snapshot,historyIdentity,providerHeaders):undefined;
        const next=continuationBody(input,source.snapshot,randomUUID(),restored);
        bodyText=JSON.stringify(next);body=new TextEncoder().encode(bodyText).buffer;
      }
    } catch(error) {
      if(error instanceof HistoryContextError) return jsonResponse({detail:error.message},409);
      if(error instanceof ChatGptLoginExpiredError){
        await recordChatGPTProxyDiagnostic(String(proxySession.id),"upstream_401",401);
        return await savedConversationRead() ?? unavailable(request,"GPT-01");
      }
      return await savedConversationRead() ?? unavailable(request);
    }
  }
  if(durable && attachmentStorageEnabled() && historyIdentity && isChatGptOrigin) {
    // Reservation uploads receive their file ID later in claim_and_finish's
    // processing stream, outside the standard upload ownership registration.
    // The native composer explicitly supports eligible:false and then uses
    // POST /files. Keep it on that tracked route until reservation ownership
    // and streamed file registration are implemented together.
    if(request.method==='POST' && /^\/backend-api\/files\/upload_reservations\/?$/.test(target.pathname)) {
      return jsonResponse({eligible:false,reason:'unsupported_upload_route'},200);
    }
    const filePath=target.pathname.match(/^\/backend-api\/files\/(?:download\/)?(file[-_][A-Za-z0-9_-]+)(?:\/|$)/);
    try {
     const fileId=filePath?.[1]??(target.pathname==='/backend-api/estuary/content'?target.searchParams.get('id'):null);
     if(fileId && !await ownsWriterFile(writerId,historyIdentity,fileId)) {
      console.warn('[chatgpt-files] file not owned by this writer',request.method,target.pathname.replace(/file[-_][A-Za-z0-9_-]+/g,'file-{id}'),writerId.slice(0,8),account);
      // Estuary's cid is often an opaque value (e.g. 1), not a conversation.
      const conversation=[target.searchParams.get('conversation_id'),target.searchParams.get('cid'),conversationIdFromDocumentPath(new URL(request.headers.get('referer')??request.url).pathname.replace(proxyBase,''))].find(id=>id&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
      if(request.method!=='GET'||!conversation||!await claimOwnedGeneratedFile(writerId,historyIdentity,fileId,conversation,account,providerHeaders))return jsonResponse({detail:'File not found'},404);
     }
     if(request.method==='GET' && /^\/backend-api\/files\/?$/.test(target.pathname))return jsonResponse({detail:'Open Saved chats to view your private files.'},403);
     if(bodyText && request.method==='POST' && /^\/backend-api\/(?:f\/)?conversation\/?$/.test(target.pathname)) {
      for(const m of JSON.parse(bodyText).messages??[]) {
       const ids=new Set<string>();
       for(const a of m.metadata?.attachments??[]) {
        const references=attachmentFileIds(a);
        if(!references.length)return jsonResponse({detail:'This attachment has no valid file reference. Remove it and upload it again.'},409);
        for(const id of references)ids.add(id);
       }
       for(const p of m.content?.parts??[])if(p&&typeof p==='object') {
        const id=imagePointerFileId(p.asset_pointer??p.image_asset_pointer);if(id)ids.add(id);
       }
       for(const id of ids)if(!await ownsWriterFile(writerId,historyIdentity,id)){console.warn('[chatgpt-files] message references a file this writer did not upload',writerId.slice(0,8),account,'file_reference='+createHash('sha256').update(id).digest('hex').slice(0,16),'provider='+historyIdentity.slice(0,12));return jsonResponse({detail:'File not found'},404);}
      }
     }
    }catch{return unavailable(request);}
  }
  if (isChatGptOrigin && !isSecondaryHost && isChatGptSignInPath(target.pathname)) {
    // The saved login stopped working: ChatGPT is asking for a sign-in.
    // Writers get the clear notice, not ChatGPT's own sign-in page.
    await recordChatGPTProxyDiagnostic(String(proxySession.id), "upstream_401", 401);
    return unavailable(request, "GPT-01");
  }
  let upstream: Response;
  try {
    // Brief network blips are retried before writers see reference GPT-04.
    upstream = await fetchWithNetworkRetry(
      () =>
        fetchChatGptPilot(target, {
          method: request.method,
          headers: providerHeaders,
          body,
          redirect: "manual",
        }),
      request.method,
    );
  } catch (error) {
    console.warn("[chatgpt-proxy] upstream network error", networkErrorCode(error) ?? String(error));
    await recordChatGPTProxyDiagnostic(
      String(proxySession.id),
      "upstream_network_error",
    );
    return await savedConversationRead() ?? unavailable(request, chatGptReferenceForDiagnostic("upstream_network_error"));
  }

  try {
    if(!chatGptPilotEnabled() && !isSecondaryHost)await persistRotatedChatGPTCookies(upstream,account,sessionSnapshot);
  } catch {
    return unavailable(request);
  }

  if (!isSecondaryHost) {
    if (upstream.status === 401) {
      await recordChatGPTProxyDiagnostic(
        String(proxySession.id),
        "upstream_401",
        upstream.status,
      );
      return await savedConversationRead() ?? unavailable(request, "GPT-01");
    }
    if (upstream.status === 403) {
      await recordChatGPTProxyDiagnostic(
        String(proxySession.id),
        classifyChatGPT403(upstream),
        upstream.status,
      );
      return await savedConversationRead() ?? unavailable(request, chatGptReferenceForDiagnostic(classifyChatGPT403(upstream)));
    }
  }

  if (!upstream.ok && (upstream.status === 404 || upstream.status >= 500)) {
    const savedResponse = await savedConversationRead();
    if (savedResponse) return savedResponse;
  }

  if (isChatGptOrigin && !upstream.ok && request.method !== "GET" && /^\/backend-api\/files(?:\/|$)/.test(target.pathname))
    console.warn('[chatgpt-files] ChatGPT refused a file request',request.method,upstream.status,target.pathname.replace(/file[-_][A-Za-z0-9_-]+/g,'file-{id}'),writerId.slice(0,8),account);

  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location") ?? "/";
    if (!isSecondaryHost) {
      try {
        if (isChatGptSignInPath(new URL(location, targetOrigin).pathname)) {
          await recordChatGPTProxyDiagnostic(String(proxySession.id), "upstream_401", upstream.status);
          return unavailable(request, "GPT-01");
        }
      } catch {
        /* fall through to normal redirect handling */
      }
    }
    const rewritten = rewriteChatGPTLocation(
      location,
      targetOrigin,
      proxyBase,
    );
    if (!rewritten) {
      await recordChatGPTProxyDiagnostic(
        String(proxySession.id),
        "upstream_external_redirect",
        upstream.status,
      );
      return unavailable(request, chatGptReferenceForDiagnostic("upstream_external_redirect"));
    }
    await recordChatGPTProxyDiagnostic(
      String(proxySession.id),
      "upstream_redirect",
      upstream.status,
    );
    const h = standardHeaders();
    h.set("Location", rewritten);
    return new Response(null, { status: upstream.status, headers: h });
  }

  // Success diagnostics are throttled and never block the response.
  if (shouldRecordOkDiagnostic(String(proxySession.id))) {
    void recordChatGPTProxyDiagnostic(
      String(proxySession.id),
      "upstream_ok",
      upstream.status,
    );
  }

  const contentType =
    upstream.headers.get("content-type") ?? "application/octet-stream";
  // Content links stay bound to this writer/session/account; the browser does
  // not connect directly to the provider's signed upload/download storage.
  const rewriteForWriter = (text: string, type: string) => {
    if (chatGptStrictBrowserPrivacy() && upstream.ok && isChatGptOrigin && type.includes("application/json")) {
      try { text = JSON.stringify(rewriteChatGptContentLinks(JSON.parse(text), contentOwner, proxyBase)); }
      catch { throw new Error("Provider file links could not be scoped privately."); }
    }
    return rewriteChatGPTBody(text, type, proxyBase, publicOrigin);
  };
  const headers = standardHeaders(contentType);
  for (const name of [
    "content-disposition",
    "etag",
    "last-modified",
    "accept-ranges",
    "content-range",
  ]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  // The realtime (voice) SDP answer carries the call's Location; the native client needs it to finish negotiation.
  if (upstream.ok && target.pathname.startsWith("/realtime/")) {
    const callLocation = upstream.headers.get("location");
    const scoped = callLocation ? rewriteChatGPTLocation(callLocation, targetOrigin, proxyBase) : null;
    if (scoped) headers.set("location", scoped);
  }

  if (durable && savedHistory && savedConversationApiRead && contentType.includes('json')) {
    const text = await upstream.text();
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { /* invalid upstream JSON: use the saved mapping */ }
    if (!parsed?.mapping || typeof parsed.mapping !== 'object') {
      const savedResponse = await savedConversationRead();
      if (savedResponse) return savedResponse;
    }
    return new Response(rewriteForWriter(text,contentType),{status:upstream.status,headers});
  }

  if (request.method === "HEAD") {
    return new Response(null, { status: upstream.status, headers });
  }

  // ChatGPT responses can be streamed. Never buffer event streams;
  // forward the upstream ReadableStream directly so tokens reach the writer
  // incrementally. Binary/non-rewriteable bodies are streamed for the same reason.
  if (contentType.includes("text/event-stream")) {
    headers.set("Cache-Control", "no-store");
    let streamBody =
      isChatGptOrigin && request.method === "POST" && upstream.body &&
      /^\/backend-api\/(?:f\/)?conversation(?:\/resume)?\/?$/i.test(target.pathname)
        ? teeConversationOwnership(upstream.body, writerId, account, sharedProjectChats)
        : upstream.body;
    if(durable && historyIdentity && streamBody && isChatGptOrigin && request.method==='POST' && upstream.ok && /^\/backend-api\/(?:f\/)?conversation(?:\/resume)?\/?$/i.test(target.pathname)) {
      const identity=historyIdentity;
      const canonical=continuationThread ?? savedHistory?.id;
      streamBody=captureHistoryStream(streamBody,async id=>{
        if(resumeToken) await finishHistoryResume(resumeToken,id);
      },async id=>{
        try { const linked=canonical ?? (await threadForAlias(writerId,id))?.id; await captureConversation(writerId,account,identity,id,providerHeaders,linked,originalMessages,false,false); }
        catch { console.error('[chatgpt-history] reply backup failed'); }
      });
    }
    return new Response(streamBody, {
      status: upstream.status,
      headers,
    });
  }

  if (listPage && ownedIds && upstream.ok && contentType.includes("application/json")) {
    const pages: any[] = [];
    try {
      pages.push(JSON.parse(rewriteChatGPTBody(await upstream.text(), contentType, proxyBase, publicOrigin)));
      // Keep reading upstream pages until every owned chat is found (max 5 pages).
      const seen = () => pages.flatMap((p) => (Array.isArray(p?.items) ? p.items : [])).filter((i: any) => ownedIds!.has(String(i?.id).toLowerCase())).length;
      for (let pageNo = 1; pageNo < 5; pageNo++) {
        const last = pages[pages.length - 1];
        if (!Array.isArray(last?.items) || last.items.length < 100 || seen() >= ownedIds.size) break;
        const nextUrl = new URL(target);
        nextUrl.searchParams.set("offset", String(pageNo * 100));
        const next = await fetchChatGptPilot(nextUrl, {
          method: "GET",
          headers: providerHeaders,
          redirect: "manual",
        });
        if (!next.ok) break;
        pages.push(JSON.parse(rewriteChatGPTBody(await next.text(), contentType, proxyBase, publicOrigin)));
      }
    } catch {
      return unavailable(request);
    }
    let page = buildOwnedConversationPage(pages,ownedIds,durable?0:listPage.offset,durable?5000:listPage.limit);
    if(durable) {
      try {page=mergeHistoryPage(page,await savedHistoryItems(writerId,historyIdentity??undefined),listPage.offset,listPage.limit);}
      catch {return unavailable(request);}
    }
    return new Response(JSON.stringify(page),{status:200,headers});
  }

  const isRewriteableText =
    contentType.includes("text/html") ||
    contentType.includes("text/css") ||
    contentType.includes("javascript") ||
    contentType.includes("application/json") ||
    contentType.includes("text/plain");

  const storeAsset = assetCacheable && upstream.status === 200;
  if (storeAsset) headers.set("Cache-Control", "private, max-age=31536000, immutable");

  if (isRewriteableText) {
    const text = await upstream.text();
    if (durable && attachmentStorageEnabled() && historyIdentity && upstream.ok && request.method === 'GET' && isChatGptOrigin &&
        /^\/backend-api\/conversation\/[0-9a-f-]{36}\/interpreter\/download\/?$/i.test(target.pathname) && contentType.includes('application/json')) {
      // The conversation gate above already verified access. Record only the
      // file ID issued by this successful provider download lookup, so Chrome's
      // subsequent download can work even when it sends no Referer header.
      try {
        const info=JSON.parse(text),fileId=providerDownloadFileId(info.download_url??info.url);
        if(fileId) await registerWriterFile(writerId,historyIdentity,fileId);
      } catch { return unavailable(request); }
    }
    if(durable && historyIdentity && upstream.ok && request.method==='GET' && /^\/backend-api\/conversation\/[0-9a-f-]{36}\/?$/i.test(target.pathname)) {
      try {
        const {saveSnapshot}=await import('./chatgpt-history.server');
        const snapshot=JSON.parse(text),id=conversationIdFromApiPath(target.pathname)!;
        await saveSnapshot(writerId,account,historyIdentity,id,snapshot,savedHistory?.id);
        scheduleAttachmentCapture(writerId,savedHistory?.id??id,historyIdentity,id,snapshot,providerHeaders);
      } catch {console.error('[chatgpt-history] opened chat backup failed');}
    }
    if(durable && attachmentStorageEnabled() && historyIdentity && upstream.ok && isChatGptOrigin && request.method==='POST' && /^\/backend-api\/files\/?$/.test(target.pathname)) {
      try{const info=JSON.parse(text),fileId=createdUploadFileId(info);if(!fileId)throw Error('Upload response has no unambiguous provider file ID.');await registerWriterFile(writerId,historyIdentity,fileId);}catch(error){console.error('[chatgpt-files] could not register upload',writerId.slice(0,8),error instanceof Error?error.message.slice(0,160):'error');return unavailable(request);}
    }
    if (savedConversationDocumentRead && text.includes('Could not load this ChatGPT conversation')) {
      const savedResponse = await savedConversationRead();
      if (savedResponse) return savedResponse;
    }
    let rewritten = rewriteForWriter(text, contentType);
    if(contentType.includes("text/html") && isChatGptOrigin){
      const reset = parseCookieHeader(request).get(CHATGPT_STORAGE_RESET_COOKIE) === "1";
      const script = reset
        ? "<script>(()=>{try{localStorage.clear();sessionStorage.clear()}catch{}})();</script>"
        : "<script>(()=>{try{localStorage.removeItem('trstChatGptAccount')}catch{}})();</script>";
      if (reset) headers.append("Set-Cookie", CHATGPT_STORAGE_RESET_COOKIE + "=; Path=" + proxyCookiePathForRequest(request) + "; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
      rewritten=rewritten.replace(/<head([^>]*)>/i,m=>m+script+(durable?historyBootstrap(proxyBase):''));
      if (proxySession.diagnostic_session_id) rewritten = rewritten.replace(/<\/body>/i, DIAGNOSTIC_NOTICE + '</body>');
    }
    if (isChatGptOrigin && contentType.includes("text/html")) {
      rewritten = applyChatGptBootstrapPolicy(rewritten, workModeEnabled);
      if (!workModeEnabled) {
        // Keep the Chat control and hide the adjacent Work control, including after hydration.
        const style = '<style>[role="group"][aria-label="Composer mode"]:has(>button+button){grid-template-columns:minmax(0,1fr);width:auto}[role="group"][aria-label="Composer mode"]>button+button{display:none!important}</style>';
        rewritten = rewritten.replace(/<head([^>]*)>/i, (head) => head + style);
      }
    }
    // Remove Astra models and the Extra high / Max levels from model lists.
    if (isChatGptOrigin && contentType.includes("application/json") && target.pathname.startsWith("/backend-api/") &&
        !/^\/backend-api\/(?:f\/)?conversations?(?:\/|$)/.test(target.pathname)) {
      try { rewritten = JSON.stringify(applyChatGptWriterModelPolicy(JSON.parse(rewritten), 0, workModeEnabled)); } catch { /* not JSON: leave untouched */ }
    }
    if (isChatGptOrigin && ownedIds && !storeAsset) {
      if (contentType.includes("text/html")) {
        const found = new Map<string, string>();
        rewritten = filterServerRenderedHistory(rewritten, ownedIds, projectAccess, found);
        try {
          await rememberProjectConversations(found, account);
        } catch {
          return unavailable(request);
        }
      } else if (contentType.includes("application/json") && target.pathname.startsWith("/backend-api/")) {
        let parsed: any;
        try {
          parsed = JSON.parse(rewritten);
        } catch {
          parsed = undefined; /* not JSON after all: leave untouched */
        }
        if (parsed !== undefined) {
          const created = upstream.ok ? createdProjectId(request.method, target.pathname, parsed) : null;
          if (created) {
            try { await rememberCreatedProject(created, writerId, account); }
            catch { return unavailable(request); }
            projectAccess.granted.add(created);
            projectAccess.hidden.delete(created);
          }
          const shared = applyProjectAccess(parsed, projectAccess, projectOfConversationListPath(target.pathname));
          if (shared.grantedConversations.size) {
            try {
              await rememberProjectConversations(shared.grantedConversations, account);
            } catch {
              return unavailable(request);
            }
            for (const id of shared.grantedConversations.keys()) ownedIds.add(id);
          }
          rewritten = JSON.stringify(deepFilterConversations(shared.payload, ownedIds));
        }
      }
    }
    if (storeAsset) {
      putCachedAsset(assetKey, { body: rewritten, contentType, bytes: rewritten.length * 2 });
    }
    return new Response(rewritten, {
      status: upstream.status,
      headers,
    });
  }

  if (storeAsset) {
    const bytes = await upstream.arrayBuffer();
    putCachedAsset(assetKey, { body: bytes, contentType, bytes: bytes.byteLength });
    return new Response(bytes, { status: upstream.status, headers });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}


