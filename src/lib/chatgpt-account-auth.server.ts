import {createHash} from "node:crypto";
import type {ChatGptProviderAccount} from "./chatgpt-account-policy";
/** ChatGPT could not renew this saved login; only a fresh sign-in fixes it. */
export class ChatGptLoginExpiredError extends Error{reason:string;constructor(reason="expired"){super("The saved ChatGPT login has expired. Save a fresh session for this account.");this.reason=String(reason).replace(/[^A-Za-z0-9_.: -]/g,"").slice(0,60)||"expired";}}
/**
 * ChatGPT still answers /api/auth/session for an expired login, but with
 * error "RefreshAccessTokenError" and an access token past its expiry. Every
 * real request then fails with 401 and ChatGPT shows its sign-in page.
 */
export function chatGptSessionIsExpired(data:unknown,now=Date.now()):boolean{
 const d=data as {error?:unknown;accessToken?:unknown}|null;
 if(!d||typeof d!=="object")return true;
 if(typeof d.error==="string"&&d.error)return true;
 if(typeof d.accessToken!=="string")return true;
 try{
  const part=d.accessToken.split(".")[1];if(!part)return false;
  const exp=JSON.parse(Buffer.from(part.replace(/-/g,"+").replace(/_/g,"/"),"base64").toString("utf8"))?.exp;
  return typeof exp==="number"&&exp*1000<=now+60_000;
 }catch{return false;}
}
const tokens=new Map<string,{token:string;identity:string|null;until:number}>();
/** Client bearer tokens cannot select another upstream account. */
export async function chatGptAccountSession(account:ChatGptProviderAccount,snapshot:string,headers:Headers){
 const key=account+":"+createHash("sha256").update(snapshot).digest("hex");
 const cached=tokens.get(key);if(cached&&cached.until>Date.now())return cached;
 const clean=new Headers(headers);clean.delete("authorization");clean.delete("chatgpt-account-id");
 clean.set("Accept","application/json");
 const response=await fetch("https://chatgpt.com/api/auth/session",{headers:clean,redirect:"manual",signal:AbortSignal.timeout(20000)});
 if(!response.ok||!(response.headers.get("content-type")??"").includes("json"))throw Error("Assigned ChatGPT account requires an Admin refresh.");
 const data=await response.json();
 if(typeof data?.accessToken!=="string"||!data.accessToken||/[\r\n]/.test(data.accessToken))throw Error("Assigned ChatGPT account has no valid access token.");
 if(chatGptSessionIsExpired(data))throw new ChatGptLoginExpiredError(typeof data?.error==="string"&&data.error?data.error:typeof data?.accessToken!=="string"?"no_access_token":"access_token_past_expiry");
 const identity=typeof data?.user?.id==='string' && data.user.id ? createHash('sha256').update('chatgpt-user:'+data.user.id).digest('hex') : null;
 const result={token:data.accessToken,identity,until:Date.now()+15000};
 if(tokens.size>20)tokens.clear();tokens.set(key,result);
 return result;
}

export async function chatGptAccountAuthorization(account:ChatGptProviderAccount,snapshot:string,headers:Headers){return "Bearer "+(await chatGptAccountSession(account,snapshot,headers)).token;}

/** A web session may still return a token that the conversation API has revoked. */
export class ChatGptBackendLoginRejectedError extends Error {
 constructor(){super('ChatGPT rejected this login: its access token has expired or been revoked. Sign out of the official ChatGPT account, sign in again, then save a new session export.');}
}
export async function verifyChatGptAccountAccess(account:ChatGptProviderAccount,snapshot:string,headers:Headers) {
 const session=await chatGptAccountSession(account,snapshot,headers);
 const clean=new Headers(headers);
 clean.delete('chatgpt-account-id');
 clean.set('Authorization','Bearer '+session.token);
 clean.set('Accept','application/json');
 clean.set('Origin','https://chatgpt.com');
 clean.set('Referer','https://chatgpt.com/');
 const response=await fetch('https://chatgpt.com/backend-api/me',{headers:clean,redirect:'manual',signal:AbortSignal.timeout(20000)});
 if(response.status===401){await response.body?.cancel();throw new ChatGptBackendLoginRejectedError();}
 if(!response.ok||!(response.headers.get('content-type')??'').includes('json')){await response.body?.cancel();throw Error('ChatGPT chat access could not be verified. Retry the connection check.');}
 const data=await response.json();
 if(data?.error)throw Error('ChatGPT chat access could not be verified. Retry the connection check.');
 return session;
}

/** Identity evidence only: an expired OAuth token must never authorize chat requests.
 * The first-party web session can still identify its owner while its OAuth token is revoked.
 */
export async function chatGptAccountIdentity(headers:Headers):Promise<string|null> {
 const clean=new Headers(headers);clean.delete('authorization');clean.delete('chatgpt-account-id');clean.set('Accept','application/json');
 const response=await fetch('https://chatgpt.com/api/auth/session',{headers:clean,redirect:'manual',signal:AbortSignal.timeout(20000)});
 if(!response.ok||!(response.headers.get('content-type')??'').includes('json')){await response.body?.cancel();return null;}
 const data=await response.json();
 return typeof data?.user?.id==='string'&&data.user.id?createHash('sha256').update('chatgpt-user:'+data.user.id).digest('hex'):null;
}
