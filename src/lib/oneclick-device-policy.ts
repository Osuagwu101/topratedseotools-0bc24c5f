import {randomBytes} from "node:crypto";
export type DeviceTool = "claude" | "grammarly";
export const DEVICE_DEFAULT_LIMIT = 2;
export const DEVICE_LIMIT_MESSAGE = "This tool's access is suspended because the device limit was exceeded. Please contact Admin.";
type Register = (tool:DeviceTool,user:string,fingerprint:string,session:string)=>Promise<boolean>;
export function createOneClickDeviceGuard(register:Register, random: (request:Request,tool:DeviceTool)=>string=()=>randomBytes(16).toString("hex")){
 const states=new WeakMap<Request,{fingerprint:string,fresh:boolean,used:boolean,denied:boolean}>();
 function state(request:Request,tool:DeviceTool){
   let value=states.get(request);if(value)return value;
   const cookie=(request.headers.get("cookie")??"").split(";").map(v=>v.trim()).find(v=>v.startsWith("trst_"+tool+"_device="));
   const raw=cookie?.slice(cookie.indexOf("=")+1);
   const valid=!!raw&&/^[a-f0-9]{32}$/.test(raw);
   value={fingerprint:valid?raw!:random(request,tool),fresh:!valid,used:false,denied:false};states.set(request,value);return value;
 }
 return {
   async check(request:Request,tool:DeviceTool,user:string,session:string){
     const value=state(request,tool);value.used=true;
     const ok=await register(tool,user,value.fingerprint,session);if(!ok)value.denied=true;return ok;
   },
   async wrap(request:Request,tool:DeviceTool,handle:()=>Promise<Response>){
     const value=state(request,tool);
     let response=await handle();
     if(value.denied)response=new Response(DEVICE_LIMIT_MESSAGE,{status:403,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"}});
     if(value.fresh&&value.used){
       const headers=new Headers(response.headers);
       headers.append("Set-Cookie","trst_"+tool+"_device="+value.fingerprint+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000");
       response=new Response(response.body,{status:response.status,statusText:response.statusText,headers});
     }
     return response;
   }
 };
}
