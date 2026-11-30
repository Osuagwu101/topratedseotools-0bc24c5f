import {createHmac,randomBytes} from "node:crypto";
import {supabaseAdmin} from "@/integrations/supabase/client.server";
import {createOneClickDeviceGuard} from "./oneclick-device-policy";
export const oneClickDevices=createOneClickDeviceGuard(async(tool,user,fingerprint,session)=>{
 const {data,error}=await (supabaseAdmin as any).rpc("register_oneclick_device",{_tool:tool,_user_id:user,_fingerprint:fingerprint,_session_id:session});
 if(error)throw new Error("Device verification is temporarily unavailable.");
 return data===true;
},(request,tool)=>{
 // Existing tabs can issue parallel requests during rollout. Reuse a stable,
 // server-keyed identity until the browser has received its first device cookie.
 const name=tool==="claude"?"trst_claude_proxy":"trst_gr_proxy";
 const cookie=(request.headers.get("cookie")??"").split(";").map(v=>v.trim()).find(v=>v.startsWith(name+"="));
 const token=cookie?.slice(cookie.indexOf("=")+1);
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 return token&&key?createHmac("sha256",key).update(tool+":"+token).digest("hex").slice(0,32):randomBytes(16).toString("hex");
});
