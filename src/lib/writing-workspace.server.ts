import {createHmac} from "node:crypto";
import {getCookie,getRequest,setCookie} from "@tanstack/react-start/server";
import {supabaseAdmin} from "@/integrations/supabase/client.server";
import {WRITING_WORKSPACE_SUSPENDED} from "./writing-workspace-policy";
export const workspaceDb=supabaseAdmin as any;
const DEVICE_COOKIE="__Host-trst_private_drafts_device";
export async function requireWritingWorkspace(userId:string){
 let fingerprint=getCookie(DEVICE_COOKIE);
 if(!fingerprint||!/^[a-f0-9]{32}$/.test(fingerprint)){
  const token=getRequest().headers.get("authorization")??"",secret=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!secret||!token.startsWith("Bearer "))throw Error("Could not prepare this workspace device.");
  // Stable for concurrent first-load requests. The authenticated middleware
  // validates the bearer token before this server-only helper is reached.
  let identity=token;
  try{const claims=JSON.parse(Buffer.from(token.slice(7).split(".")[1],"base64url").toString("utf8"));if(typeof claims.session_id==="string")identity=claims.session_id;}catch{}
  fingerprint=createHmac("sha256",secret).update("private-drafts:"+userId+":"+identity).digest("hex").slice(0,32);
  setCookie(DEVICE_COOKIE,fingerprint,{path:"/",httpOnly:true,secure:true,sameSite:"lax",maxAge:31536000});
 }
 const result=await workspaceDb.rpc("writing_workspace_register_device",{_user:userId,_device:fingerprint});
 if(result.error)throw Error("Could not verify private workspace access.");
 if(result.data!==true)throw Error(WRITING_WORKSPACE_SUSPENDED);
 return fingerprint;
}
