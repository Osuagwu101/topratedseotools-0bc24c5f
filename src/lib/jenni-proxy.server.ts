import { createHash,randomBytes } from "node:crypto";
import {supabaseAdmin} from "@/integrations/supabase/client.server";
import {decryptJenniSession,encryptJenniSession,verifyAndNormalizeJenniSession,type JenniSession} from "./jenni-session.server";
import {jenniTarget,blockedJenniPath,rewriteJenniBody,injectJenniBootstrap,jenniPlaceholder,JENNI_ORIGIN} from "./jenni-proxy-core";
const db=()=>supabaseAdmin as any;
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const cookieName="trst_jenni_proxy";
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const notice=(message:string,status=503)=>json({detail:message},status);
export function jenniProxyPublicOrigin(){try{const u=new URL(process.env.JENNI_PROXY_PUBLIC_ORIGIN??"");return u.protocol==="https:"&&!u.username&&!u.password&&u.pathname==="/"?u.origin:null;}catch{return null;}}
export function isDedicatedJenniProxyRequest(request:Request){return !!jenniProxyPublicOrigin()&&new URL(request.url).origin===jenniProxyPublicOrigin();}
async function isAdmin(userId:string){const r=await db().rpc("is_super_admin",{_user_id:userId});return !r.error&&r.data===true;}
async function vault() {
 const {data,error}=await db().from("jenni_authorized_sessions").select("encrypted_payload,status,identity_hash").eq("slot","primary").maybeSingle();
 if(error||data?.status!=="verified"||!data.encrypted_payload)throw new Error("Admin must save a verified Jenni login first.");
 let session=decryptJenniSession(data.encrypted_payload);
 if(session.expiresAt<=Date.now()+60000){
  session=await verifyAndNormalizeJenniSession(JSON.stringify(session));
  const r=await db().from("jenni_authorized_sessions").update({encrypted_payload:encryptJenniSession(session),verified_at:new Date().toISOString(),expires_at:new Date(session.expiresAt).toISOString()}).eq("slot","primary").eq("encrypted_payload",data.encrypted_payload).select("slot").maybeSingle();
  if(r.error||!r.data)throw new Error("The Jenni login changed while renewing. Launch again.");
 }
 return {session,identity:String(data.identity_hash)};
}
export async function createJenniAdminPreview(userId:string){
 if(!await isAdmin(userId))throw new Error("Super Admin access required.");
 const origin=jenniProxyPublicOrigin();if(!origin)throw new Error("The Jenni subdomain is not configured yet.");
 const saved=await vault(),token=randomBytes(32).toString("base64url"),expires=new Date(Date.now()+60000).toISOString();
 const r=await db().from("jenni_proxy_sessions").insert({token_hash:hash(token),user_id:userId,mode:"admin_test",identity_hash:saved.identity,status:"issued",expires_at:expires});
 if(r.error)throw new Error("Could not start the Jenni connection test.");
 return {ok:true,launch_url:origin+"/__trst/enter?ticket="+encodeURIComponent(token),proxy_origin:origin,expires_at:expires};
}
/** Writer activation requires the native document-isolation test; no shared workspace is exposed early. */
export async function createJenniProxyLaunch(_userId:string):Promise<{ok:true;launch_url:string;proxy_origin:string;expires_at:string}>{
 throw new Error("Jenni AI is being connected. Admin must finish the live document-privacy test before writer access is activated.");
}
function cookie(request:Request){for(const p of(request.headers.get("cookie")??"").split(";")){const i=p.indexOf("=");if(i>0&&p.slice(0,i).trim()===cookieName)return p.slice(i+1).trim();}return null;}
async function active(request:Request){
 const token=cookie(request);if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 const {data,error}=await db().from("jenni_proxy_sessions").select("id,user_id,mode,identity_hash,expires_at").eq("token_hash",hash(token)).eq("status","active").maybeSingle();
 if(error)throw new Error("Could not verify Jenni launch access.");
 if(!data||new Date(data.expires_at).getTime()<=Date.now())return null;
 // Until per-writer document isolation is verified, only the account owner's Admin test can run.
 if(data.mode!=="admin_test"||!await isAdmin(String(data.user_id)))return null;
 const saved=await vault();if(saved.identity!==data.identity_hash)return null;
 return {row:data,...saved};
}
const dropRequest=new Set(["cookie","authorization","host","origin","referer","content-length","accept-encoding","connection","forwarded","x-forwarded-for","x-forwarded-host","x-forwarded-proto","x-real-ip","transfer-encoding"]);
const dropResponse=new Set(["set-cookie","content-length","content-encoding","transfer-encoding","connection","content-security-policy","content-security-policy-report-only","access-control-allow-origin","access-control-allow-credentials","x-frame-options","alt-svc","report-to","nel"]);
export async function handleJenniProxyRequest(request:Request):Promise<Response>{
 const u=new URL(request.url),origin=jenniProxyPublicOrigin();if(!origin||u.origin!==origin)return notice("Invalid Jenni host.",403);
 try{
  if(u.pathname==="/__trst/enter"){
   if(request.method!=="GET")return notice("Method not allowed",405);
   const ticket=u.searchParams.get("ticket");if(!ticket||!/^[A-Za-z0-9_-]{43}$/.test(ticket))return notice("Launch Jenni from TopRated.",401);
   const {data,error}=await db().from("jenni_proxy_sessions").select("id,user_id,mode,identity_hash,expires_at").eq("token_hash",hash(ticket)).eq("status","issued").maybeSingle();
   if(error||!data||new Date(data.expires_at).getTime()<=Date.now()||data.mode!=="admin_test"||!await isAdmin(String(data.user_id)))return notice("This Jenni test link has expired.",403);
   const saved=await vault();if(saved.identity!==data.identity_hash)return notice("Jenni login changed. Launch again.",403);
   const token=randomBytes(32).toString("base64url");const r=await db().from("jenni_proxy_sessions").update({token_hash:hash(token),status:"active",activated_at:new Date().toISOString(),expires_at:new Date(Date.now()+30*60000).toISOString()}).eq("id",data.id).eq("status","issued").select("id").maybeSingle();
   if(r.error||!r.data)return notice("Jenni test link was already used.",403);
   return new Response(null,{status:302,headers:{Location:"/","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Set-Cookie":`${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=1800`}});
  }
  const auth=await active(request);if(!auth)return notice("Open Jenni from your TopRated account.",401);
  if(!["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"].includes(request.method))return notice("Method not allowed",405);
  if(!["GET","HEAD"].includes(request.method)&&request.headers.get("origin")&&request.headers.get("origin")!==origin)return notice("Cross-site Jenni requests are blocked.",403);
  if(blockedJenniPath(u.pathname)||u.pathname==="/api/auth/session"&&request.method==="DELETE")return notice("Account and billing settings are managed by Admin.",403);
  const target=jenniTarget(u.pathname,u.search);
  const isApp=target.origin===JENNI_ORIGIN;
  if(!isApp&&target.hostname==="identitytoolkit.googleapis.com"){
   if(target.pathname!=="/v1/accounts:lookup"||request.method!=="POST")return notice("Jenni authentication changes are not available here.",403);
   const p=jenniPlaceholder(auth.session);return json({users:[{localId:p.uid,email:p.email,emailVerified:true,providerUserInfo:[],createdAt:p.createdAt,lastLoginAt:p.lastLoginAt}]});
  }
  if(!isApp&&target.hostname==="securetoken.googleapis.com"){
   if(target.pathname!=="/v1/token"||request.method!=="POST")return notice("Unsupported Jenni renewal route.",403);
   const p=jenniPlaceholder(auth.session);return json({access_token:p.stsTokenManager.accessToken,id_token:p.stsTokenManager.accessToken,refresh_token:p.stsTokenManager.refreshToken,expires_in:"25920000",token_type:"Bearer",user_id:p.uid,project_id:"1044474498131"});
  }
  let body:ArrayBuffer|string|undefined;
  if(!["GET","HEAD"].includes(request.method)){
   if(Number(request.headers.get("content-length")??0)>12*1024*1024)return notice("File too large for this Jenni connection test.",413);
   const bytes=await request.arrayBuffer();if(bytes.byteLength>12*1024*1024)return notice("File too large for this Jenni connection test.",413);body=bytes;
   if(isApp&&u.pathname==="/api/auth/session"&&request.method==="POST")body=JSON.stringify({idToken:auth.session.idToken});
  }
  // Firebase's WebChannel may encode request headers in a query parameter.
  for(const name of ["$httpHeaders","headers"]){const value=target.searchParams.get(name);if(value&&value.toLowerCase().includes("authorization")){target.searchParams.set(name,value.replace(/Bearer\s+[^\s\"\\]+/gi,"Bearer "+auth.session.idToken));}}
  const h=new Headers();request.headers.forEach((v,k)=>{if(!dropRequest.has(k.toLowerCase()))h.set(k,v);});h.set("Accept-Encoding","identity");
  h.set("Authorization","Bearer "+auth.session.idToken);
  if(isApp)h.set("Cookie",auth.session.cookies.map(c=>c.name+"="+c.value).join("; "));
  h.set("Origin",JENNI_ORIGIN);h.set("Referer",JENNI_ORIGIN+"/");
  const r=await fetch(target,{method:request.method,headers:h,body,redirect:"manual",signal:AbortSignal.timeout(120000)});
  const headers=new Headers();r.headers.forEach((v,k)=>{if(!dropResponse.has(k.toLowerCase()))headers.set(k,v);});headers.set("Cache-Control","no-store");headers.set("Referrer-Policy","no-referrer");
  const location=r.headers.get("location");if(location){const next=new URL(location,target);if(next.origin!==JENNI_ORIGIN)return notice("Jenni requested an external sign-in or navigation. Refresh the Admin connection.");headers.set("Location",origin+next.pathname+next.search);}
  if(r.status===401)return notice("Jenni rejected the saved login. Admin must refresh the connection.");
  const type=r.headers.get("content-type")??"";
  if(/(?:text\/|json|javascript|xml)/i.test(type)){
   let text=await r.text();
   for(const secret of [auth.session.idToken,auth.session.refreshToken,...auth.session.cookies.map(c=>c.value)])if(secret&&secret.length>20)text=text.split(secret).join("placeholder-not-a-provider-credential");
   text=rewriteJenniBody(text,origin);
   if(type.includes("text/html")){
    text=injectJenniBootstrap(text,auth.session,hash(auth.row.user_id+":"+auth.identity));
    headers.set("Content-Security-Policy","default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; base-uri 'self'; form-action 'self'");
   }
   return new Response(request.method==="HEAD"||[204,205,304].includes(r.status)?null:text,{status:r.status,headers});
  }
  return new Response(request.method==="HEAD"?null:r.body,{status:r.status,headers});
 }catch{return notice("Jenni connection needs an Admin check. Verify the saved session in Workspace setup.");}
}
