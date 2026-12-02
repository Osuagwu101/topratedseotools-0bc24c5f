import {createServerFn} from "@tanstack/react-start";
import {requireSupabaseAuth} from "@/integrations/supabase/auth-middleware";
export const startJenniProxyLaunch=createServerFn({method:"POST"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const {createJenniProxyLaunch}=await import("./jenni-proxy.server");return createJenniProxyLaunch(context.userId);
});
export const startJenniAdminPreview=createServerFn({method:"POST"}).middleware([requireSupabaseAuth]).handler(async({context})=>{
 const {data,error}=await context.supabase.rpc("is_super_admin",{_user_id:context.userId});if(error||data!==true)throw new Error("Super Admin access required.");
 const {createJenniAdminPreview}=await import("./jenni-proxy.server");return createJenniAdminPreview(context.userId);
});
