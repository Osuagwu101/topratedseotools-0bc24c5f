import {test} from "node:test";
import assert from "node:assert/strict";
import {createOneClickDeviceGuard} from "../src/lib/oneclick-device-policy";
test("same browser keeps one identity across tabs; cookies remain HttpOnly",async()=>{
 const calls:any[]=[];const guard=createOneClickDeviceGuard(async(...args)=>{calls.push(args);return true;},()=> "a".repeat(32));
 const r=new Request("https://claude.example/");const first=await guard.wrap(r,"claude",async()=>{await guard.check(r,"claude","user","session");return new Response("ok");});
 assert.match(first.headers.get("set-cookie")! ,/trst_claude_device=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;.*HttpOnly; Secure/);
 const r2=new Request(r.url,{headers:{cookie:"trst_claude_device="+"a".repeat(32)}});
 const second=await guard.wrap(r2,"claude",async()=>{await guard.check(r2,"claude","user","other-session");return new Response("ok");});
 assert.equal(calls[0][2],calls[1][2]);assert.equal(second.headers.get("set-cookie"),null);
});
test("suspended tool returns 403; its own response replaces successful upstream output",async()=>{
 const guard=createOneClickDeviceGuard(async()=>false,()=> "b".repeat(32)),request=new Request("https://grammarly.example/");
 const response=await guard.wrap(request,"grammarly",async()=>{assert.equal(await guard.check(request,"grammarly","u","s"),false);return new Response("sensitive upstream");});
 assert.equal(response.status,403);assert.match(await response.text(),/This tool's access is suspended/);
});
test("anonymous requests do not register devices or set cookies",async()=>{
 let calls=0;const guard=createOneClickDeviceGuard(async()=>{calls++;return true;}),request=new Request("https://claude.example/");
 const response=await guard.wrap(request,"claude",async()=>new Response("auth required",{status:401}));
 assert.equal(calls,0);assert.equal(response.status,401);assert.equal(response.headers.get("set-cookie"),null);
});
test("registration service errors do not grant access",async()=>{
 const guard=createOneClickDeviceGuard(async()=>{throw Error("database down");}),request=new Request("https://claude.example/");
 await assert.rejects(guard.check(request,"claude","u","s"),/database down/);
});
test("invalid device cookies cannot supply arbitrary registration identities",async()=>{
 let fingerprint="";const guard=createOneClickDeviceGuard(async(_t,_u,fp)=>{fingerprint=fp;return true;},()=> "c".repeat(32));
 const request=new Request("https://claude.example/",{headers:{cookie:"trst_claude_device=invalid"}});
 await guard.wrap(request,"claude",async()=>{await guard.check(request,"claude","u","s");return new Response("ok");});
 assert.equal(fingerprint,"c".repeat(32));
});
