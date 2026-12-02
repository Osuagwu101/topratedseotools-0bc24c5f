import {strict as assert} from "node:assert";
import {parseJenniSession,verifyAndNormalizeJenniSession,encryptJenniSession,decryptJenniSession,JENNI_FIREBASE_API_KEY} from "../src/lib/jenni-session.server";
const now=1800000000000;
const jwt=(uid="owner",exp=now/1000+3600,project="speare")=>[Buffer.from(JSON.stringify({alg:"RS256"})).toString("base64url"),Buffer.from(JSON.stringify({aud:project,iss:"https://securetoken.google.com/"+project,sub:uid,exp})).toString("base64url"),"test-signature"].join(".");
const live=jwt(),expired=jwt("owner",now/1000-10),refresh="private-refresh-credential";
assert.equal(parseJenniSession(JSON.stringify({firebaseUser:{uid:"owner",stsTokenManager:{accessToken:live,refreshToken:refresh}}})).idToken,live);
assert.equal(parseJenniSession(JSON.stringify({localStorage:{["firebase:authUser:"+JENNI_FIREBASE_API_KEY+":[DEFAULT]"]:JSON.stringify({stsTokenManager:{accessToken:live,refreshToken:refresh}})}})).refreshToken,refresh);
assert.equal(parseJenniSession(JSON.stringify([{name:"auth-token",value:live,domain:".app.jenni.ai"}])).idToken,live);
assert.throws(()=>parseJenniSession(JSON.stringify([{name:"auth-token",value:live,domain:"evil.example"}])));
assert.throws(()=>parseJenniSession(JSON.stringify({idToken:jwt("owner",now/1000+3600,"other-project")})),/not a Jenni/);
assert.throws(()=>parseJenniSession('{"test":true}'),/no Jenni/);
const calls:Array<{url:string;body:any}>=[];
const mock=(async(url:any,init:any)=>{
 calls.push({url:String(url),body:String(url).includes("securetoken.")?new URLSearchParams(init.body):JSON.parse(init.body)});
 if(String(url).startsWith("https://securetoken.googleapis.com/v1/token?key="))return Response.json({id_token:live,refresh_token:"rotated-refresh-credential"});
 if(String(url).startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="))return Response.json({users:[{localId:"owner",emailVerified:true}]});
 if(String(url)==="https://app.jenni.ai/api/auth/session")return new Response(null,{status:204,headers:{"Set-Cookie":"__session=workspace-session-cookie; Path=/; Secure; HttpOnly"}});
 throw Error("Unexpected network destination");
}) as typeof fetch;
const saved=await verifyAndNormalizeJenniSession(JSON.stringify({idToken:live,refreshToken:refresh}),mock,now);
assert.equal(saved.uid,"owner");assert(saved.cookies.some(c=>c.name==="__session"));assert.equal(calls.length,2);
assert(!calls.some(c=>c.url.includes(refresh)||c.url.includes(live)),"Credentials must never appear in URLs");
calls.length=0;
const renewed=await verifyAndNormalizeJenniSession(JSON.stringify({idToken:expired,refreshToken:refresh}),mock,now);
assert.equal(renewed.refreshToken,"rotated-refresh-credential");assert.equal(calls.length,3);assert.equal(calls[0].body.get("refresh_token"),refresh);
await assert.rejects(verifyAndNormalizeJenniSession(JSON.stringify({idToken:expired}),mock,now),/expired/);
for(const users of [[],[{localId:"foreign",emailVerified:true}],[{localId:"owner",emailVerified:false}],[{localId:"owner",emailVerified:true,disabled:true}]]){
 await assert.rejects(verifyAndNormalizeJenniSession(JSON.stringify({idToken:live}),(async()=>Response.json({users})) as typeof fetch,now),/did not verify/);
}
await assert.rejects(verifyAndNormalizeJenniSession(JSON.stringify({idToken:live}),(async()=>new Response("Unauthorized",{status:401})) as typeof fetch,now),/rejected/);
process.env.SUPABASE_SERVICE_ROLE_KEY="test-encryption-key-not-real";
const ciphertext=encryptJenniSession(saved);assert(!ciphertext.includes(refresh));assert(!ciphertext.includes(live));assert.deepEqual(decryptJenniSession(ciphertext),saved);
const corrupt=JSON.parse(ciphertext);corrupt.ct=Buffer.from("corrupted").toString("base64");assert.throws(()=>decryptJenniSession(JSON.stringify(corrupt)),/could not be read/);
process.env.SUPABASE_SERVICE_ROLE_KEY="another-test-key";assert.throws(()=>decryptJenniSession(ciphertext),/could not be read/);
console.log("Jenni session parsing, real-project validation, renewal, workspace-cookie creation, identity checks and encrypted storage passed");
