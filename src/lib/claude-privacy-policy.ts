import { chatGptPrivacyCsp, isPrivateChatGptMetadataKey, sanitizeChatGptMetadata } from "./chatgpt-privacy-policy";
import type { ClaudeRoute } from "./claude-proxy-policy";

export const CLAUDE_ASSET_ORIGIN = "https://assets-proxy.anthropic.com";
export const CLAUDE_ASSET_PREFIX = "/__trst/assets/";

const claudeMetadata = new Set([
  "browserid", "clientlocale", "clientlanguage", "clientfingerprint", "clientcontext",
  "visitorid", "visitoruuid", "deviceuuid", "clientdeviceid", "clientdeviceuuid",
  "clientuseragent", "clientipaddress", "browseruseragent", "writerdeviceid",
  "writerid", "writeremail", "writername", "writeruserid",
  "firstname", "lastname", "fullname", "userdisplayname", "username", "trstclaudewriter",
  "timezone", "locale", "language", "sessionid", "sessionkey",
]);
export function isPrivateClaudeMetadataKey(key: string) {
  return isPrivateChatGptMetadataKey(key) || claudeMetadata.has(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

export function sanitizeClaudeMetadata(value: unknown) {
  return sanitizeChatGptMetadata(value, isPrivateClaudeMetadataKey);
}

// Query keys belong to the endpoint that consumes them. Launch tokens, browser
// metadata and arbitrary tracking parameters never enter the provider URL.
const conversationOptions = [
  "tree", "rendering_mode", "render_all_tools", "include_inline_comparison",
  "renders_source_card", "consistency", "include_conversation_preferences",
];
const queryKeys: Partial<Record<ClaudeRoute["kind"], readonly string[]>> = {
  list: ["limit", "offset", "cursor", "sort", "starred", "include_archived", "include_project"],
  conversation: conversationOptions,
  artifact_list: ["org", "organization_uuid", "limit", "cursor"],
  file: ["path", "download", "version", "format"],
  integration: ["limit", "offset", "cursor", "type", "scope", "include_disabled"],
  bootstrap: ["organization_uuid", "org", "include", "capabilities"],
};
export function claudeProviderQuery(params: URLSearchParams, kind: ClaudeRoute["kind"] | "rpc") {
  const allowed = kind === "rpc" ? [] : queryKeys[kind] ?? [];
  return new URLSearchParams([...params].filter(([key]) => allowed.includes(key)));
}

export function claudePrivacyCsp(origin: string) {
  const voiceSocket = new URL(origin);
  voiceSocket.protocol = "wss:";
  // The native app needs blob workers and the same-origin voice bridge.
  // Network requests from worker scripts served by this proxy get this policy too.
  return chatGptPrivacyCsp()
    .replace("connect-src 'self'", "connect-src 'self' " + voiceSocket.origin)
    .replace("media-src 'self' blob:", "media-src 'self' data: blob:");
}

export function claudeStaticAssetTarget(pathname: string) {
  if (!pathname.startsWith(CLAUDE_ASSET_PREFIX)) return null;
  let path: string;
  try { path = decodeURIComponent(pathname.slice(CLAUDE_ASSET_PREFIX.length)); }
  catch { return null; }
  if (!/^[\w./@+~-]+\.(?:mjs|cjs|js|css|wasm|woff2?|ttf|otf|png|jpe?g|webp|avif|gif|svg|ico|json|mp3|ogg)$/i.test(path) ||
      path.split("/").some(segment => !segment || segment === "." || segment === "..")) return null;
  return new URL(path, CLAUDE_ASSET_ORIGIN + "/");
}

export const isClaudeStaticAssetType = (type: string) =>
  /^(?:(?:text|application)\/(?:javascript|ecmascript|css|json|wasm)|image\/[\w.+-]+|font\/[\w.+-]+|audio\/[\w.+-]+|application\/(?:font-woff|vnd\.ms-fontobject|octet-stream))(?:\s*;|$)/i.test(type);

export async function sanitizeClaudeForm(bytes: ArrayBuffer, type: string) {
  if (!type && !bytes.byteLength) return { body: bytes, type };
  if (/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type)) {
    const params = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    for (const key of [...params.keys()]) {
      if (isPrivateClaudeMetadataKey(key)) params.delete(key);
    }
    return { body: new TextEncoder().encode(params.toString()).buffer, type };
  }
  if (!/^multipart\/form-data\s*;/i.test(type)) throw Error("Unsupported Claude form");
  const input = await new Response(bytes, { headers: { "Content-Type": type } }).formData();
  const filtered = new FormData();
  for (const [key, value] of input) {
    if (isPrivateClaudeMetadataKey(key)) continue;
    filtered.append(key, value);
  }
  const output = new Response(filtered);
  const contentType = output.headers.get("Content-Type");
  if (!contentType) throw Error("Could not encode the Claude form");
  return { body: await output.arrayBuffer(), type: contentType };
}
