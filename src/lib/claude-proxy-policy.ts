/* Pure policy for the Claude proxy. Unknown API routes fail closed. */
import { CLAUDE_ASSET_ORIGIN, CLAUDE_ASSET_PREFIX } from "./claude-privacy-policy";
import type { ClaudeSessionState } from "./claude-session.server";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export type ClaudeRoute = {
  kind: "page" | "asset" | "bootstrap" | "list" | "create" | "conversation" | "tool_approval" | "upload" | "file" | "integration" | "artifact_list" | "consent";
  org?: string;
  conversation?: string;
  /** Provider file id for per-file routes; ownership is checked by the proxy. */
  file?: string;
  /** Upload flavour: wiggle (conversation sandbox), legacy file store, or text conversion. */
  upload?: "wiggle" | "file" | "convert";
};
/** Provider file ids are UUIDs or short opaque tokens; never paths. */
const FILE_ID = "[A-Za-z0-9_-]{8,128}";
/** Upload, preview and download routes. Every one is scoped to an owned file or conversation. */
export function claudeFileRoutePolicy(m: string, p: string): ClaudeRoute | null {
  if (m === "POST") {
    const convert = p.match(new RegExp(`^/api/(?:organizations/(${UUID})/)?convert_document$`, "i"));
    if (convert) return { kind: "upload", upload: "convert", org: convert[1]?.toLowerCase() };
    const legacy = p.match(new RegExp(`^/api/(?:organizations/)?(${UUID})/upload$`, "i"));
    if (legacy) return { kind: "upload", upload: "file", org: legacy[1].toLowerCase() };
    const wiggle = p.match(new RegExp(`^/api/organizations/(${UUID})/conversations/(${UUID})/wiggle/upload-file$`, "i"));
    if (wiggle) return { kind: "upload", upload: "wiggle", org: wiggle[1].toLowerCase(), conversation: wiggle[2].toLowerCase() };
    return null;
  }
  if (!["GET", "HEAD"].includes(m)) return null;
  // Claude-created files: the artifact id is the conversation id (observed 23 Nov 2026).
  const artifact = p.match(new RegExp(`^/api/organizations/(${UUID})/artifacts/(${UUID})(?:/[A-Za-z0-9_.:-]{1,200}){0,4}$`, "i"));
  if (artifact) return { kind: "file", org: artifact[1].toLowerCase(), conversation: artifact[2].toLowerCase() };
  const stored = p.match(new RegExp(`^/api/(?:organizations/)?(${UUID})/files/(${FILE_ID})/(preview|thumbnail|document_pdf|contents)(?:/[A-Za-z0-9_.-]{1,200})?$`, "i"));
  if (stored) return { kind: "file", org: stored[1].toLowerCase(), file: stored[2].toLowerCase() };
  const sandbox = p.match(new RegExp(`^/api/organizations/(${UUID})/conversations/(${UUID})/wiggle/(?:list-files|download-file|file-metadata|download-files)$`, "i"));
  if (sandbox) return { kind: "file", org: sandbox[1].toLowerCase(), conversation: sandbox[2].toLowerCase() };
  return null;
}
/** Connectors, plugins and skills are open to writers, except blocked providers. */
export const CLAUDE_BLOCKED_CONNECTORS = /github|supabase/i;
const INTEGRATION_SEGMENT =
  "(?:mcp|mcp_servers|remote_servers|connectors?|integrations?|plugins?|plugin_marketplaces?|marketplaces?|skills?|directory|sync|extensions?)";
