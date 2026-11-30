import {createServerFn} from "@tanstack/react-start";
import {z} from "zod";
import {requireSupabaseAuth} from "@/integrations/supabase/auth-middleware";
import {logAdminActivity} from "@/lib/admin-audit.server";
const tool=z.enum(["quillbot","claude","grammarly"]);
const input=z.object({userId:z.string().uuid(),tool});
async function admin(context:any){
 const {data,error}=await context.supabase.rpc("has_role",{_user_id:context.userId,_role:"admin"});
 if(error||!data)throw new Error("Forbidden");
 return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}
export const adminGetOneClickDevices=createServerFn({method:"GET"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>z.object({userId:z.string().uuid()}).parse(v))
 .handler(async({data,context})=>{
 const db=await admin(context);
 return Promise.all(tool.options.map(async(slug)=>{
  const controls=slug==="quillbot"?db.from("quillbot_user_controls").select("device_limit,status").eq("user_id",data.userId):db.from("oneclick_device_controls").select("device_limit,status").eq("tool_slug",slug).eq("user_id",data.userId);
  const {data:row,error}=await controls.maybeSingle();if(error)throw Error("Could not load device controls.");
  const devices=slug==="quillbot"?db.from("quillbot_devices").select("id",{head:true,count:"exact"}).eq("user_id",data.userId):db.from("oneclick_registered_devices").select("user_id",{head:true,count:"exact"}).eq("tool_slug",slug).eq("user_id",data.userId);
  const result=await devices;if(result.error)throw Error("Could not load registered devices.");
  return {tool:slug,device_limit:row?.device_limit??2,status:row?.status??"active",registered:result.count??0};
 }));
});
export const adminSetOneClickDeviceLimit=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>input.extend({device_limit:z.number().int().min(1).max(10)}).parse(v))
 .handler(async({data,context})=>{
 const db=await admin(context);
 const row={user_id:data.userId,device_limit:data.device_limit,updated_at:new Date().toISOString()};
 const result=data.tool==="quillbot"?await db.from("quillbot_user_controls").upsert(row,{onConflict:"user_id"}):await db.from("oneclick_device_controls").upsert({...row,tool_slug:data.tool},{onConflict:"tool_slug,user_id"});
 if(result.error)throw Error("Could not save device limit.");
 await logAdminActivity(context,{action:"oneclick.device_limit_update",area:"customers",target_type:"user",target_id:data.userId,details:data.tool+" device limit="+data.device_limit});
 return {ok:true};
});
export const adminResetOneClickDevices=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
 .inputValidator(v=>input.parse(v)).handler(async({data,context})=>{
 const db=await admin(context);
 const {error}=await db.rpc("reset_oneclick_tool_devices",{_tool:data.tool,_user_id:data.userId});
 if(error)throw Error("Could not reset tool devices.");
 await logAdminActivity(context,{action:"oneclick.devices_reset",area:"customers",target_type:"user",target_id:data.userId,details:data.tool+" devices cleared and tool access reactivated"});
 return {ok:true};
});
