import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Public Firebase web configuration published by app.jenni.ai. This is not a server credential.
export const JENNI_FIREBASE_API_KEY = "AIzaSyDGGtpyhELSknE8ZOAsqozPYrDHp0li6Q4";
export const JENNI_FIREBASE_PROJECT = "speare";
const purpose = "topratedseotools:jenni:session:v1";
export type JenniSession = {
  version: 1; uid: string; idToken: string; refreshToken: string | null; expiresAt: number;
  cookies: Array<{ name: string; value: string; domain: string; path: string }>;
};
const record = (v: unknown): Record<string, any> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : {};
const token = (v: unknown) => typeof v === "string" && v.length > 10 && v.length < 16000 && !/[\r\n\s;]/.test(v) ? v : null;
function jwtClaims(value: string) {
  try { return record(JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"))); }
  catch { throw new Error("The Jenni login token is invalid."); }
}
function assertProject(value: string) {
  const claims = jwtClaims(value);
  if (claims.aud !== JENNI_FIREBASE_PROJECT || claims.iss !== `https://securetoken.google.com/${JENNI_FIREBASE_PROJECT}` || typeof claims.sub !== "string" || !claims.sub || typeof claims.exp !== "number") {
    throw new Error("This is not a Jenni AI login token.");
  }
  return claims;
}
/** Accept Jenni cookie exports or a serialized Firebase currentUser; credentials never leave the server. */
export function parseJenniSession(raw: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Enter valid Jenni session JSON."); }
  const root = record(parsed);
  const storage = record(record(root.session_tokens).storage ?? root.storage);
  const local = record(storage.localStorage ?? root.localStorage);
  let user = record(root.firebaseUser ?? root.currentUser ?? root.user);
  if (!Object.keys(user).length && root.stsTokenManager) user = root;
  for (const [key, value] of Object.entries(local)) {
    if (!key.startsWith(`firebase:authUser:${JENNI_FIREBASE_API_KEY}:`)) continue;
    try { user = record(typeof value === "string" ? JSON.parse(value) : value); } catch { /* use explicit tokens or cookies */ }
  }
  const manager = record(user.stsTokenManager);
  const source = Array.isArray(parsed) ? parsed : root.authenticated_cookies ?? root.cookies;
  const cookies: JenniSession["cookies"] = [];
  if (Array.isArray(source)) {
    for (const item of source) {
      const c = record(item); const domain = typeof c.domain === "string" ? c.domain.replace(/^\./, "").toLowerCase() : "app.jenni.ai";
      if (domain !== "jenni.ai" && domain !== "app.jenni.ai") continue;
      if (typeof c.name !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(c.name) || typeof c.value !== "string" || c.value.length > 16000 || /[\x00-\x20\x7f;,"\\]/.test(c.value)) continue;
      if (!/^(?:auth-token|refresh-token|__session|session|jenni[-_].+)$/i.test(c.name)) continue;
      cookies.push({name:c.name,value:c.value,domain,path:"/"});
    }
  }
  const cookie = (name: string) => { const v = [...cookies].sort((a,b)=>Number(b.domain==="app.jenni.ai")-Number(a.domain==="app.jenni.ai")).find(c=>c.name===name)?.value; try { return v ? decodeURIComponent(v) : undefined; } catch { return undefined; } };
  const idToken = token(root.idToken ?? root.id_token ?? root.accessToken ?? manager.accessToken ?? cookie("auth-token"));
  const refreshToken = token(root.refreshToken ?? root.refresh_token ?? manager.refreshToken ?? cookie("refresh-token"));
  if (!idToken && !refreshToken) throw new Error("The export has no Jenni auth-token, refresh-token or Firebase currentUser. Sign in to Jenni and export that browser session.");
  if (idToken) assertProject(idToken);
  return {idToken,refreshToken,cookies};
}
async function firebaseJson(path: "lookup" | "refresh", body: Record<string, string>, fetchImpl: typeof fetch) {
  const lookup = path === "lookup";
  const url = lookup
    ? `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${JENNI_FIREBASE_API_KEY}`
    : `https://securetoken.googleapis.com/v1/token?key=${JENNI_FIREBASE_API_KEY}`;
  const response = await fetchImpl(url, {
    method:"POST", redirect:"manual", signal:AbortSignal.timeout(15000),
    headers:{"Content-Type":lookup ? "application/json" : "application/x-www-form-urlencoded"},
    body:lookup ? JSON.stringify(body) : new URLSearchParams(body).toString(),
  });
  let data: any = null;
  try { data = await response.json(); } catch { /* fail closed */ }
  if (!response.ok || !data || typeof data !== "object") throw new Error(response.status === 400 || response.status === 401 || response.status === 403 ? "Jenni rejected this login. Sign in again and save a fresh session." : "Could not reach Jenni's authentication service. Try again later.");
  return data;
}
export async function verifyAndNormalizeJenniSession(raw: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<JenniSession> {
  const parsed = parseJenniSession(raw);
  let idToken = parsed.idToken, refreshToken = parsed.refreshToken;
  if (!idToken || assertProject(idToken).exp * 1000 <= now + 60000) {
    if (!refreshToken) throw new Error("The Jenni token has expired and this export has no refresh-token. Save a fresh browser session.");
    const refreshed = await firebaseJson("refresh", {grant_type:"refresh_token",refresh_token:refreshToken}, fetchImpl);
    idToken = token(refreshed.id_token); refreshToken = token(refreshed.refresh_token) ?? refreshToken;
    if (!idToken) throw new Error("Jenni did not return a valid renewed login.");
  }
  const claims = assertProject(idToken);
  if(claims.exp * 1000 <= now)throw new Error("Jenni returned an expired login. Save a fresh session.");
  const data = await firebaseJson("lookup", {idToken}, fetchImpl);
  const users = Array.isArray(data.users) ? data.users : [];
  if (users.length !== 1 || users[0]?.localId !== claims.sub || users[0]?.disabled === true || users[0]?.emailVerified !== true) throw new Error("Jenni did not verify this account. Complete Jenni's email verification and sign in again.");
  const cookies = parsed.cookies.filter(c=>c.name!=="auth-token"&&c.name!=="refresh-token");
  cookies.push({name:"auth-token",value:idToken,domain:"app.jenni.ai",path:"/"});
  if (refreshToken) cookies.push({name:"refresh-token",value:refreshToken,domain:"app.jenni.ai",path:"/"});
  // Establish the first-party session used by Jenni's server-rendered workspace.
  const app=await fetchImpl("https://app.jenni.ai/api/auth/session",{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),
    headers:{"Content-Type":"application/json",Origin:"https://app.jenni.ai",Referer:"https://app.jenni.ai/"},body:JSON.stringify({idToken}),
  });
  if(!app.ok)throw new Error("Jenni authenticated the token but did not accept its workspace session. Sign in again and save a fresh export.");
  for(const line of app.headers.getSetCookie()){
    const pair=line.split(";",1)[0],i=pair.indexOf("=");if(i<1)continue;
    const name=pair.slice(0,i),value=pair.slice(i+1);
    if(!/^(?:auth-token|refresh-token|__session|session|jenni[-_].+)$/i.test(name)||!value||/[\x00-\x20\x7f;,"\\]/.test(value))continue;
    const prior=cookies.findIndex(c=>c.name===name);if(prior>=0)cookies.splice(prior,1);
    cookies.push({name,value,domain:"app.jenni.ai",path:"/"});
  }
  return {version:1,uid:claims.sub,idToken,refreshToken,expiresAt:claims.exp*1000,cookies};
}
function key() {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Jenni session encryption is unavailable.");
  return Buffer.from(hkdfSync("sha256",secret,"topratedseotools",purpose,32));
}
export function encryptJenniSession(value: JenniSession) {
  const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",key(),iv);cipher.setAAD(Buffer.from(purpose));
  const bytes=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
  return JSON.stringify({v:1,alg:"A256GCM",iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ct:bytes.toString("base64")});
}
export function decryptJenniSession(raw: string): JenniSession {
  try {
    const p=JSON.parse(raw);if(p.v!==1||p.alg!=="A256GCM")throw Error();
    const decipher=createDecipheriv("aes-256-gcm",key(),Buffer.from(p.iv,"base64"));decipher.setAAD(Buffer.from(purpose));decipher.setAuthTag(Buffer.from(p.tag,"base64"));
    const value=JSON.parse(Buffer.concat([decipher.update(Buffer.from(p.ct,"base64")),decipher.final()]).toString("utf8"));
    if(value.version!==1||typeof value.uid!=="string"||typeof value.idToken!=="string")throw Error();
    assertProject(value.idToken);return value;
  }catch{throw new Error("The saved Jenni session could not be read. Save a fresh session.");}
}
