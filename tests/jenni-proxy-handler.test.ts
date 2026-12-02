import {strict as assert} from "node:assert";
import {mock} from "bun:test";
import {encryptJenniSession,type JenniSession} from "../src/lib/jenni-session.server";
process.env.SUPABASE_SERVICE_ROLE_KEY="test-key-not-real";process.env.JENNI_PROXY_PUBLIC_ORIGIN="https://jenni.topratedseotools.com";
const now=Date.now(),idToken=["header",Buffer.from(JSON.stringify({aud:"speare",iss:"https://securetoken.google.com/speare",sub:"upstream-owner",exp:Math.floor(now/1000)+3600})).toString("base64url"),"real-test-signature"].join(".");
const source:JenniSession={version:1,uid:"upstream-owner",idToken,refreshToken:"real-refresh-must-stay-server-side",expiresAt:now+3600000,cookies:[{name:"auth-token",value:idToken,domain:"app.jenni.ai",path:"/"}]};
let adminAllowed=true;
const rows:Record<string,any[]>={jenni_authorized_sessions:[{slot:"primary",status:"verified",identity_hash:"identity-a",encrypted_payload:encryptJenniSession(source)}],jenni_proxy_sessions:[]};
const database={async rpc(_name:string,args:any){return {data:adminAllowed&&args._user_id==="admin",error:null};},from(table:string){
 let checks:Array<(row:any)=>boolean>=[],mode="",value:any;const list=()=>rows[table].filter(row=>checks.every(fn=>fn(row)));
 const run=()=>{let result=list();if(mode==="insert"){const row={id:"session-"+(rows[table].length+1),...value};rows[table].push(row);result=[row];}if(mode==="update")result.forEach(row=>Object.assign(row,value));return {data:structuredClone(result),error:null};};
 const q:any={select(){return q;},eq(k:string,v:any){checks.push(row=>row[k]===v);return q;},insert(v:any){mode="insert";value=v;return q;},update(v:any){mode="update";value=v;return q;},async maybeSingle(){const r=run();return {data:r.data[0]??null,error:null};},then(ok:any,bad:any){return Promise.resolve(run()).then(ok,bad);}};return q;
}};
mock.module("../src/integrations/supabase/client.server",()=>({supabaseAdmin:database}));
const {createJenniAdminPreview,createJenniProxyLaunch,handleJenniProxyRequest:handle}=await import("../src/lib/jenni-proxy.server");
await assert.rejects(createJenniAdminPreview("writer"),/Super Admin/);
await assert.rejects(createJenniProxyLaunch("writer"),/document-privacy/);
const realFetch=globalThis.fetch;let providerCalls=0;
globalThis.fetch=(async(input:any,init:any)=>{providerCalls++;const u=new URL(String(input));assert.equal(u.origin,"https://app.jenni.ai");const h=new Headers(init.headers);assert.equal(h.get("authorization"),"Bearer "+idToken);assert(h.get("cookie")?.includes(idToken));
 if(u.pathname==="/api/auth/session"){assert.equal(JSON.parse(init.body).idToken,idToken);return new Response(null,{status:204});}
 return new Response('<html><head></head><body>https://app.jenni.ai '+idToken+' '+source.refreshToken+'</body></html>',{headers:{"Content-Type":"text/html","Set-Cookie":"private-provider-cookie=private; Path=/"}});
}) as typeof fetch;
const origin=process.env.JENNI_PROXY_PUBLIC_ORIGIN;
try{
 const launch=await createJenniAdminPreview("admin");const entered=await handle(new Request(launch.launch_url));assert.equal(entered.status,302);
 const cookie=entered.headers.get("set-cookie")!.split(";",1)[0];assert(cookie.includes("trst_jenni_proxy="));assert(!cookie.includes(idToken));
 assert.equal((await handle(new Request(launch.launch_url))).status,403,"Launch tickets must be single use");
 assert.equal((await handle(new Request(origin+"/"))).status,401);
 const page=await handle(new Request(origin+"/",{headers:{cookie}}));assert.equal(page.status,200);const html=await page.text();assert(!html.includes(idToken));assert(!html.includes(source.refreshToken!));assert(html.includes("firebase:authUser"));assert(!page.headers.has("set-cookie"));assert(page.headers.get("content-security-policy")?.includes("connect-src 'self'"));
 const lookup=await handle(new Request(origin+"/__jenni_upstream/identitytoolkit.googleapis.com/v1/accounts:lookup",{method:"POST",headers:{cookie,Origin:origin},body:'{"idToken":"browser-placeholder"}'}));assert.equal(lookup.status,200);assert(!(await lookup.text()).includes(idToken));
 const before=providerCalls;assert.equal((await handle(new Request(origin+"/__jenni_upstream/evil.example/",{headers:{cookie}}))).status,503);assert.equal(providerCalls,before);
 assert.equal((await handle(new Request(origin+"/api/auth/session",{method:"POST",headers:{cookie,Origin:"https://evil.example"},body:"{}"}))).status,403);
 const persisted=await handle(new Request(origin+"/api/auth/session",{method:"POST",headers:{cookie,Origin:origin},body:'{"idToken":"untrusted-client-token"}'}));assert.equal(persisted.status,204);
 rows.jenni_proxy_sessions[0].mode="writer";assert.equal((await handle(new Request(origin+"/",{headers:{cookie}}))).status,401);rows.jenni_proxy_sessions[0].mode="admin_test";
 adminAllowed=false;assert.equal((await handle(new Request(origin+"/",{headers:{cookie}}))).status,401);adminAllowed=true;
 rows.jenni_authorized_sessions[0].identity_hash="different-account";assert.equal((await handle(new Request(origin+"/",{headers:{cookie}}))).status,401);
 console.log("Jenni integrated launch, single-use tickets, current Admin checks, writer deny gate, credential substitution, no token exposure, origin checks and account-switch revocation passed");
}finally{globalThis.fetch=realFetch;}
