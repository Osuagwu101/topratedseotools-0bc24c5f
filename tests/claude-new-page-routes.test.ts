import {strict as assert} from "node:assert";
import {claudeRoutePolicy} from "../src/lib/claude-proxy-policy";
import {claudeBrowserRoutePolicy} from "../src/lib/claude-browser-route-policy";
import {sanitizeClaudeAccountProfile} from "../src/lib/claude-writer-policy";
const ORG="893c6d22-416e-4bc7-9b17-61bf708e94fa";
// Claude's 9 Dec 2026 web app needs these two lookups before it draws the chat area.
assert.deepEqual(claudeRoutePolicy("GET","/api/account_profile"),{kind:"bootstrap"});
assert.deepEqual(claudeRoutePolicy("GET",`/api/organizations/${ORG}/experiences/claude_web`),{kind:"bootstrap",org:ORG});
assert.deepEqual(claudeBrowserRoutePolicy("GET","/edge-api/account_profile"),{kind:"bootstrap"});
// Read-only: no writes to either route.
for(const m of ["POST","PUT","PATCH","DELETE"]){assert.equal(claudeRoutePolicy(m,"/api/account_profile"),null,m);assert.equal(claudeRoutePolicy(m,`/api/organizations/${ORG}/experiences/claude_web`),null,m);}
// Everything else the new page asks for stays refused (fail closed).
for(const p of ["/api/organizations/discoverable",`/api/claude_code/organizations/${ORG}/user_settings`,"/v1/code/channels","/v1/code/sessions","/v1/code/triggers",`/api/organizations/${ORG}/activation/cowork/tasks`,`/api/organizations/${ORG}/projects`,`/api/organizations/${ORG}/experiences/other`,"/api/account_profile/extra","/api/account_profile/../account"])assert.equal(claudeRoutePolicy("GET",p),null,p);
// The shared account's email and phone never reach writers; other fields are kept.
const out=sanitizeClaudeAccountProfile({uuid:"u",full_name:"Shared",email_address:"owner@example.com",email:"owner@example.com",phone_number:"+234",verified_phone_number:"+234",settings:{notification_email:"owner@example.com",theme:"dark"},memberships:[{email:"x@y.z",role:"user"}],flag:true});
assert.equal(out.email_address,"");assert.equal(out.email,"");assert.equal(out.phone_number,"");assert.equal(out.verified_phone_number,"");
assert.equal(out.settings.notification_email,"");assert.equal(out.settings.theme,"dark");assert.equal(out.memberships[0].email,"");assert.equal(out.memberships[0].role,"user");
assert.equal(out.uuid,"u");assert.equal(out.flag,true);assert(!JSON.stringify(out).includes("owner@example.com"));
console.log("Claude new-page route and profile checks passed.");

const { runInNewContext } = await import("node:vm");
const { claudeChatNavigationScript, isClaudeCodeLanding } = await import("../src/lib/claude-proxy-policy");
const navigations: string[] = [];
const history = {
  pushState(_state: unknown, _title: string, url: string) { navigations.push("push:" + url); },
  replaceState(_state: unknown, _title: string, url: string) { navigations.push("replace-state:" + url); },
};
runInNewContext(claudeChatNavigationScript().replace(/^<script>|<\/script>$/g, ""), {
  history, URL, addEventListener() {}, document: { addEventListener() {} },
  location: {
    origin: "https://claude.topratedseotools.com",
    href: "https://claude.topratedseotools.com/new",
    assign(path: string) { navigations.push("assign:" + path); },
    replace(path: string) { navigations.push("replace:" + path); },
  },
});
assert(isClaudeCodeLanding("/code"));
assert(isClaudeCodeLanding("/code/"));
assert(!isClaudeCodeLanding("/code/sessions"));
assert.equal(claudeRoutePolicy("GET", "/code"), null, "Code is never proxied upstream");
history.pushState(null, "", "/code?from=header");
history.replaceState(null, "", "/code/");
history.pushState(null, "", "/new");
history.pushState(null, "", "/chat/" + ORG);
assert.deepEqual(navigations, ["assign:/new", "replace:/new", "push:/new", "push:/chat/" + ORG]);
