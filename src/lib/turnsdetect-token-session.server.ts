import { hkdfSync } from "node:crypto";
import { decryptOriginalitySession, encryptOriginalitySession } from "@/lib/turnitin-originality-session.server";

const accountUrl = "https://turnsdetect.com/auth/me";

export function turnsDetectAuthHeaders(token: string) {
  return { Cookie: `vt_session=${token}` };
}

export function normalizeTurnsDetectSession(raw: string) {
  const token = raw.trim().replace(/^cookie:\s*/i, "").replace(/^authorization:\s*/i, "").replace(/^bearer\s+/i, "").replace(/^vt_session=/i, "").replace(/;.*$/s, "").replace(/^["']|["']$/g, "").trim();
  if (!/^[A-Za-z0-9._~+/-]{16,4096}={0,2}$/.test(token)) {
    throw new Error("Paste the TurnsDetect vt_session cookie value.");
  }
  return token;
}

function vaultKey() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceKey) throw new Error("TurnsDetect session encryption is unavailable.");
  return Buffer.from(hkdfSync("sha256", serviceKey, "topratedseotools", "turnsdetect-session:v1", 32)).toString("base64");
}

export function encryptTurnsDetectSession(token: string) {
  return encryptOriginalitySession(token, vaultKey());
}

export function decryptTurnsDetectSession(payload: string) {
  return decryptOriginalitySession(payload, vaultKey());
}

export async function verifyTurnsDetectSession(token: string) {
  const requestAccount = () => fetch(accountUrl, {
    headers: { Accept: "application/json", ...turnsDetectAuthHeaders(token) },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  }).catch((error: unknown) => {
    const cause = error instanceof Error ? error.cause : null;
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
    console.warn("TurnsDetect session verification request failed", {
      name: error instanceof DOMException ? error.name : "NetworkError",
      code: typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : null,
    });
    return null;
  });
  let response = await requestAccount();
  if (!response || [500, 502, 503, 504].includes(response.status)) {
    await response?.body?.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 250));
    response = await requestAccount();
  }
  if (!response) throw new Error("Could not reach TurnsDetect to verify the session.");
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new Error("TurnsDetect rejected the session. Sign in again and copy the current vt_session cookie value.");
  }
  if (!response.ok) {
    console.warn("TurnsDetect session verification returned an unexpected HTTP status", response.status);
    await response.body?.cancel();
    throw new Error("TurnsDetect could not verify the session right now.");
  }
  const account = await response.json().catch(() => null);
  const credits = account?.ai_plag_credits ?? account?.credits;
  const aiPlagCredits = typeof credits === "number" || (typeof credits === "string" && /^\d+$/.test(credits))
    ? Number(credits)
    : NaN;
  if (!Number.isSafeInteger(aiPlagCredits) || aiPlagCredits < 0) {
    throw new Error("TurnsDetect did not return a valid AI+PLAG balance.");
  }
  const similarity = account?.similarity_credits;
  const similarityCredits = typeof similarity === "number" || (typeof similarity === "string" && /^\d+$/.test(similarity))
    ? Number(similarity)
    : null;
  return {
    aiPlagCredits,
    similarityCredits: similarityCredits != null && Number.isSafeInteger(similarityCredits) && similarityCredits >= 0
      ? similarityCredits
      : null,
  };
}
