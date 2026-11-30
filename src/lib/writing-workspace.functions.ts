import {createServerFn} from "@tanstack/react-start";
import {z} from "zod";
import {requireSupabaseAuth} from "@/integrations/supabase/auth-middleware";
import {logAdminActivity} from "@/lib/admin-audit.server";
import type {PrivateDraft} from "./writing-workspace-policy";
const userInput=z.object({userId:z.string().uuid()});
async function admin(context:any){
 const r=await context.supabase.rpc("has_role",{_user_id:context.userId,_role:"admin"});
 if(r.error||r.data!==true)throw Error("Forbidden");
 return(await import("./writing-workspace.server")).workspaceDb;
}
/** Local draft storage only. This module has no provider URL, session or forwarding path. */
export const getPrivateWritingWorkspace=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>z.object({page:z.number().int().min(0).max(100000).default(0)}).parse(v??{})).handler(async({data,context})=>{
 const {workspaceDb:db,requireWritingWorkspace}=await import("./writing-workspace.server");await requireWritingWorkspace(context.userId);
 const [drafts,controls]=await Promise.all([
  db.from("writing_workspace_drafts").select("id,title,revision,created_at,updated_at",{count:"exact"}).eq("user_id",context.userId).order("updated_at",{ascending:false}).order("id",{ascending:true}).range(data.page*25,data.page*25+24),
  db.from("writing_workspace_controls").select("device_limit,status").eq("user_id",context.userId).single()
 ]);
 if(drafts.error||controls.error||!Number.isInteger(drafts.count))throw Error("Could not load your private drafts.");
 return{drafts:(drafts.data??[]) as Omit<PrivateDraft,"body">[],total:drafts.count as number,page:data.page,device_limit:controls.data.device_limit as number};
});
export const getPrivateWritingDraft=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>z.object({id:z.string().uuid()}).parse(v)).handler(async({data,context})=>{
 const {workspaceDb:db,requireWritingWorkspace}=await import("./writing-workspace.server");await requireWritingWorkspace(context.userId);
 const r=await db.from("writing_workspace_drafts").select("id,title,body,revision,created_at,updated_at").eq("id",data.id).eq("user_id",context.userId).maybeSingle();
 if(r.error||!r.data)throw Error("Draft not found.");return r.data as PrivateDraft;
});
export const savePrivateWritingDraft=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>z.object({id:z.string().uuid(),title:z.string().trim().min(1).max(160),body:z.string().max(200000),revision:z.number().int().min(0)}).parse(v)).handler(async({data,context})=>{
 const {workspaceDb:db,requireWritingWorkspace}=await import("./writing-workspace.server"),fingerprint=await requireWritingWorkspace(context.userId);
 const r=await db.rpc("writing_workspace_save_draft",{_user:context.userId,_device:fingerprint,_id:data.id,_title:data.title,_body:data.body,_revision:data.revision});
 if(r.error)throw Error("Your draft could not be saved. Your text is still in the editor.");
 if(!r.data?.ok)throw Error(r.data?.code==="conflict"?"This draft changed in another tab. Download your current text before reopening the saved version.":"Workspace access is unavailable. Your text is still in the editor.");
 return r.data.draft as PrivateDraft;
});
export const adminGetWritingWorkspaceControls=createServerFn({method:"GET"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>userInput.parse(v)).handler(async({data,context})=>{
 const db=await admin(context),[controls,devices]=await Promise.all([db.from("writing_workspace_controls").select("device_limit,daily_processing_limit,status").eq("user_id",data.userId).maybeSingle(),db.from("writing_workspace_devices").select("fingerprint",{count:"exact",head:true}).eq("user_id",data.userId)]);
 if(controls.error||devices.error)throw Error("Could not load workspace controls.");
 return{device_limit:Number(controls.data?.device_limit??2),daily_processing_limit:Number(controls.data?.daily_processing_limit??25),status:String(controls.data?.status??"active"),registered:Number(devices.count??0)};
});
export const adminSetWritingWorkspaceControls=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>userInput.extend({device_limit:z.number().int().min(1).max(10),daily_processing_limit:z.number().int().min(1).max(10000),status:z.enum(["active","suspended"])}).parse(v)).handler(async({data,context})=>{
 const db=await admin(context),r=await db.rpc("writing_workspace_set_controls",{_user:data.userId,_limit:data.device_limit,_daily:data.daily_processing_limit,_status:data.status});if(r.error)throw Error("Could not save workspace controls.");
 await logAdminActivity(context,{action:"private_workspace.controls_update",area:"customers",target_type:"user",target_id:data.userId,details:JSON.stringify({device_limit:data.device_limit,daily_processing_limit:data.daily_processing_limit,status:data.status})});return{ok:true};
});
export const adminResetWritingWorkspaceDevices=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>userInput.parse(v)).handler(async({data,context})=>{
 const db=await admin(context),r=await db.rpc("writing_workspace_reset_devices",{_user:data.userId});if(r.error)throw Error("Could not reset workspace devices.");
 await logAdminActivity(context,{action:"private_workspace.devices_reset",area:"customers",target_type:"user",target_id:data.userId,details:"Private draft workspace devices reset. Saved drafts and all other tools were preserved."});return{ok:true};
});
