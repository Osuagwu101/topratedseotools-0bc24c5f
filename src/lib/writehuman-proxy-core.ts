/* Pure helpers for the WriteHuman proxy (no database, no network). */

export const WRITEHUMAN_HOST = "writehuman.ai";
export const WRITEHUMAN_ORIGIN = `https://${WRITEHUMAN_HOST}`;

export type JarCookie = { name: string; value: string };

/** Pages and APIs writers must never reach through the shared account. */
const BLOCKED_PATHS: RegExp[] = [
  /^\/history(?:\/|$)/i,
  /^\/myaccount(?:\/|$)/i,
  /^\/account(?:\/|$)/i,
  /^\/api\/account(?:\/|$)/i,
  /^\/api\/stripe(?:\/|$)/i,
  /^\/api\/admin(?:\/|$)/i,
  /^\/api\/retention(?:\/|$)/i,
  /^\/api\/join(?:\/|$)/i,
  /^\/api\/auth\/(?:login|signup|logout|bubble-migrate)(?:\/|$)/i,
  /^\/(?:login|signin|sign-in|signup|sign-up|logout|signout|register|reset-password|forgot-password)(?:\/|$)/i,
  /^\/auth(?:\/|$)/i,
  /^\/(?:billing|pricing|checkout|subscription|settings|api-keys|api\/keys)(?:\/|$)/i,
];

export function isBlockedWriteHumanPath(pathname: string) {
  return BLOCKED_PATHS.some((re) => re.test(pathname));
}

/** WriteHuman sending the writer to a sign-in page means the saved login stopped working. */
export function isWriteHumanSignInPath(pathname: string) {
  return /^\/(?:login|signin|sign-in|signup|sign-up|auth(?:\/|$))/i.test(pathname);
}

export function writeHumanLoginIsExpiredResponse(status: number, pathname: string) {
  return status === 401 && /^\/api\/(?:me|auth\/session)(?:\/|$)/i.test(pathname);
}

/** Vault format -> cookie jar. Accepts an array, {cookies:[...]}, or a {name:value} map. */
export function jarFromVault(raw: string): JarCookie[] {
  const parsed: unknown = JSON.parse(raw);
  const root = parsed as { cookies?: unknown } | null;
  const out = new Map<string, string>();
  const source = Array.isArray(parsed) ? parsed : Array.isArray(root?.cookies) ? (root!.cookies as unknown[]) : null;
  if (source) {
    for (const c of source) {
      const o = c as { name?: unknown; value?: unknown; domain?: unknown };
      if (!o || typeof o.name !== "string" || typeof o.value !== "string") continue;
      if (typeof o.domain === "string") {
        const d = o.domain.replace(/^\./, "").toLowerCase();
        if (d !== WRITEHUMAN_HOST && !d.endsWith("." + WRITEHUMAN_HOST)) continue;
      }
      out.set(o.name, o.value);
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === "string") out.set(k, v);
  }
  return [...out].map(([name, value]) => ({ name, value }));
}

export function vaultFromJar(jar: JarCookie[]): string {
  return JSON.stringify(jar.map((c) => ({ name: c.name, value: c.value, domain: WRITEHUMAN_HOST, path: "/" })));
}

