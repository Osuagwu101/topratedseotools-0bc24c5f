import assert from 'node:assert/strict';
import { verifyChatGptAccountAccess, ChatGptBackendLoginRejectedError, chatGptAccountIdentity } from '../src/lib/chatgpt-account-auth.server';
const realFetch=globalThis.fetch;
let backendStatus=200,backendBody:any={id:'official-user'},contentType='application/json',calls=0,sessionError=false;
const token='h.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.s';
globalThis.fetch=(async(input:any,init:any)=>{
 const url=new URL(String(input));
 if(url.pathname==='/api/auth/session')return Response.json({accessToken:token,user:{id:'official-user'},...(sessionError?{error:'RefreshAccessTokenError'}:{})});
 assert.equal(url.href,'https://chatgpt.com/backend-api/me');calls++;
 const headers=new Headers(init.headers);
 assert.equal(headers.get('Authorization'),'Bearer '+token);
 assert.equal(headers.get('chatgpt-account-id'),null);
 assert.equal(init.redirect,'manual');
 return new Response(JSON.stringify(backendBody),{status:backendStatus,headers:{'Content-Type':contentType}});
}) as typeof fetch;
const check=()=>verifyChatGptAccountAccess('account_2',String(Math.random()),new Headers({Cookie:'test-cookie',Authorization:'Bearer forged','chatgpt-account-id':'untrusted-workspace'}));
try{
 await check();assert.equal(calls,1,'Verification must exercise the actual chat API');
 backendStatus=401;backendBody={error:{code:'token_revoked',message:'Encountered invalidated oauth token'}};
 await assert.rejects(check,error=>error instanceof ChatGptBackendLoginRejectedError&&/revoked/.test(error.message),'A token returned by the web session can still be revoked by the chat API');
 backendStatus=403;await assert.rejects(check,/chat access could not be verified/);
 backendStatus=200;contentType='text/html';await assert.rejects(check,/chat access could not be verified/);
 contentType='application/json';await assert.rejects(check,/chat access could not be verified/);
 backendBody={id:'official-user'};sessionError=true;const before=calls;await assert.rejects(check,/expired/);assert.equal(calls,before);
 const identity=await chatGptAccountIdentity(new Headers({Cookie:'old-cookie',Authorization:'Bearer forged','chatgpt-account-id':'untrusted-workspace'}));assert(identity,'First-party identity evidence may survive an expired OAuth token');assert.equal(calls,before,'Reading identity evidence must not authorize backend access');
 console.log('ChatGPT verification: actual chat API probe, revoked token rejection, expired login rejection, challenge/error handling and server-owned authorization passed.');
}finally{globalThis.fetch=realFetch;}
