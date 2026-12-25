import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { issuePilotVoiceConfiguration, pilotVoiceBootstrap } from "../../../src/lib/chatgpt-pilot-voice-policy";
const runtime = process.env.CHATGPT_MEDIA_TEST_RUNTIME;
if(!runtime) throw Error("Set CHATGPT_MEDIA_TEST_RUNTIME to the separate test dependency directory.");
const require = createRequire(join(runtime,"package.json"));
const Turn = require("node-turn");

process.env.CHATGPT_PILOT_TURN_URLS="turn:voice-pilot.topratedseotools.com:3478?transport=udp";
process.env.CHATGPT_PILOT_TURN_SECRET="local-only-test-secret".padEnd(40,"x");
const config=issuePilotVoiceConfiguration()!;
const credentials=config.iceServers[0];
config.iceServers[0].urls="turn:127.0.0.1:41946?transport=udp";
const turn = new Turn({
  listeningPort:41946, listeningIps:["127.0.0.1"],relayIps:["127.0.0.1"],
  minPort:56000,maxPort:56020,authMech:"long-term",
  credentials:{[credentials.username!]:credentials.credential},
  debugLevel:"OFF",
});
turn.start();
let finish: (value:any)=>void;
const completed = new Promise<any>(resolve=>{finish=resolve;});
const fixture=Bun.serve({
  hostname:"127.0.0.1",port:0,
  async fetch(request){
    if(new URL(request.url).pathname==="/result"){
      finish(await request.json());return new Response("ok");
    }
    return new Response('<html><body><script>'+pilotVoiceBootstrap(config,"")+'</script><script>'+String.raw`
(async()=>{
const peers=[new RTCPeerConnection({iceTransportPolicy:"all",iceServers:[]}),new RTCPeerConnection({iceTransportPolicy:"all"})];
try {
const context = new AudioContext();
await context.resume();
for(const pc of peers){
 const osc=context.createOscillator(),dest=context.createMediaStreamDestination();
 osc.connect(dest);osc.start();pc.addTrack(dest.stream.getAudioTracks()[0],dest.stream);
 pc.ontrack=e=>{const audio=new Audio();audio.srcObject=e.streams[0];audio.play();};
}
const pending=[[],[]];
const iceErrors=[];
peers.forEach(pc=>pc.onicecandidateerror=e=>iceErrors.push({code:e.errorCode,text:e.errorText}));
peers.forEach((pc,i)=>pc.onicecandidate=e=>{
 if(e.candidate){
  const other=peers[1-i];
  if(other.remoteDescription)other.addIceCandidate(e.candidate);
  else pending[1-i].push(e.candidate);
 }
});
await peers[0].setLocalDescription(await peers[0].createOffer());
await peers[1].setRemoteDescription(peers[0].localDescription);
for(const c of pending[1])await peers[1].addIceCandidate(c);
await peers[1].setLocalDescription(await peers[1].createAnswer());
await peers[0].setRemoteDescription(peers[1].localDescription);
for(const c of pending[0])await peers[0].addIceCandidate(c);
let lastResult;
for(let attempt=0;attempt<120;attempt++){
 await new Promise(r=>setTimeout(r,100));
 const result=[];
 for(const pc of peers){
  const stats=await pc.getStats();
  const pair=[...stats.values()].find(x=>x.type==="candidate-pair"&&x.state==="succeeded"&&x.nominated);
  const audio=[...stats.values()].find(x=>x.type==="inbound-rtp"&&x.kind==="audio");
  result.push({state:pc.connectionState,candidate:pair?stats.get(pair.localCandidateId)?.candidateType:null,
    packets:audio?.packetsReceived||0,energy:audio?.totalAudioEnergy||0,gathering:pc.iceGatheringState,iceErrors});
 }
 lastResult=result;
 if(result.every(x=>x.candidate==="relay"&&x.packets>10&&x.energy>0)){
  await fetch("/result",{method:"POST",body:JSON.stringify({ok:true,result})});return;
 }
}
throw Error("Audio was not received: "+JSON.stringify(lastResult));
}catch(error){await fetch("/result",{method:"POST",body:JSON.stringify({ok:false,error:String(error)})});}
finally{peers.forEach(x=>x.close());}
})();
`+'</script></body></html>',{headers:{"Content-Type":"text/html"}});
  },
});
const profile=await mkdtemp(join(tmpdir(),"trst-voice-fixture-"));
const child=spawn(process.env.CHATGPT_MEDIA_TEST_BROWSER || "/usr/bin/google-chrome-stable",[
 "--headless","--no-sandbox","--no-zygote","--single-process","--disable-gpu","--disable-software-rasterizer",
 "--disable-background-networking","--no-proxy-server","--no-first-run","--remote-debugging-port=0",
 "--autoplay-policy=no-user-gesture-required","--user-data-dir="+profile,"about:blank",
],{stdio:["ignore","ignore","pipe"]});
let diagnostic="";
child.stderr?.on("data",chunk=>{diagnostic+=String(chunk);});
try{
 const deadline=Date.now()+7000;
 let port;
 while(!port&&Date.now()<deadline){
  port=diagnostic.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  if(!port)await new Promise(r=>setTimeout(r,75));
 }
 assert(port,"Local Chromium control did not start");
 const response=await fetch("http://127.0.0.1:"+port+"/json/new?"+fixture.url,{method:"PUT"});
 assert(response.ok);
 const timer = setTimeout(()=>finish({ok:false,error:"Fixture timeout"}),20000);
 const result=await completed;
 clearTimeout(timer);
 assert(result.ok,JSON.stringify(result));
 console.log(JSON.stringify(result));
}finally{
 child.kill();
 for(const allocation of Object.values(turn.allocations) as any[]){
  clearTimeout(allocation.timer);
  for(const socket of allocation.sockets)try{socket.close();}catch{}
 }
 turn.stop();fixture.stop(true);
 await new Promise(resolve=>setTimeout(resolve,300));
 await rm(profile,{recursive:true,force:true});
}

// This standalone fixture owns the process. Third-party TURN nonce timers outlive stop().
process.exit(0);
