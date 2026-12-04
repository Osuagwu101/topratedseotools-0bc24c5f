import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { encryptChatGptSession, decryptChatGptSession, normaliseChatGptSession } from '../src/lib/chatgpt-session.server';
process.env.CHATGPT_SESSION_ENCRYPTION_KEY='11'.repeat(32);
const json=(value:string)=>JSON.stringify({cookies:[{name:'__Secure-next-auth.session-token',value,domain:'.chatgpt.com',path:'/'}]});
const old=encryptChatGptSession(normaliseChatGptSession(json('old-login')));
const row:any={account_key:'account_2',status:'stored',encrypted_payload:old,verified_at:'previous-verification'};
const checked:string[]=[],updates:any[]=[];let reject=false,superAdmin=true;
class Rejected extends Error{constructor(){super('Token revoked');}}
mock.module('../src/lib/chatgpt-account-auth.server',()=>({ChatGptBackendLoginRejectedError:Rejected,verifyChatGptAccountAccess:async(_account:string,snapshot:string)=>{checked.push(decryptChatGptSession(snapshot));if(reject)throw new Rejected();return {identity:'same-user'};}}));
mock.module('../src/lib/chatgpt-proxy.server',()=>({buildChatGPTCookieHeader:()=> 'test-cookie'}));
mock.module('@tanstack/react-start',()=>({createServerFn:()=>{let validate=(input:any)=>input;const q:any={middleware(){return q;},inputValidator(fn:any){validate=fn;return q;},handler(fn:any){return ({data,context}:any)=>fn({data:validate(data),context});}};return q;}}));
mock.module('../src/integrations/supabase/auth-middleware',()=>({requireSupabaseAuth:()=>{}}));
const admin={from(table:string){let patch:any,insert=false;const filters:((row:any)=>boolean)[]=[];const run=()=>{
 if(table!=='chatgpt_provider_accounts')return {data:insert?[{}]:[],error:null};
 const found=filters.every(f=>f(row));if(found&&patch){updates.push(patch);Object.assign(row,patch);}return {data:found?[structuredClone(row)]:[],error:null};};
 const q:any={select(){return q;},eq(k:string,v:any){filters.push(r=>r[k]===v);return q;},update(p:any){patch=p;return q;},insert(){insert=true;return q;},async maybeSingle(){const r=run();return {...r,data:r.data[0]??null};},then(fn:any){return Promise.resolve(run()).then(fn);}};return q;}};
mock.module('../src/integrations/supabase/client.server',()=>({supabaseAdmin:admin}));
const {adminVerifyChatGptAccount}=await import('../src/lib/chatgpt-session.functions');
const context={userId:'admin',supabase:{rpc:async(_name:string)=>({data:superAdmin,error:null})}};
const verify=(session_data?:string)=>(adminVerifyChatGptAccount as any)({data:{account_key:'account_2',...(session_data?{session_data}:{})},context});
try{
 const candidate=await verify(json('fresh-login'));assert(candidate.ok);assert.match(candidate.message,/pasted session/);
 assert(checked.at(-1)!.includes('fresh-login'));assert(!checked.at(-1)!.includes('old-login'));
 assert.equal(updates.length,0);assert.equal(row.encrypted_payload,old);assert.equal(row.verified_at,'previous-verification');
 reject=true;const badCandidate=await verify(json('invalid-new-login'));assert(!badCandidate.ok);assert.match(badCandidate.message,/Pasted session rejected/);
 assert.equal(updates.length,0,'A rejected candidate must not clear the stored verification');
 const badStored=await verify();assert(!badStored.ok);assert.match(badStored.message,/Stored session rejected/);
 assert(checked.at(-1)!.includes('old-login'));assert.equal(row.verified_at,null);
 reject=false;const stored=await verify();assert(stored.ok);assert(row.verified_at);
 superAdmin=false;const count=checked.length;await assert.rejects(()=>verify(json('another-login')),/Forbidden|Super Admin/);assert.equal(checked.length,count);
 console.log('ChatGPT preview: validates pasted credentials without saving, preserves stored metadata on preview failure, checks stored login on empty form and enforces Super Admin access.');
}finally{mock.restore();}