export function claudeIntegrationRoutePolicy(m: string, p: string): ClaudeRoute | null {
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(m)) return null;
  if (CLAUDE_BLOCKED_CONNECTORS.test(p)) return null;
  if (m === "GET" && new RegExp(`^/(?:plugins|customize|directory|connectors|skills)(?:/[A-Za-z0-9_.~-]{1,200}){0,4}$`).test(p))
    return { kind: "page" };
  const org = p.match(new RegExp(`^/api/organizations/(${UUID})/${INTEGRATION_SEGMENT}(?:/[A-Za-z0-9_.:@~-]{1,300}){0,6}$`, "i"));
  if (org) return { kind: "integration", org: org[1].toLowerCase() };
  if (new RegExp(`^/api/${INTEGRATION_SEGMENT}(?:/[A-Za-z0-9_.:@~-]{1,300}){0,6}$`, "i").test(p)) return { kind: "integration" };
  return null;
}
export function claudeRoutePolicy(method: string, pathname: string): ClaudeRoute | null {
  let p: string;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (/[\\\x00-\x1f]/.test(p) || /\/\//.test(p)) return null;
  if (p.split("/").some((part) => part === "." || part === "..")) return null;
  const m = method.toUpperCase();
  if (m === "GET" && ["/", "/new", "/recents"].includes(p)) return { kind: "page" };
  const page = p.match(new RegExp(`^/chat/(${UUID})$`, "i"));
  if (m === "GET" && page) return { kind: "page", conversation: page[1].toLowerCase() };
  if (
    ["GET", "HEAD"].includes(m) &&
    (/^\/_next\/static\/[A-Za-z0-9_./%+-]+$/.test(p) ||
      /^\/(?:favicon\.ico|manifest\.json)$/.test(p))
  )
    return { kind: "asset" };
  if (m === "GET" && ["/api/organizations", "/api/account"].includes(p))
    return { kind: "bootstrap" };
  // Claude's web app of 9 Dec 2026 loads the signed-in profile from here before it draws the chat area.
  // Served as bootstrap, so it is sanitised like /api/account, and contact details are blanked in the proxy.
  if (m === "GET" && p === "/api/account_profile") return { kind: "bootstrap" };
  const fileRoute = claudeFileRoutePolicy(m, p);
  if (fileRoute) return fileRoute;
  // Artifact viewer frame: type catalogue and the per-org artifact list (filtered to the writer's chats).
  if (m === "GET" && p === "/api/frame/types") return { kind: "bootstrap" };
  if (m === "GET" && p === "/api/frame/artifacts") return { kind: "artifact_list" };
  // Dictation and voice first check the account's privacy consent.
  if (["GET", "POST"].includes(m) && /^\/v1\/privacy-consents(?:\/[a-z0-9_-]{1,80}){0,2}$/i.test(p)) return { kind: "consent" };
  const integrationRoute = claudeIntegrationRoutePolicy(m, p);
  if (integrationRoute) return integrationRoute;
  const org = p.match(new RegExp(`^/api/organizations/(${UUID})(/.*)?$`, "i"));
  if (!org) return null;
  const suffix = org[2] ?? "";
  if (m === "GET" && ["", "/models", "/model_configs", "/rate_limit", "/experiences/claude_web"].includes(suffix))
    return { kind: "bootstrap", org: org[1].toLowerCase() };
  if (suffix === "/chat_conversations") {
    if (m === "GET") return { kind: "list", org: org[1].toLowerCase() };
    if (m === "POST") return { kind: "create", org: org[1].toLowerCase() };
  }
  const chat = suffix.match(new RegExp(`^/chat_conversations/(${UUID})(/.*)?$`, "i"));
  if (!chat) return null;
  const action = chat[2] ?? "";
    if (m === "POST" && action === "/tool_approval")
      return { kind: "tool_approval", org: org[1].toLowerCase(), conversation: chat[1].toLowerCase() };
  if (
    (m === "GET" && ["","/serving","/composer_notices"].includes(action)) ||
    (m === "POST" && ["/completion", "/retry_completion", "/stop", "/title"].includes(action)) ||
    (m === "PUT" && action === "")
  ) {
    return { kind: "conversation", org: org[1].toLowerCase(), conversation: chat[1].toLowerCase() };
  }
  return null;
}
export function claudeCookieHeader(state: ClaudeSessionState, pathname = "/") {
  return state.cookies
    .filter((c) => {
      const d = c.domain.toLowerCase().replace(/^\./, "");
      const path = c.path || "/";
      return (
        d === "claude.ai" &&
        (!c.expires || c.expires < 0 || c.expires * 1000 > Date.now()) &&
        (pathname === path ||
          (pathname.startsWith(path) && (path.endsWith("/") || pathname[path.length] === "/")))
      );
    })
    .sort((a, b) => b.path.length - a.path.length)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}
export function rewriteClaudeBody(text: string, origin: string) {
  const assetBase = origin + CLAUDE_ASSET_PREFIX.slice(0, -1);
  return text
    .replace(/(?:https?:)?\/\/assets-proxy\.anthropic\.com(?=[/"\x27\s?#]|$)/gi, assetBase)
    .replace(/https:\\\/\\\/assets-proxy\.anthropic\.com(?=\\\/|["\x27\s?#]|$)/gi, assetBase.replaceAll("/", "\\/"))
    .replace(/https:\/\/(?:www\.)?claude\.ai(?=[/"'\s?#]|$)/gi, origin)
    .replace(
      /https:\\\/\\\/(?:www\.)?claude\.ai(?=\\\/|["'\s?#]|$)/gi,
      origin.replaceAll("/", "\\/"),
    );
}
export const CLAUDE_NEW_CHAT_PATH = "/new";

export function isClaudeCodeLanding(pathname: string): boolean {
  return pathname === "/code" || pathname === "/code/";
}

export function claudeChatNavigationScript() {
  return `<script>(() => {
    const isCodeLanding = (path) => (${isClaudeCodeLanding.toString()})(path);
    const newChat = ${JSON.stringify(CLAUDE_NEW_CHAT_PATH)};
    function goesToCode(value) {
      if (value == null) return false;
      try {
        const url = new URL(value, location.href);
        return url.origin === location.origin && isCodeLanding(url.pathname);
      } catch { return false; }
    }
    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element && event.target.closest("a[href]");
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey ||
          event.ctrlKey || event.shiftKey || event.altKey ||
          (link.target && link.target !== "_self") || !goesToCode(link.href)) return;
      event.preventDefault();
      event.stopPropagation();
      location.assign(newChat);
    }, true);
    for (const method of ["pushState", "replaceState"]) {
      const original = history[method];
      history[method] = function (state, title, url) {
        if (goesToCode(url)) {
          if (method === "replaceState") location.replace(newChat);
          else location.assign(newChat);
          return;
        }
        return original.apply(this, arguments);
      };
    }
    addEventListener("popstate", () => {
      if (isCodeLanding(location.pathname)) location.replace(newChat);
    });
  })();</script>`;
}

export function claudeBootstrapScript() {
  return `<script>(() => {
    const assetOrigin = ${JSON.stringify(CLAUDE_ASSET_ORIGIN)};
    const assetPrefix = ${JSON.stringify(CLAUDE_ASSET_PREFIX)};
    function map(input) {
      const url = new URL(String(input), location.href);
      if (url.origin === assetOrigin) return location.origin + assetPrefix + url.pathname.slice(1);
      if (url.origin === "https://claude.ai" || url.origin === "https://www.claude.ai")
        return location.origin + url.pathname + url.search + url.hash;
      return input;
    }
    const fetch = window.fetch;
    window.fetch = function(input, options) {
      if (typeof input === "string" || input instanceof URL) input = map(input);
      else if (input && input.url) {
        const url = map(input.url);
        if (url !== input.url) input = new Request(url, input);
      }
      return fetch.call(this, input, options);
    };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      arguments[1] = map(url);
      return open.apply(this, arguments);
    };
    const Socket = window.WebSocket;
    if (Socket) window.WebSocket = class extends Socket {
      constructor(input, protocols) {
        const url = new URL(String(input), location.href);
        if ((url.hostname === "claude.ai" || url.hostname === "www.claude.ai") &&
            (url.protocol === "wss:" || url.protocol === "https:") && !url.port)
          input = "wss://" + location.host + url.pathname + url.search;
        super(input, protocols);
      }
    };
  })();</script>`;
}
export function claudeResponseContainsSecret(text: string, state: ClaudeSessionState) {
  return state.cookies.some(
    (c) =>
      c.value.length >= 8 && (text.includes(c.value) || text.includes(encodeURIComponent(c.value))),
  );
}
export function filterClaudeConversationList(payload: unknown, ids: Set<string>): unknown {
  if (!Array.isArray(payload)) throw new Error("Unrecognised Claude conversation list shape");
  return payload.filter(
    (row) =>
      row &&
      typeof row === "object" &&
      typeof row.uuid === "string" &&
      ids.has(row.uuid.toLowerCase()),
  );
}
