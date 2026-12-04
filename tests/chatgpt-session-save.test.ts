import assert from 'node:assert/strict';
import { mock } from 'bun:test';
let backupResult={failed:0}, release:(()=>void)|null=null, pause:Promise<void>|null=null;
const backupCalls:any[]=[];
mock.module('../src/lib/chatgpt-history-backup.server',()=>({backupChatGptSessionChange:async(...args:any[])=>{backupCalls.push(args.slice(0,3));args[3]?.('Recovering backups…');if(pause)await pause;return backupResult;}}));
const {saveChatGptAccountSession}=await import('../src/lib/chatgpt-session-save.server');
process.env.CHATGPT_DURABLE_HISTORY='1';
function fixture(){
 const tables:Record<string,any[]>={
  chatgpt_provider_accounts:[{account_key:'account_1',status:'stored',encrypted_payload:'old-one'},{account_key:'account_2',status:'stored',encrypted_payload:'old-two',verified_at:'verified'}],
  tool_authorized_sessions:[{tool_slug:'chatgpt',status:'stored',encrypted_payload:'old-one'}],
  chatgpt_proxy_sessions:[{provider_account_key:'account_1',status:'active'},{provider_account_key:'account_2',status:'active'}],
  tool_settings:[{tool_slug:'chatgpt',one_click_auth_enabled:false}],
 };
 const admin={from(table:string){const filters:((r:any)=>boolean)[]=[];let patch:any,upsert=false;
  const run=()=>{let rows=(tables[table]??[]).filter(r=>filters.every(f=>f(r)));
   if(upsert){let row=tables[table].find(r=>r.tool_slug===patch.tool_slug);if(!row){row={...patch};tables[table].push(row);}else Object.assign(row,patch);rows=[row];}
   else if(patch)rows.forEach(r=>Object.assign(r,patch));
   if(table==='tool_authorized_sessions'&&patch&&rows.length)Object.assign(tables.chatgpt_provider_accounts[0],{encrypted_payload:rows[0].encrypted_payload,status:rows[0].status});
   return {data:structuredClone(rows),error:null};};
  const q:any={select(){return q;},eq(k:string,v:any){filters.push(r=>r[k]===v);return q;},is(k:string,v:any){filters.push(r=>r[k]===v);return q;},in(k:string,v:any[]){filters.push(r=>v.includes(r[k]));return q;},update(p:any){patch=p;return q;},upsert(p:any){patch=p;upsert=true;return q;},async maybeSingle(){const r=run();return {...r,data:r.data[0]??null};},then(fn:any){return Promise.resolve(run()).then(fn);}};return q;}};
 return {tables,admin};
}
try{
 let f=fixture();const before=JSON.stringify(f.tables);pause=new Promise(r=>release=r);
 const saving=saveChatGptAccountSession(f.admin,'account_2','fresh-two','admin',()=>{});
 await new Promise(r=>setTimeout(r,0));
 assert.equal(JSON.stringify(f.tables),before,'No credential writes or launch revocations while backup is pending');
 release!();await saving;pause=null;
 assert.equal(f.tables.chatgpt_provider_accounts[1].encrypted_payload,'fresh-two');
 assert.equal(f.tables.chatgpt_provider_accounts[1].verified_at,null);
 assert.equal(f.tables.chatgpt_provider_accounts[0].encrypted_payload,'old-one');
 assert.equal(f.tables.chatgpt_proxy_sessions[0].status,'active');assert.equal(f.tables.chatgpt_proxy_sessions[1].status,'revoked');
 assert.equal(f.tables.tool_settings[0].one_click_auth_enabled,true);
 assert.deepEqual(backupCalls[0],['account_2','old-two','fresh-two']);
 f=fixture();backupResult={failed:1};const failedBefore=JSON.stringify(f.tables);
 await assert.rejects(()=>saveChatGptAccountSession(f.admin,'account_2','fresh-two','admin',()=>{}),/Account unchanged/);
 assert.equal(JSON.stringify(f.tables),failedBefore);backupResult={failed:0};
 f=fixture();pause=new Promise(r=>release=r);
 const raced=saveChatGptAccountSession(f.admin,'account_2','stale-proposal','admin',()=>{});
 await new Promise(r=>setTimeout(r,0));f.tables.chatgpt_provider_accounts[1].encrypted_payload='newer-session';
 release!();await assert.rejects(()=>raced,/session changed/);pause=null;
 assert.equal(f.tables.chatgpt_provider_accounts[1].encrypted_payload,'newer-session');
 assert.equal(f.tables.chatgpt_proxy_sessions[1].status,'active');
 f=fixture();await saveChatGptAccountSession(f.admin,'account_1','fresh-one','admin',()=>{});
 assert.equal(f.tables.tool_authorized_sessions[0].encrypted_payload,'fresh-one');
 assert.equal(f.tables.chatgpt_provider_accounts[0].encrypted_payload,'fresh-one');
 assert.equal(f.tables.chatgpt_provider_accounts[1].encrypted_payload,'old-two');
 assert.equal(f.tables.chatgpt_proxy_sessions[1].status,'active');
 console.log('ChatGPT session persistence: backup-before-write, failed backup protection, stale request rejection, slot isolation and Account 1 compatibility passed.');
}finally{mock.restore();}
