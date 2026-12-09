import { randomBytes } from "node:crypto";
import { signedAssetUrl } from "./chatgpt-attachment-model";

export type ContentOwner = { userId: string; sessionId: string; account: string; readOnly?: boolean };
type Grant = { owner: ContentOwner; url: URL; expires: number; write: boolean };
const MAX_BYTES = 50 * 1024 * 1024;
const TTL_MS = 15 * 60_000;
const grants = new Map<string, Grant>();
function sameOwner(a: ContentOwner, b: ContentOwner) {
  return a.userId === b.userId && a.sessionId === b.sessionId && a.account === b.account;
}

/** Only upstream-issued content links get capabilities; never accept a client URL. */
export function issueChatGptContentLink(raw: string, owner: ContentOwner, base: string, write = false) {
  const url = signedAssetUrl(raw);
  const now = Date.now();
  for (const [token, grant] of grants) if (grant.expires <= now) grants.delete(token);
  if (grants.size >= 10_000) throw new Error("Too many active file links. Retry shortly.");
  const token = randomBytes(24).toString("base64url");
  grants.set(token, { url, owner: { ...owner }, write, expires: now + TTL_MS });
  return base + "/__trst/content/" + token;
}

/** Rewrite successful provider JSON only, after conversation/file ownership gates. */
export function rewriteChatGptContentLinks(value: unknown, owner: ContentOwner, base: string): unknown {
  const visit = (v: unknown, key: string, depth: number): unknown => {
    if (depth > 100) throw new Error("Provider content response is too deeply nested.");
    if (typeof v === "string" && /^https:\/\//i.test(v)) {
      try {
        signedAssetUrl(v);
      } catch { return v; }
      return issueChatGptContentLink(v, owner, base, key === "upload_url");
    }
    if (Array.isArray(v)) return v.map(item => visit(item, key, depth + 1));
    if (!v || typeof v !== "object") return v;
    const result: Record<string, unknown> = Object.create(null);
    for (const [k, item] of Object.entries(v)) result[k] = visit(item, k, depth + 1);
    return result;
  };
  return visit(value, "", 0);
}

/**
 * Auth is checked by the main proxy on every call before reaching this relay.
 * Incoming writer cookies/authentication/UA/referrer are never forwarded.
 */
export async function relayChatGptContent(
  request: Request, path: string, owner: ContentOwner, body?: ArrayBuffer,
  providerFetch: typeof fetch = fetch,
): Promise<Response | null> {
  if (!path.startsWith("/__trst/content/")) return null;
  const token = path.slice("/__trst/content/".length);
  const grant = /^[A-Za-z0-9_-]{32}$/.test(token) ? grants.get(token) : undefined;
  const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (!grant || grant.expires <= Date.now() || !sameOwner(grant.owner, owner)) return empty(404);
  const write = request.method === "PUT";
  if (!["GET", "HEAD", "PUT"].includes(request.method) || write !== grant.write || (write && (owner.readOnly || grant.owner.readOnly))) return empty(405);
  if (body && body.byteLength > MAX_BYTES) return empty(413);
  const headers = new Headers();
  if (write) {
    const type = request.headers.get("content-type");
    headers.set("Content-Type", type || "application/octet-stream");
    headers.set("x-ms-blob-type", "BlockBlob");
  } else {
    for (const name of ["range", "if-none-match", "if-modified-since"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  let upstream: Response;
  try {
    upstream = await providerFetch(grant.url, {
      method: request.method, headers, body: write ? body : undefined,
      redirect: "error", signal: AbortSignal.timeout(60_000),
    });
  } catch { return empty(502); }
  const out = new Headers({
    "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  for (const name of ["content-type", "content-length", "content-disposition", "accept-ranges", "content-range", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  if (/^(?:text\/html|image\/svg\+xml)/i.test(out.get("content-type") || "")) out.set("Content-Disposition", "attachment");
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: out });
}
