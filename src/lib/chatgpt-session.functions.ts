/*
 * ChatGPT authorised-session vault — admin only.
 *
 * Phase 2 scope:
 * - Super Admin can paste/replace/revoke authorised first-party session state
 * - raw values are normalised and AES-256-GCM encrypted before storage
 * - the Admin UI receives metadata only; decrypted state is never returned
 * - no writer launch path is exposed in this phase
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { CHATGPT_PROVIDER_ACCOUNTS, type ChatGptProviderAccount } from "./chatgpt-account-policy";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logAdminActivity } from "@/lib/admin-audit.server";
import {
  encryptChatGptSession,
  normaliseChatGptSession,
} from "@/lib/chatgpt-session.server";

const TOOL_SLUG = "chatgpt";
export const CHATGPT_SESSION_FORMAT = "chatgpt_session_state_json_v2";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function assertSuperAdmin(ctx: { supabase: any; userId: string }) {
  const admin = await assertAdmin(ctx);
  const { data, error } = await ctx.supabase.rpc("is_super_admin", {
    _user_id: ctx.userId,
  });
  if (error) throw new Error(error.message);
  if (!data) {
    throw new Error(
      "Only a Super Admin can replace or revoke the ChatGPT authorised session.",
    );
  }
  return admin;
}

const accountInput=z.object({account_key:z.enum(CHATGPT_PROVIDER_ACCOUNTS).default("account_1")});
async function accountMetadata(admin:any,key:string){
 const {data,error}=await admin.from("chatgpt_provider_accounts").select("account_key,status,updated_at,verified_at").eq("account_key",key).maybeSingle();
 if(error)throw Error("Could not load ChatGPT account.");
 return {account_key:key,status:data?.status??"not_configured",configured:data?.status==="stored",updated_at:data?.updated_at??null,verified_at:data?.verified_at??null};
}
export const adminGetChatGptSessionStatus=createServerFn({method:"GET"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const admin=await assertAdmin(context);const {data}=await context.supabase.rpc("is_super_admin",{_user_id:context.userId});
 return {...await accountMetadata(admin,"account_1"),session_format:CHATGPT_SESSION_FORMAT,can_manage:!!data};
});
export const adminListChatGptAccounts=createServerFn({method:"GET"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const admin=await assertAdmin(context);const {data,error}=await context.supabase.rpc("is_super_admin",{_user_id:context.userId});
 if(error)throw Error("Could not check account permissions.");
 const {pendingChatGptSessionSave}=await import("./chatgpt-session-save-jobs.server");
 return {pending_save:pendingChatGptSessionSave(context.userId),can_manage:!!data,accounts:await Promise.all(CHATGPT_PROVIDER_ACCOUNTS.map(key=>accountMetadata(admin,key)))};
});
async function backupBeforeChatGptSessionChange(admin:any,account:string,replacement?:string) {
 if(process.env.CHATGPT_DURABLE_HISTORY!=='1')return;
 const {data:old,error}=await admin.from('chatgpt_provider_accounts').select('status,encrypted_payload').eq('account_key',account).maybeSingle();
 if(error)throw Error('Could not check the existing ChatGPT account.');
 if(old?.status==='stored' && old.encrypted_payload) {
  const {backupChatGptSessionChange}=await import('./chatgpt-history-backup.server');
  const result=await backupChatGptSessionChange(account as ChatGptProviderAccount,old.encrypted_payload,replacement);
  if(result.failed)throw Error('Account unchanged: some chats or files could not be backed up. Paste a fresh session from the same ChatGPT account and retry. Saved history has been kept.');
 }
}
export const adminSaveChatGptSession=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(input=>accountInput.extend({session_data:z.string().min(2).max(500000)}).parse(input))
 .handler(async({data,context})=>{
 const admin=await assertSuperAdmin(context);
 const normalised=normaliseChatGptSession(data.session_data);
 const encrypted=encryptChatGptSession(normalised);
 const {startChatGptSessionSave}=await import("./chatgpt-session-save-jobs.server");
 const {saveChatGptAccountSession}=await import("./chatgpt-session-save.server");
 return startChatGptSessionSave(context.userId,data.account_key,JSON.stringify(normalised),async progress=>{
  const result=await saveChatGptAccountSession(admin,data.account_key,encrypted,context.userId,progress);
  await logAdminActivity(context,{action:"chatgpt.provider_session_replace",area:"tools",target_type:"chatgpt_provider_account",target_id:data.account_key,details:result.sameAccountRefresh?"Backend-validated same-account session refreshed; saved history and attachment records retained.":"Encrypted session replaced after backup; account launches revoked; secret values not logged."});
  if(result.sameAccountRefresh && process.env.CHATGPT_DURABLE_HISTORY==='1') {
   const {backupChatGptAccount}=await import('./chatgpt-history-backup.server');
   void backupChatGptAccount(data.account_key,encrypted,false,{preserveMissingLedger:true})
    .then(report=>logAdminActivity(context,{action:'chatgpt.provider_history_recovery',area:'tools',target_type:'chatgpt_provider_account',target_id:data.account_key,success:report.failed===0,details:`Post-refresh recovery: ${report.captured} captured, ${report.alreadySaved} already saved, ${report.failed} pending. Existing records retained.`}))
    .catch(()=>logAdminActivity(context,{action:'chatgpt.provider_history_recovery',area:'tools',target_type:'chatgpt_provider_account',target_id:data.account_key,success:false,details:'Post-refresh history/file recovery remains pending; existing records retained.'}));
  }
 });
});
export const adminGetChatGptSessionSaveStatus=createServerFn({method:"GET"}).middleware([requireSupabaseAuth])
 .inputValidator(input=>z.object({operation_id:z.string().uuid()}).parse(input))
 .handler(async({data,context})=>{
 await assertSuperAdmin(context);
 const {chatGptSessionSaveStatus}=await import("./chatgpt-session-save-jobs.server");
 return chatGptSessionSaveStatus(context.userId,data.operation_id);
});

export const adminRevokeChatGptSession=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(input=>accountInput.parse(input??{})).handler(async({data,context})=>{
 const admin=await assertSuperAdmin(context);
 const {assertChatGptSessionSaveIdle}=await import("./chatgpt-session-save-jobs.server");
 assertChatGptSessionSaveIdle(data.account_key);
 await backupBeforeChatGptSessionChange(admin,data.account_key);
 const result=data.account_key==="account_1"
 ?await admin.from("tool_authorized_sessions").update({status:"revoked",updated_at:new Date().toISOString()}).eq("tool_slug",TOOL_SLUG)
 :await admin.from("chatgpt_provider_accounts").update({status:"revoked",verified_at:null,updated_at:new Date().toISOString()}).eq("account_key",data.account_key);
 if(result.error)throw Error("Could not revoke ChatGPT account.");
 const {error}=await admin.from("chatgpt_proxy_sessions").update({status:"revoked"}).eq("provider_account_key",data.account_key).in("status",["issued","active"]);
 if(error)throw Error("Account revoked; retry to revoke its launches.");
 await logAdminActivity(context,{action:"chatgpt.provider_session_revoke",area:"tools",target_type:"chatgpt_provider_account",target_id:data.account_key,details:"Account session revoked."});
 return {ok:true};
});
export const adminVerifyChatGptAccount=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(input=>accountInput.extend({session_data:z.string().min(2).max(500000).optional()}).parse(input)).handler(async({data,context})=>{
 const admin=await assertSuperAdmin(context);
 const {data:row,error}=await admin.from("chatgpt_provider_accounts").select("encrypted_payload,status").eq("account_key",data.account_key).maybeSingle();
 const preview=!!data.session_data?.trim();
 if(!preview && (error||row?.status!=="stored"||!row.encrypted_payload))throw Error("Save this account's session first.");
 const snapshot=preview?encryptChatGptSession(normaliseChatGptSession(data.session_data!)):row.encrypted_payload;
 const {decryptChatGptSession}=await import("./chatgpt-session.server");
 const {buildChatGPTCookieHeader}=await import("./chatgpt-proxy.server");
 const {verifyChatGptAccountAccess,ChatGptBackendLoginRejectedError}=await import("./chatgpt-account-auth.server");
 const cookie=buildChatGPTCookieHeader(decryptChatGptSession(snapshot),"https://chatgpt.com/api/auth/session");
 try{await verifyChatGptAccountAccess(data.account_key,snapshot,new Headers({Cookie:cookie,"User-Agent":"Mozilla/5.0"}));}
 catch(error){
 if(error instanceof ChatGptBackendLoginRejectedError){
  if(!preview)await admin.from("chatgpt_provider_accounts").update({verified_at:null}).eq("account_key",data.account_key).eq("encrypted_payload",row.encrypted_payload);
  return {ok:false,message:(preview?"Pasted session rejected. ":"Stored session rejected. ")+error.message};
 }
 return {ok:false,message:error instanceof Error&&/expired/i.test(error.message)?"This ChatGPT login has expired (ChatGPT can no longer renew it). Sign in to ChatGPT again, then save the fresh session here.":"This ChatGPT account could not be verified. Refresh its session and retry."};}
 if(preview)return {ok:true,message:"The pasted session can access ChatGPT. Click Save / replace to connect it; the stored session has not changed."};
 const saved=await admin.from("chatgpt_provider_accounts").update({verified_at:new Date().toISOString()}).eq("account_key",data.account_key).eq("encrypted_payload",row.encrypted_payload).select("account_key").maybeSingle();
 if(saved.error||!saved.data)throw Error("Session changed during verification. Verify again.");
 await logAdminActivity(context,{action:"chatgpt.provider_session_verify",area:"tools",target_type:"chatgpt_provider_account",target_id:data.account_key,details:"Upstream authentication verified."});
 return {ok:true,message:"ChatGPT account verified."};
});
