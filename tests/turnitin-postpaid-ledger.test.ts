import {test} from "node:test";
import assert from "node:assert/strict";
import {allPostpaidRows} from "../src/lib/turnitin-postpaid-ledger";
function pages(rows:any[],cap=1000,options:any={}){
 const ranges:any[]=[];let requests=0;
 return {ranges,query:()=>({order(){return this;},range(from:number,to:number){ranges.push([from,to]);requests++;return Promise.resolve({data:options.empty&&from>0?[]:rows.slice(from,Math.min(to+1,from+cap)),count:options.noCount?null:options.changed?rows.length+requests:rows.length,error:options.error&&from>0?{message:"connection failed"}:null});}})};
}
test("ledger reads past the 1000-row cap and includes the customer's omitted charges",async()=>{
 const rows=Array.from({length:1053},(_,i)=>({id:i,balance:i>=1048?(i===1052?2000:2100):0}));
 const f=pages(rows);const r=await allPostpaidRows(f.query);
 assert.equal(r.data.length,1053);assert.equal(r.data.reduce((s,c)=>s+c.balance,0),10400);
 assert.deepEqual(f.ranges,[[0,499],[500,999],[1000,1499]]);
});
test("a server page cap lower than requested does not silently end the ledger",async()=>{
 const rows=Array.from({length:1053},(_,id)=>({id})),f=pages(rows,37);
 const r=await allPostpaidRows(f.query);assert.deepEqual(r.data,rows);
 assert.equal(f.ranges[1][0],37);
});
test("large accounts remain complete beyond the former 5000-row limit",async()=>{
 const rows=Array.from({length:6201},(_,id)=>({id}));assert.equal((await allPostpaidRows(pages(rows).query)).data.length,6201);
});
test("empty accounts are verified as empty",async()=>{assert.deepEqual((await allPostpaidRows(pages([]).query)).data,[]);});
test("partial reads, missing counts, mid-read errors and unstable ledgers fail without returning totals",async()=>{
 const rows=Array.from({length:1053},(_,id)=>({id}));
 for(const options of [{empty:true},{noCount:true},{error:true},{changed:true}])await assert.rejects(allPostpaidRows(pages(rows,1000,options).query),/ledger|connection/);
});
test("the actual Admin overview and a customer-scoped read agree beyond 1000 records",async()=>{
 const {mock}=await import("bun:test");
 const charges=Array.from({length:1053},(_,i)=>({id:String(i).padStart(5,"0"),user_id:i<1048?"other":i===1052?"nasir":"nwagbara",job_id:"job"+i,status:i<1048?"paid":"unpaid",rate_ngn:i===1052?2000:2100,amount_ngn:i<1048?100:i===1052?2000:2100,paid_amount_ngn:i<1048?100:0,charged_at:"2026-11-30T00:00:00Z"}));
 const tables:any={turnitin_postpaid_charges:charges,turnitin_jobs:charges.map(c=>({id:c.job_id})),profiles:[{id:"nasir",email:"nasir@example.test"},{id:"nwagbara",email:"nwagbara@example.test"}]};
 const ranges:any[]=[];
 const db:any={rpc:async()=>({data:true,error:null}),from(table:string){
   const filters:any[]=[];let exact=false,from=0,to=999,limit=1000;
   const q:any={select(_fields:string,options:any){exact=options?.count==="exact";return q;},eq(k:string,v:any){filters.push((r:any)=>r[k]===v);return q;},in(k:string,v:any[]){filters.push((r:any)=>v.includes(r[k]));return q;},order(){return q;},limit(n:number){limit=n;return q;},range(a:number,b:number){from=a;to=b;ranges.push({table,from:a,to:b});return q;},then(resolve:any,reject:any){const all=(tables[table]??[]).filter((r:any)=>filters.every(f=>f(r))).sort((a:any,b:any)=>String(a.id??a.user_id).localeCompare(String(b.id??b.user_id)));return Promise.resolve({data:all.slice(from,Math.min(to+1,from+Math.min(limit,1000))),count:exact?all.length:null,error:null}).then(resolve,reject);}};return q;
 }};
 mock.module("@tanstack/react-start",()=>({createServerFn:()=>({middleware(){return this;},inputValidator(){return this;},handler(fn:any){return(input:any)=>fn({context:{userId:"admin",supabase:db},data:input?.data??input});}})}));
 mock.module("../src/integrations/supabase/auth-middleware",()=>({requireSupabaseAuth:{}}));
 mock.module("../src/integrations/supabase/client.server",()=>({supabaseAdmin:db}));
 try{
  const {adminGetPostpaidBillingOverview}=await import("../src/lib/turnitin-postpaid-billing.functions");
  const result:any=await adminGetPostpaidBillingOverview();
  for(const [user,expected] of [["nwagbara",8400],["nasir",2000]] as const){
   assert.equal(result.customers.find((c:any)=>c.userId===user).outstanding,expected);
   const own=await allPostpaidRows(()=>db.from("turnitin_postpaid_charges").select("*",{count:"exact"}).eq("user_id",user));
   assert.equal(own.data.reduce((s,c)=>s+Math.max(0,c.amount_ngn-c.paid_amount_ngn),0),expected);
   assert(own.data.every(c=>c.user_id===user));
  }
  assert.equal(result.limited,false);
  assert(ranges.some(r=>r.table==="turnitin_postpaid_charges"&&r.from===1000));
 }finally{mock.restore();}
});
