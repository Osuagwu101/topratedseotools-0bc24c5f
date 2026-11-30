import {test} from "node:test";
import assert from "node:assert/strict";
import {safeDraftFilename} from "../src/lib/writing-workspace-policy";
test("download filenames preserve brackets and strip unsafe path characters",()=>{
 assert.equal(safeDraftFilename("DAM Plan (Nike)"),"DAM Plan (Nike).txt");assert.equal(safeDraftFilename("../../draft:report"),".. .. draft report.txt");assert.equal(safeDraftFilename("   "),"Draft.txt");
});
test("workspace handlers isolate owners, paginate exactly, use authenticated save identity, preserve conflicts and enforce Admin permissions",async()=>{
 const {mock}=await import("bun:test"),a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222",draftA="33333333-3333-4333-8333-333333333333",draftB="44444444-4444-4444-8444-444444444444";
 let actor=a,isAdmin=false,conflict=false,denied=false;const calls:any[]=[];
 const tables:any={writing_workspace_drafts:[{id:draftA,user_id:a,title:"Owner A",body:"A private text",revision:1},...Array.from({length:25},(_,i)=>({id:"other-a-"+i,user_id:a,title:"A "+i,body:"A text "+i,revision:1})),{id:draftB,user_id:b,title:"Owner B",body:"B secret text",revision:1}],writing_workspace_controls:[{user_id:a,device_limit:2,daily_processing_limit:25,status:"active"}],writing_workspace_devices:[]};
 const db:any={rpc:async(name:string,args:any)=>{calls.push({name,args});return{data:name==="writing_workspace_save_draft"?conflict?{ok:false,code:"conflict"}:{ok:true,draft:{id:args._id,title:args._title,body:args._body,revision:args._revision+1}}:null,error:null};},from(table:string){
  let fields="*",count=false,head=false,from=0,to=999;const filters:Array<(r:any)=>boolean>=[];
  function result(single=false){const all=(tables[table]??[]).filter((r:any)=>filters.every(f=>f(r))),data=all.slice(from,to+1).map((r:any)=>fields==="*"?{...r}:Object.fromEntries(fields.split(",").map(k=>[k,r[k]])));return{data:head?null:single?data[0]??null:data,count:count?all.length:null,error:null};}
  const q:any={select(f:string,o:any={}){fields=f;count=o.count==="exact";head=!!o.head;return q;},eq(k:string,v:any){filters.push(r=>r[k]===v);return q;},order(){return q;},range(a:number,b:number){from=a;to=b;return q;},single:async()=>result(true),maybeSingle:async()=>result(true),then(resolve:any,reject:any){return Promise.resolve(result()).then(resolve,reject);}};return q;
 }};
 mock.module("@tanstack/react-start",()=>({createServerFn:()=>{let validate:any=(v:any)=>v;return{middleware(){return this;},inputValidator(fn:any){validate=fn;return this;},handler(fn:any){return(args:any={})=>fn({data:validate(args.data),context:{userId:actor,supabase:{rpc:async()=>({data:isAdmin,error:null})}}});}};}}));
 mock.module("../src/integrations/supabase/auth-middleware",()=>({requireSupabaseAuth:{}}));
 mock.module("../src/lib/admin-audit.server",()=>({logAdminActivity:async()=>{}}));
 mock.module("../src/lib/writing-workspace.server",()=>({workspaceDb:db,requireWritingWorkspace:async()=>{if(denied)throw Error("Workspace suspended");return"a".repeat(32);}}));
 try{
  const fn=await import("../src/lib/writing-workspace.functions");
  const first=await fn.getPrivateWritingWorkspace({data:{page:0}});assert.equal(first.total,26);assert.equal(first.drafts.length,25);assert(!JSON.stringify(first).includes("B secret"));assert(first.drafts.every(d=>!("body"in d)&&!("user_id"in d)));
  const second=await fn.getPrivateWritingWorkspace({data:{page:1}});assert.equal(second.drafts.length,1);
  assert.equal((await fn.getPrivateWritingDraft({data:{id:draftA}})).body,"A private text");await assert.rejects(fn.getPrivateWritingDraft({data:{id:draftB}}),/Draft not found/);
  const saved=await fn.savePrivateWritingDraft({data:{id:draftA,title:" Updated ",body:"Current text",revision:1,userId:b} as any});assert.equal(saved.title,"Updated");assert.equal(saved.revision,2);assert.equal(calls.at(-1).args._user,a);assert.equal(calls.at(-1).args._device,"a".repeat(32));
  conflict=true;await assert.rejects(fn.savePrivateWritingDraft({data:{id:draftA,title:"Draft",body:"Keep current text",revision:1}}),/changed in another tab/);conflict=false;
  denied=true;await assert.rejects(fn.getPrivateWritingWorkspace({data:{page:0}}),/suspended/);denied=false;
  await assert.rejects(fn.adminGetWritingWorkspaceControls({data:{userId:b}}),/Forbidden/);
  isAdmin=true;const controls=await fn.adminGetWritingWorkspaceControls({data:{userId:b}});assert.equal(controls.device_limit,2);assert.equal(controls.daily_processing_limit,25);
  await fn.adminSetWritingWorkspaceControls({data:{userId:b,device_limit:3,daily_processing_limit:50,status:"active"}});assert.equal(calls.at(-1).args._user,b);assert.equal(calls.at(-1).args._limit,3);
  await assert.rejects(Promise.resolve().then(()=>fn.adminSetWritingWorkspaceControls({data:{userId:b,device_limit:11,daily_processing_limit:50,status:"active"}})));
  actor=b;assert.equal((await fn.getPrivateWritingDraft({data:{id:draftB}})).body,"B secret text");await assert.rejects(fn.getPrivateWritingDraft({data:{id:draftA}}),/Draft not found/);
 }finally{mock.restore();}
});
