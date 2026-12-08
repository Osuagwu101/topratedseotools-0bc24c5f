import {useEffect,useState} from "react";
import {useMutation,useQuery,useQueryClient} from "@tanstack/react-query";
import {toast} from "sonner";
import {Card,CardHeader,CardTitle,CardDescription,CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {adminGetOneClickDevices,adminSetOneClickDeviceLimit,adminResetOneClickDevices} from "@/lib/oneclick-device-controls.functions";
type Tool="quillbot"|"claude"|"grammarly";
const names={quillbot:"QuillBot",claude:"Claude",grammarly:"Grammarly"};
export function OneClickDeviceControlsCard({userId}:{userId:string}){
 const cache=useQueryClient(),key=["oneclick-devices",userId];
 const query=useQuery({queryKey:key,queryFn:()=>adminGetOneClickDevices({data:{userId}})});
 const [limits,setLimits]=useState<Partial<Record<Tool,number>>>({});
 useEffect(()=>{setLimits(Object.fromEntries((query.data??[]).map(row=>[row.tool,row.device_limit])));},[query.data]);
 const save=useMutation({mutationFn:(tool:Tool)=>adminSetOneClickDeviceLimit({data:{userId,tool,device_limit:limits[tool]??2}}),onSuccess:()=>{toast.success("Device limit saved");cache.invalidateQueries({queryKey:key});},onError:(e:Error)=>toast.error(e.message)});
 const reset=useMutation({mutationFn:(tool:Tool)=>adminResetOneClickDevices({data:{userId,tool}}),onSuccess:()=>{toast.success("Tool devices cleared and access reactivated");cache.invalidateQueries({queryKey:key});},onError:(e:Error)=>toast.error(e.message)});
 return <Card><CardHeader><CardTitle>OneClick device limits</CardTitle><CardDescription>Default: 2 devices per customer, per tool. Exceeding the limit suspends only that tool and revokes its sessions. ChatGPT and StealthWriter limits remain in their controls above.</CardDescription></CardHeader><CardContent className="space-y-4">
 {query.isPending&&<p>Loading device controls…</p>}
 {query.error&&<p role="alert">{(query.error as Error).message}</p>}
 {query.data?.map(row=><div key={row.tool} className="flex flex-wrap items-center gap-3 rounded border p-3">
 <div className="min-w-32"><strong>{names[row.tool]}</strong><p className="text-xs text-muted-foreground">{row.registered} registered · {row.status}</p></div>
 <label className="text-sm">Device limit<Input aria-label={names[row.tool]+" device limit"} type="number" min={1} max={50} className="w-24" value={limits[row.tool]??2} onChange={e=>setLimits(v=>({...v,[row.tool]:Number(e.target.value)}))}/></label>
 <Button disabled={save.isPending||!Number.isInteger(limits[row.tool])||(limits[row.tool]??0)<1||(limits[row.tool]??11)>10} onClick={()=>save.mutate(row.tool)}>Save limit</Button>
 <Button variant="outline" disabled={reset.isPending} onClick={()=>{if(window.confirm("Clear this customer's "+names[row.tool]+" devices and reactivate only that tool?"))reset.mutate(row.tool);}}>Reset devices &amp; reactivate</Button>
 </div>)}
 </CardContent></Card>;
}
