/**
 * Privacy rules for the existing OneClick HTTP proxy.
 * Submitted text/files remain content, not metadata to rewrite.
 * Required opaque verification tokens are not inspected or fabricated.
 */
export class ChatGptPrivacyPayloadError extends Error {
  constructor() { super("This request contains unsupported metadata. Reload ChatGPT and retry."); }
}

const normalKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const PRIVATE_KEYS = new Set([
  "deviceid", "deviceidentifier", "devicefingerprint", "browserfingerprint", "fingerprint",
  "useragent", "useragentdata", "browsername", "browserversion", "browserplatform",
  "screenwidth", "screenheight", "screenresolution", "screencolordepth", "pixelratio",
  "viewportwidth", "viewportheight", "windowwidth", "windowheight",
  "hardwareconcurrency", "devicememory", "canvasfingerprint", "webglfingerprint",
  "clientcontextualinfo", "clientdeviceinfo", "browsermetadata", "devicemetadata",
  "timezone", "timezoneoffset", "timezoneoffsetmin", "clienttimezone",
  "stableid", "anonymousid", "analyticsid", "clientuserid", "userid", "clientid", "clientsessionid",
  "toprateduserid", "trstuserid", "clientemail", "useremail", "email",
  "ipaddress", "clientip", "forwardedfor", "browserlanguage", "browserlanguages", "browserlocale",
]);
export const isPrivateChatGptMetadataKey = (name: string) => PRIVATE_KEYS.has(normalKey(name));
const LOCAL_QUERY_KEYS = new Set(["ticket", "trstresume", "trsthistoryresume"]);

/** Explicit protocol headers; new prefixed headers require review. */
export const CHATGPT_PROTOCOL_HEADERS = new Set([
  "authorization", "chatgpt-project-id", "chatgpt-conv-owner-id",
  "oai-client-version", "oai-client-build-number", "oai-client-type",
  "openai-sentinel-chat-requirements-token", "openai-sentinel-chat-requirements-prepare-token", "openai-sentinel-proof-token",
  "openai-sentinel-turnstile-token", "openai-sentinel-arkose-token",
]);

export function sanitizeChatGptQuery(url: URL): URL {
  const clean = new URL(url);
  for (const name of [...clean.searchParams.keys()]) {
    if (LOCAL_QUERY_KEYS.has(normalKey(name)) || isPrivateChatGptMetadataKey(name)) {
      clean.searchParams.delete(name);
    }
  }
  return clean;
}

// These are optional event intake routes, never auth/verification endpoints.
// Match complete path components so legitimate conversation content is not
// classified as telemetry merely because its query or title contains a word.
export function isChatGptTelemetryPath(pathname: string): boolean {
  return /^\/ces\/(?:v\d+\/)?(?:telemetry|intake|events)(?:\/|$)/i.test(pathname) ||
    /^\/(?:backend-api|backend-anon)\/(?:telemetry|analytics|client-logs|client-events)(?:\/|$)/i.test(pathname);
}

/** These endpoints carry provider verification state; never alter its payload. */
export function isChatGptVerificationPath(pathname: string): boolean {
  return /^\/(?:backend-api|backend-anon)\/sentinel(?:\/|$)/.test(pathname) ||
    /^\/sentinel(?:\/|$)/.test(pathname);
}

/**
 * Content roots are intentional user/model inputs. Never recursively redact
 * text, uploaded document JSON, image descriptors, or JSON tool arguments.
 * Metadata alongside message.content is still reviewed.
 */
const CONTENT_ROOTS = new Set(["content", "prompt", "input", "instructions", "arguments", "text"]);
export function sanitizeChatGptMetadata(
  value: unknown, isPrivateKey = isPrivateChatGptMetadataKey,
): unknown {
  const visit = (node: unknown, depth: number): unknown => {
    if (depth > 100) throw new ChatGptPrivacyPayloadError();
    if (Array.isArray(node)) return node.map(item => visit(item, depth + 1));
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, item] of Object.entries(node)) {
      if (isPrivateKey(key)) continue;
      out[key] = CONTENT_ROOTS.has(key) ? item : visit(item, depth + 1);
    }
    return out;
  };
  return visit(value, 0);
}

export function sanitizeChatGptRequestBody(
  body: ArrayBuffer | undefined, contentType: string, pathname: string,
): ArrayBuffer | undefined {
  if (!body || body.byteLength === 0 || isChatGptVerificationPath(pathname)) return body;
  if (/^(?:application\/(?:[\w.+-]*\+)?json)(?:;|$)/i.test(contentType.trim())) {
    try {
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      return new TextEncoder().encode(JSON.stringify(sanitizeChatGptMetadata(value))).buffer as ArrayBuffer;
    } catch {
      throw new ChatGptPrivacyPayloadError();
    }
  }
  if (/^application\/x-www-form-urlencoded(?:;|$)/i.test(contentType)) {
    const params = new URLSearchParams(new TextDecoder().decode(body));
    for (const name of [...params.keys()]) {
      if (isPrivateChatGptMetadataKey(name)) params.delete(name);
    }
    return new TextEncoder().encode(params.toString()).buffer as ArrayBuffer;
  }
  // Multipart/binary input is submitted content. Never corrupt file bytes or
  // strip signatures by pretending arbitrary binary data is JSON.
  return body;
}

/**
 * Containment needs a compatibility canary before rollout. No claim of full
 * native transport support is made while this remains disabled.
 */
export const chatGptStrictBrowserPrivacy = () =>
  process.env.CHATGPT_STRICT_BROWSER_PRIVACY === "1";

export function chatGptPrivacyCsp(): string {
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline'", "connect-src 'self'",
    "img-src 'self' data: blob:", "font-src 'self' data:",
    "media-src 'self' blob:", "worker-src 'self' blob:", "frame-src 'self'",
    "form-action 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
  ].join("; ");
}