export function cookieHeaderFromJar(jar: JarCookie[]) {
  return jar.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** Applies upstream Set-Cookie headers to the jar. Returns the new jar and whether it changed. */
export function mergeSetCookies(jar: JarCookie[], setCookies: string[], now = Date.now(), keepOnDelete = false) {
  const map = new Map(jar.map((c) => [c.name, c.value] as const));
  let changed = false;
  for (const line of setCookies) {
    const parts = line.split(";");
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    const value = parts[0].slice(eq + 1).trim();
    let remove = value === "";
    for (const attr of parts.slice(1)) {
      const [k, ...rest] = attr.split("=");
      const key = k.trim().toLowerCase();
      const val = rest.join("=").trim();
      if (key === "max-age" && Number(val) <= 0) remove = true;
      if (key === "expires") {
        const t = Date.parse(val);
        if (Number.isFinite(t) && t <= now) remove = true;
      }
    }
    if (remove) {
      // A failed renewal makes WriteHuman clear the login cookies; never save that over a working login.
      if (!keepOnDelete && map.delete(name)) changed = true;
    } else if (map.get(name) !== value) {
      map.set(name, value);
      changed = true;
    }
  }
  return { jar: [...map].map(([name, value]) => ({ name, value })), changed };
}

/** Makes the page talk to the proxy host instead of writehuman.ai. */
export function rewriteWriteHumanBody(text: string, publicOrigin: string) {
  const host = new URL(publicOrigin).host;
  return text
    .replace(/https:\/\/(?:www\.)?writehuman\.ai/gi, publicOrigin)
    .replace(/https:\\\/\\\/(?:www\.)?writehuman\.ai/gi, publicOrigin.replace(/\//g, "\\/"))
    .replace(/\/\/(?:www\.)?writehuman\.ai(?![A-Za-z0-9.-])/gi, `//${host}`)
    // Quoted bare host, e.g. a script checking location.hostname against "writehuman.ai".
    .replace(/(["'`])(?:www\.)?writehuman\.ai\1/gi, (_m, q: string) => `${q}${host}${q}`);
}

const SECRET_KEYS = /^(?:access_token|refresh_token|provider_token|provider_refresh_token|token|jwt|id_token)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Takes login tokens and the shared account's email out of JSON the writer's browser receives. */
export function redactWriteHumanJson(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => redactWriteHumanJson(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.test(k)) continue;
      out[k] = redactWriteHumanJson(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return value.replace(EMAIL, "account@topratedseotools.com");
  return value;
}

export function shouldRedactJson(pathname: string) {
  return /^\/api\/(?:me|auth\/session|auth\/heartbeat)(?:\/|$)/i.test(pathname);
}

/**
 * Stops the page from navigating the writer to the public writehuman.ai site.
 * A different path is re-opened on the proxy host; the same path is ignored.
 */
export const WRITEHUMAN_NAV_GUARD = `<script>(function(){function bad(u){try{var x=new URL(u,location.href);return /^(?:www\\.)?writehuman\\.ai$/i.test(x.hostname)?x:null}catch(e){return null}}if(window.navigation&&navigation.addEventListener){navigation.addEventListener("navigate",function(e){var x=bad(e.destination&&e.destination.url);if(!x||!e.cancelable)return;e.preventDefault();if(x.pathname+x.search!==location.pathname+location.search){location.replace(location.origin+x.pathname+x.search+x.hash)}})}})();</script>`;

export function injectWriteHumanGuard(html: string) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + WRITEHUMAN_NAV_GUARD);
  return WRITEHUMAN_NAV_GUARD + html;
}

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Cookie name the WriteHuman page reads, taken from the saved login (falls back to the known one). */
export function placeholderCookieName(jar: JarCookie[]) {
  const hit = jar.map((c) => c.name.match(/^(sb-.+-auth-token)(?:\.\d+)?$/)).find(Boolean);
  return hit ? hit[1] : "sb-hicfsbrfkzsxbwayibfm-auth-token";
}

/**
 * A look-alike login for the writer's browser so the WriteHuman page shows the signed-in
 * state. It holds no real token: the proxy never forwards it and uses the saved login instead.
 */
export function buildPlaceholderSession(user: { id?: unknown; created_at?: unknown; email?: unknown }, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const exp = iat + 86400 * 300;
  const id = String(user.id ?? "");
  // Never put the shared account's real email in the writer's browser.
  const email = "account@topratedseotools.com";
  const jwt = [b64url({ alg: "HS256", typ: "JWT" }), b64url({ sub: id, role: "authenticated", aud: "authenticated", exp, iat, email }), b64url("placeholder")].join(".");
  const session = {
    access_token: jwt, token_type: "bearer", expires_in: 86400 * 300, expires_at: exp, refresh_token: "placeholder",
    user: { id, aud: "authenticated", role: "authenticated", email, app_metadata: { provider: "email" }, user_metadata: {}, created_at: user.created_at ?? null },
  };
  return "base64-" + b64url(session);
}
