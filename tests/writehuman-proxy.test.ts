import {
  buildPlaceholderSession, placeholderCookieName, injectWriteHumanGuard, cookieHeaderFromJar, isBlockedWriteHumanPath, jarFromVault, mergeSetCookies,
  redactWriteHumanJson, rewriteWriteHumanBody, vaultFromJar,
} from "../src/lib/writehuman-proxy-core";
let failed = 0;
const ok = (c: boolean, m: string) => { if (!c) { failed++; console.error("  x", m); } };
for (const p of ["/history", "/myaccount", "/api/stripe/create-checkout", "/api/auth/logout", "/login", "/api/admin/impersonate"]) ok(isBlockedWriteHumanPath(p), `blocks ${p}`);
for (const p of ["/", "/api/humanize", "/api/humanize/prepare", "/ai-detector", "/_next/static/a.js"]) ok(!isBlockedWriteHumanPath(p), `allows ${p}`);
const jar = jarFromVault(JSON.stringify([{ name: "a", value: "1", domain: ".writehuman.ai" }, { name: "x", value: "9", domain: "evil.com" }]));
ok(jar.length === 1 && cookieHeaderFromJar(jar) === "a=1", "jar keeps only writehuman cookies");
let m = mergeSetCookies(jar, ["a=2; Path=/; HttpOnly", "b=3; Path=/"]);
ok(m.changed && cookieHeaderFromJar(m.jar) === "a=2; b=3", "renewal updates and adds");
m = mergeSetCookies(m.jar, ["a=; Max-Age=0; Path=/"]);
ok(cookieHeaderFromJar(m.jar) === "b=3", "deletion removes");
ok(!mergeSetCookies(m.jar, ["b=3"]).changed, "same value is no change");
ok(jarFromVault(vaultFromJar(m.jar))[0].value === "3", "vault roundtrip");
ok(rewriteWriteHumanBody('<a href="https://writehuman.ai/x">', "https://w.example.com") === '<a href="https://w.example.com/x">', "rewrites links");
ok(rewriteWriteHumanBody('if(location.hostname!=="writehuman.ai")x()', "https://w.example.com") === 'if(location.hostname!=="w.example.com")x()', "rewrites quoted host check");
const r = redactWriteHumanJson({ data: { user: { email: "me@a.com" }, access_token: "T", s: { refresh_token: "R" } } }) as any;
ok(!JSON.stringify(r).includes("me@a.com") && !("access_token" in r.data) && !("refresh_token" in r.data.s), "redacts tokens and email");
ok(injectWriteHumanGuard("<html><head><title>x</title></head>").startsWith("<html><head><script>"), "guard injected first in head");
ok(cookieHeaderFromJar(mergeSetCookies(jarFromVault(JSON.stringify({a:"1"})), ["a=; Max-Age=0"], Date.now(), true).jar) === "a=1", "keepOnDelete keeps the login");
const ph = buildPlaceholderSession({ id: "u1", created_at: "2026-01-01", email: "x@y.com" });
const phJson = JSON.parse(Buffer.from(ph.slice(7), "base64url").toString());
ok(ph.startsWith("base64-") && phJson.user.id === "u1" && phJson.refresh_token === "placeholder" && phJson.expires_at > Date.now() / 1000 + 86400, "placeholder session shape");
ok(!ph.includes("x@y.com") && !Buffer.from(ph.slice(7), "base64url").toString().includes("x@y.com"), "placeholder hides the real email");
ok(placeholderCookieName([{ name: "sb-abc-auth-token.0", value: "x" }]) === "sb-abc-auth-token", "cookie name from vault");
if (failed) process.exit(1);
console.log("writehuman-proxy tests passed");
