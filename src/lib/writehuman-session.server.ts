import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const purpose = "topratedseotools:writehuman:session-json:v1";

export function encryptWriteHumanSession(value: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Enter valid session JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || !Object.keys(parsed).length) {
    throw new Error("Enter a non-empty session JSON object or array.");
  }
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("WriteHuman session encryption is unavailable.");
  const key = Buffer.from(hkdfSync("sha256", secret, "topratedseotools", purpose, 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    alg: "A256GCM",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ct: ciphertext.toString("base64"),
  });
}

function sessionKey() {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("WriteHuman session encryption is unavailable.");
  return Buffer.from(hkdfSync("sha256", secret, "topratedseotools", purpose, 32));
}

export function decryptWriteHumanSession(payload: string): string {
  const p = JSON.parse(payload) as { iv: string; tag: string; ct: string };
  const decipher = createDecipheriv("aes-256-gcm", sessionKey(), Buffer.from(p.iv, "base64"));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(Buffer.from(p.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(p.ct, "base64")), decipher.final()]).toString("utf8");
}

const WRITEHUMAN_ORIGIN = "https://writehuman.ai";
const COOKIE_NAME = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;
const COOKIE_VALUE = /^[^\x00-\x1f\x7f;,\s"\\]*$/;

/**
 * Accepts a cookie export (array of cookies, or {cookies:[...]}) or a plain
 * {name: value} map, and returns the Cookie header for writehuman.ai.
 */
export function parseWriteHumanCookies(value: string): { header: string; used: number; skipped: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Enter valid session JSON.");
  }
  const root = parsed as { cookies?: unknown } | null;
  const list: Array<{ name: string; value: string }> = [];
  let skipped = 0;
  const add = (name: unknown, val: unknown, domain?: unknown) => {
    if (typeof name !== "string" || typeof val !== "string") return;
    if (typeof domain === "string") {
      const d = domain.replace(/^\./, "").toLowerCase();
      if (d !== "writehuman.ai" && !d.endsWith(".writehuman.ai")) return;
    }
    if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(val)) {
      skipped++;
      return;
    }
    list.push({ name, value: val });
  };
  const source = Array.isArray(parsed) ? parsed : Array.isArray(root?.cookies) ? (root!.cookies as unknown[]) : null;
  if (source) {
    for (const c of source) {
      const o = c as { name?: unknown; value?: unknown; domain?: unknown };
      if (o && typeof o === "object") add(o.name, o.value, o.domain);
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) add(k, v);
  }
  if (!list.length) throw new Error("The session has no usable writehuman.ai cookies.");
  return { header: list.map((c) => `${c.name}=${c.value}`).join("; "), used: list.length, skipped };
}

export function buildWriteHumanCookieHeader(value: string): string {
  return parseWriteHumanCookies(value).header;
}

/** When the access pass inside the saved Supabase cookies expires (never returns any secret). */
export function writeHumanPassExpiry(value: string, now = Date.now()): { expiresAt: Date; expired: boolean } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    const root = parsed as { cookies?: unknown } | null;
    const source = Array.isArray(parsed) ? parsed : Array.isArray(root?.cookies) ? (root!.cookies as unknown[]) : null;
    const pairs: Array<[string, string]> = source
      ? source.map((c) => c as { name?: unknown; value?: unknown }).filter((c) => typeof c?.name === "string" && typeof c?.value === "string").map((c) => [c.name as string, c.value as string])
      : Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string") as Array<[string, string]>;
    const chunks = pairs.filter(([n]) => /^sb-.*-auth-token(\.\d+)?$/.test(n)).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    if (!chunks.length) return null;
    let v = decodeURIComponent(chunks.map(([, val]) => val).join(""));
    if (v.startsWith("base64-")) v = Buffer.from(v.slice(7).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const exp = JSON.parse(v)?.expires_at;
    if (typeof exp !== "number") return null;
    const expiresAt = new Date(exp * 1000);
    return { expiresAt, expired: expiresAt.getTime() <= now };
  } catch {
    return null;
  }
}

export type WriteHumanVerification =
  | { ok: true }
  | { ok: false; reason: "expired" | "blocked" | "unreachable" | "invalid"; message: string };

/** Asks WriteHuman who this login belongs to. Secret values are never returned or logged. */
export async function verifyWriteHumanSession(
  value: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WriteHumanVerification> {
  let cookie: string;
  let detail: string;
  try {
    const parsed = parseWriteHumanCookies(value);
    cookie = parsed.header;
    detail = `${parsed.used} cookie${parsed.used === 1 ? "" : "s"} sent${parsed.skipped ? `, ${parsed.skipped} skipped (unsendable characters)` : ""}`;
  } catch (error) {
    return { ok: false, reason: "invalid", message: error instanceof Error ? error.message : "Invalid session." };
  }
  const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const variants: Array<Record<string, string>> = [
    { Cookie: cookie, Accept: "application/json", "User-Agent": ua },
    {
      Cookie: cookie,
      Accept: "*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": ua,
      Origin: WRITEHUMAN_ORIGIN,
      Referer: `${WRITEHUMAN_ORIGIN}/`,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
    },
  ];
  let response: Response | null = null;
  type MeBody = { data?: { user?: { id?: unknown } } | null } | null;
  let body = null as MeBody;
  const statuses: number[] = [];
  for (const headers of variants) {
    let r: Response;
    try {
      r = await fetchImpl(`${WRITEHUMAN_ORIGIN}/api/me`, { headers, redirect: "manual", signal: AbortSignal.timeout(15000) });
    } catch {
      return { ok: false, reason: "unreachable", message: "Could not reach WriteHuman to verify the session. Try again." };
    }
    statuses.push(r.status);
    let bd: MeBody = null;
    try {
      bd = r.ok ? await r.json() : null;
    } catch {
      bd = null;
    }
    if (r.ok && typeof bd?.data?.user?.id === "string" && bd.data.user.id) return { ok: true };
    if (!response) {
      response = r;
      body = bd;
    }
  }
  if (!response) return { ok: false, reason: "unreachable", message: "Could not reach WriteHuman to verify the session. Try again." };
  const pass = writeHumanPassExpiry(value);
  detail += `; answered ${statuses.join(" then ")}${pass ? (pass.expired ? `; the login pass in this paste EXPIRED at ${pass.expiresAt.toISOString().slice(11, 16)} UTC` : `; login pass valid until ${pass.expiresAt.toISOString().slice(11, 16)} UTC`) : ""}`;
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (response.status === 403 && !type.includes("json")) {
    return { ok: false, reason: "blocked", message: `WriteHuman blocked the check from our server (${detail}). The login itself may be fine.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: "expired", message: `WriteHuman rejected this login (${detail}). It has expired or is incomplete. Sign in to WriteHuman again and save a fresh session.` };
  }
  if (response.ok && typeof body?.data?.user?.id === "string" && body.data.user.id) return { ok: true };
  if (response.ok || (response.status >= 300 && response.status < 400)) {
    return { ok: false, reason: "expired", message: `WriteHuman did not recognise this login (${detail}). Sign in to WriteHuman again and save a fresh session.` };
  }
  return { ok: false, reason: "unreachable", message: `WriteHuman answered with an error (${detail}). Try again.` };
}
