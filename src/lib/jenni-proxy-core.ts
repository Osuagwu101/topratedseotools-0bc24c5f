import { JENNI_FIREBASE_API_KEY, type JenniSession } from "./jenni-session.server";
export const JENNI_ORIGIN="https://app.jenni.ai";
export const JENNI_UPSTREAM_HOSTS=["identitytoolkit.googleapis.com","securetoken.googleapis.com","firestore.googleapis.com","firebasestorage.googleapis.com","us-central1-speare.cloudfunctions.net"] as const;
export function jenniTarget(path:string,search:string) {
 const match=path.match(/^\/__jenni_upstream\/([^/]+)(\/.*)?$/);
 if(!match){const target=new URL(JENNI_ORIGIN);target.pathname=path;target.search=search;return target;}
 if(!JENNI_UPSTREAM_HOSTS.includes(match[1] as any))throw new Error("Unsupported Jenni service.");
 return new URL(`https://${match[1]}${match[2]??"/"}${search}`);
}
export function blockedJenniPath(path:string) {
 return /^\/(?:login|signup|register|logout|forgot-password|reset-password|billing|pricing|settings|account|checkout)(?:\/|$)/i.test(path)
  || /^\/api\/(?:billing|stripe|subscription|admin|delete-account|account)(?:\/|$)/i.test(path);
}
export function rewriteJenniBody(text:string,origin:string) {
 let out=text.replaceAll(JENNI_ORIGIN,origin).replaceAll("https:\\/\\/app.jenni.ai",origin.replaceAll("/","\\/"));
 for(const host of JENNI_UPSTREAM_HOSTS){
  const target=origin+"/__jenni_upstream/"+host;
  out=out.replaceAll("https://"+host,target).replaceAll("https:\\/\\/"+host,target.replaceAll("/","\\/"));
  out=out.replaceAll('"'+host+'"','"'+new URL(origin).host+"/__jenni_upstream/"+host+'"');
 }
 return out;
}
const b64=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
/** Browser-only placeholder: never a real Firebase credential or refresh token. */
export function jenniPlaceholder(session:JenniSession,now=Date.now()) {
 const exp=Math.floor(now/1000)+86400*300;
 const fake=[b64({alg:"HS256",typ:"JWT"}),b64({aud:"speare",iss:"https://securetoken.google.com/speare",sub:session.uid,user_id:session.uid,iat:Math.floor(now/1000),exp,email:"writer@topratedseotools.com",email_verified:true,auth_time:Math.floor(now/1000),firebase:{sign_in_provider:"password"}}),b64("placeholder-not-a-provider-token")].join(".");
 return {uid:session.uid,email:"writer@topratedseotools.com",emailVerified:true,isAnonymous:false,providerData:[],stsTokenManager:{accessToken:fake,refreshToken:"placeholder-not-a-provider-refresh-token",expirationTime:exp*1000},apiKey:JENNI_FIREBASE_API_KEY,appName:"[DEFAULT]",createdAt:String(now),lastLoginAt:String(now)};
}
export function injectJenniBootstrap(html:string,session:JenniSession,marker:string) {
 const user=jenniPlaceholder(session);
 const script=`<script>(()=>{const key=${JSON.stringify("firebase:authUser:"+JENNI_FIREBASE_API_KEY+":[DEFAULT]")},user=${JSON.stringify(user).replaceAll("<","\\u003c")};try{if(localStorage.getItem('trstJenniActor')!==${JSON.stringify(marker)}){for(const k of Object.keys(localStorage))if(k.startsWith('firebase:')||k.startsWith('collabToken')||k.startsWith('last_saved_doc'))localStorage.removeItem(k);localStorage.setItem('trstJenniActor',${JSON.stringify(marker)});}localStorage.setItem(key,JSON.stringify(user));document.cookie='auth-token='+user.stsTokenManager.accessToken+'; Path=/; Secure; SameSite=Lax';}catch{}})();</script>`;
 return html.replace(/<head[^>]*>/i,m=>m+script);
}
