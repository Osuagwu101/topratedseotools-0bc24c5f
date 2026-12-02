import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { supabaseAdmin } from "@/integrations/supabase/client.server";
type Context = {supabase:typeof supabaseAdmin;userId:string};
async function admin(context:Context) {
  const {data,error}=await context.supabase.rpc("is_super_admin",{_user_id:context.userId});
  if(error||data!==true)throw new Error("Super Admin access required.");
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}
export const getJenniSessionStatus=createServerFn({method:"GET"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const db=await admin(context);
 const {data,error}=await db.from("jenni_authorized_sessions").select("status,updated_at,verified_at,expires_at").eq("slot","primary").maybeSingle();
 if(error)throw new Error("Could not read Jenni connection status.");
 return {stored:data?.status==="verified",updatedAt:data?.updated_at??null,verifiedAt:data?.verified_at??null,expiresAt:data?.expires_at??null,writerReady:false};
});
export const saveJenniSession=createServerFn({method:"POST"}).middleware([requireSupabaseAuth]).inputValidator((input)=>z.object({session:z.string().trim().min(2).max(131072)}).parse(input)).handler(async({data,context})=>{
 const db=await admin(context);
 const {verifyAndNormalizeJenniSession,encryptJenniSession}=await import("./jenni-session.server");
 const session=await verifyAndNormalizeJenniSession(data.session);
 const {createHash}=await import("node:crypto");const identity=createHash("sha256").update("jenni:"+session.uid).digest("hex");
 const {error}=await db.from("jenni_authorized_sessions").upsert({slot:"primary",status:"verified",encrypted_payload:encryptJenniSession(session),identity_hash:identity,updated_by:context.userId,updated_at:new Date().toISOString(),verified_at:new Date().toISOString(),expires_at:new Date(session.expiresAt).toISOString()},{onConflict:"slot"});
 if(error)throw new Error("Could not save the verified Jenni login.");
 const revoked=await db.from("jenni_proxy_sessions").update({status:"revoked"}).in("status",["issued","active"]);
 if(revoked.error)throw new Error("Jenni login saved, but old launch sessions could not be revoked. Keep writer access disabled and try again.");
 return {ok:true,message:"Jenni login verified and saved. The document-isolation test must pass before writer activation."};
});
export const verifyStoredJenniSession=createServerFn({method:"POST"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const db=await admin(context);const {data,error}=await db.from("jenni_authorized_sessions").select("encrypted_payload,status").eq("slot","primary").maybeSingle();
 if(error)throw new Error("Could not read the saved Jenni session.");
 if(data?.status!=="verified"||!data.encrypted_payload)return {ok:false,message:"No verified Jenni login is saved."};
 try{
  const {decryptJenniSession,verifyAndNormalizeJenniSession,encryptJenniSession}=await import("./jenni-session.server");
  const session=await verifyAndNormalizeJenniSession(JSON.stringify(decryptJenniSession(data.encrypted_payload)));
  const {error:updateError}=await db.from("jenni_authorized_sessions").update({encrypted_payload:encryptJenniSession(session),verified_at:new Date().toISOString(),expires_at:new Date(session.expiresAt).toISOString()}).eq("slot","primary").eq("encrypted_payload",data.encrypted_payload);
  if(updateError)throw new Error("Jenni login verified, but its renewal could not be saved.");
  return {ok:true,message:"Jenni login is valid. Writer activation is pending the document-isolation test."};
 }catch(error){return {ok:false,message:error instanceof Error?error.message:"Jenni did not accept this login."};}
});
export const removeJenniSession=createServerFn({method:"POST"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const db=await admin(context);
 const revoked=await db.from("jenni_proxy_sessions").update({status:"revoked"}).in("status",["issued","active"]);if(revoked.error)throw new Error("Could not revoke Jenni launch sessions.");
 const {error}=await db.from("jenni_authorized_sessions").update({status:"removed",encrypted_payload:null,verified_at:null,expires_at:null,updated_at:new Date().toISOString(),updated_by:context.userId}).eq("slot","primary");
 if(error)throw new Error("Could not remove the saved Jenni login.");return {ok:true};
});
