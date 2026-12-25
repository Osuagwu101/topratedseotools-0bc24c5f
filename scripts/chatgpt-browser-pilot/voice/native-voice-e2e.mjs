// Disposable writer browser with synthetic microphone input. No provider profile is reused.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

let stdin='';for await(const chunk of process.stdin)stdin+=chunk;
const launch=JSON.parse(stdin);
assert.match(launch.launchUrl,/^https:\/\/chatgpt-pilot\.topratedseotools\.com\/__trst\/enter\?ticket=[A-Za-z0-9_-]+$/);
const audio=process.env.CHATGPT_NATIVE_QA_AUDIO;
assert(audio,'Set the synthetic WAV path.');
const profile=await mkdtemp(join(tmpdir(),'trst-native-voice-qa-'));
const port=9249;
const chrome=spawn('/usr/bin/google-chrome-stable',[
  '--headless=new','--no-first-run','--no-default-browser-check','--disable-sync','--disable-extensions',
  '--disable-dev-shm-usage','--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,
  '--user-data-dir='+profile,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
  '--use-file-for-fake-audio-capture='+audio,'--autoplay-policy=no-user-gesture-required','about:blank',
],{stdio:'ignore'});
let socket;let next=0;const pending=new Map(), network=new Map();const failed=[];let lastStats=[];const voiceErrors=[];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,ms=60000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(500);}throw Error('Timed out: '+label);}
function call(method,params={}){const id=++next;return new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>{pending.delete(id);reject(Error('Test browser command timeout: '+method));},20000);
 pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
});}
async function evaluate(expression){const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error('Test page evaluation failed');return result.result?.value;}
try {
 const page=await until(async()=>{
   if(chrome.exitCode!==null)throw Error('Disposable Chrome exited: '+chrome.exitCode);
   try {const list=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());return list.find(t=>t.type==='page');}catch{return false;}
 },'disposable browser',15000);
 socket=new WebSocket(page.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(Error('Test browser connection failed')),{once:true});});
 socket.addEventListener('message',event=>{
   const m=JSON.parse(String(event.data));
   if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error('Test browser command failed: '+m.error.message)):p.resolve(m.result);return;}
   if(m.method==='Runtime.consoleAPICalled'&&['error','warning'].includes(m.params.type)) {
     for(const arg of m.params.args??[]) {const description=arg.className==='Error'?arg.description:arg.type==='string'?arg.value:'';
       if(typeof description==='string'&&/voice|realtime|sdp/i.test(description))voiceErrors.push(description.replace(/https?:[^ \n]+/g,'[url]').slice(0,500));}
   }
   if(m.method==='Network.responseReceived'){
     const r=m.params.response;const u=new URL(r.url);
     if(u.origin==='https://chatgpt-pilot.topratedseotools.com'){
       const item={path:u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi,':id'),status:r.status,mime:r.mimeType,bytes:0};
       network.set(m.params.requestId,item);if(r.status>=400)failed.push(item);
     }
   }
   if(m.method==='Network.loadingFinished' && network.has(m.params.requestId))network.get(m.params.requestId).bytes=m.params.encodedDataLength;
 });
 await call('Page.enable');await call('Runtime.enable');await call('Network.enable');
 await call('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
   const Native=window.RTCPeerConnection;window.__trstQaPeers=[];window.__trstQaStates=[];window.__trstQaErrors=[];window.__trstQaHeaders=[];
   const originalFetch=window.fetch.bind(window);window.fetch=async(...args)=>{const response=await originalFetch(...args);if(response.url.includes('/realtime/wm')){const headers=response.headers, get=headers.get.bind(headers);headers.get=function(name){const value=get(name);window.__trstQaHeaders.push({name,present:value!==null});return value;};}return response;};window.addEventListener('error',e=>window.__trstQaErrors.push(String(e.message).replace(/https?:[^ ]+/g,'[url]').slice(0,160)));window.addEventListener('unhandledrejection',e=>window.__trstQaErrors.push(String(e.reason?.message||e.reason).replace(/https?:[^ ]+/g,'[url]').slice(0,160)));
   window.RTCPeerConnection=class extends Native {constructor(...args){super(...args);window.__trstQaPeers.push(this);this.addEventListener('connectionstatechange',()=>window.__trstQaStates.push({connection:this.connectionState,ice:this.iceConnectionState,gathering:this.iceGatheringState}));}async setRemoteDescription(description){try{return await super.setRemoteDescription(description);}catch(error){window.__trstQaErrors.push('setRemoteDescription: '+String(error.message).slice(0,200));throw error;}}};
 })();`});
 await call('Page.navigate',{url:launch.launchUrl});
 await until(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='Start Voice'&&!b.disabled)"),'native voice control',90000);
 console.log(JSON.stringify({stage:'native-voice-control-ready'}));
 await evaluate("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Start Voice'&&!b.disabled).click();true");
 await sleep(1500);
 console.log(JSON.stringify({stage:'voice-opened',controls:await evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>b.getAttribute('aria-label')||b.innerText).filter(Boolean).slice(-24)")}));
 const stats=await until(async()=>{
   const data=await evaluate(`(async()=>{const result=[];for(const pc of window.__trstQaPeers){
     const stats=await pc.getStats();let candidate=null,received=0,sent=0,energy=0;
     stats.forEach(s=>{if(s.type==='transport'&&s.selectedCandidatePairId){const p=stats.get(s.selectedCandidatePairId);candidate=stats.get(p?.localCandidateId)?.candidateType??null;}
       if(s.type==='inbound-rtp'&&s.kind==='audio'){received+=s.packetsReceived||0;energy+=s.totalAudioEnergy||0;}
       if(s.type==='outbound-rtp'&&s.kind==='audio')sent+=s.packetsSent||0;});
     result.push({connection:pc.connectionState,candidate,received,sent,energy});}return result;})()`);
   lastStats=data;
   if(data.some(s=>s.connection==='connected' && s.candidate==='relay' && s.received>0 && s.sent>0 && s.energy>0))return data;
   return false;
 },'real native relay audio',60000);
 console.log(JSON.stringify({nativeProviderVoice:'passed',syntheticMicrophone:true,stats,voiceRoutes:[...network.values()].filter(r=>/voice|realtime|transcrib|synthes/.test(r.path))}));
} catch(error){
 const nativeCode=[];
 for(const [requestId,item] of network){if(/javascript/.test(item.mime)&&item.status===200){
  const body=await call('Network.getResponseBody',{requestId}).catch(()=>null);if(!body||body.base64Encoded)continue;
  const at=body.body.indexOf('/realtime/wm');if(at>=0)nativeCode.push({path:item.path,snippet:body.body.slice(Math.max(0,at-1800),at+3000)});
 }}
 console.log(JSON.stringify({nativeCode,voiceErrors}));
 console.log(JSON.stringify({nativeProviderVoice:'failed',reason:String(error.message),lastStats,browserDiagnostics:socket?.readyState===WebSocket.OPEN?await evaluate("({states:window.__trstQaStates,headers:window.__trstQaHeaders,errors:window.__trstQaErrors,alerts:[...document.querySelectorAll('[role=alert],[role=dialog]')].map(e=>e.innerText.slice(0,250))})").catch(()=>null):null,failedRoutes:failed.slice(-20),voiceRoutes:[...network.values()].filter(r=>/voice|realtime|transcrib|synthes/.test(r.path)),peerStates:socket?.readyState===WebSocket.OPEN?await evaluate("window.__trstQaPeers.map(p=>({connection:p.connectionState,ice:p.iceConnectionState,gathering:p.iceGatheringState,signaling:p.signalingState,policy:p.getConfiguration().iceTransportPolicy}))").catch(()=>[]):[],controls:socket?.readyState===WebSocket.OPEN?await evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>b.getAttribute('aria-label')||b.innerText).filter(Boolean).slice(-24)").catch(()=>[]):[]}));
 process.exitCode=1;
} finally {
 if(socket?.readyState===WebSocket.OPEN)await call('Browser.close').catch(()=>{});
 socket?.close();chrome.kill('SIGTERM');
 await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),sleep(5000)]);
 if(chrome.exitCode===null)chrome.kill('SIGKILL');
 await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
