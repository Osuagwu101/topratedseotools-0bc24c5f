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
let socket;let next=0;const pending=new Map(), network=new Map();const failed=[];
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
   const Native=window.RTCPeerConnection;window.__trstQaPeers=[];
   window.RTCPeerConnection=class extends Native {constructor(...args){super(...args);window.__trstQaPeers.push(this);}};
 })();`});
 await call('Page.navigate',{url:launch.launchUrl});
 await until(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='Dictate'&&!b.disabled)"),'native dictate control',90000);
 await evaluate("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Dictate'&&!b.disabled).click();true");
 await sleep(12000);
 console.log(JSON.stringify({stage:'native-dictation-recorded',controls:await evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>b.getAttribute('aria-label')||b.innerText).filter(Boolean).slice(-15)")}));
 const submit=await evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>b.getAttribute('aria-label')).find(s=>/^(Submit|Submit recording|Stop recording|Stop dictation)$/.test(s||''))");
 assert(submit,'Native recording submission control must be observed');
 await evaluate("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==="+JSON.stringify(submit)+").click();true");
 await until(()=>evaluate("!!([...document.querySelectorAll('textarea,[role=textbox],[contenteditable=true]')].find(e=>e.offsetParent!==null&&!e.disabled))?.innerText.trim()"),'native dictation text',60000);
 const result=await evaluate("({chars:([...document.querySelectorAll('textarea,[role=textbox],[contenteditable=true]')].find(e=>e.offsetParent!==null&&!e.disabled)).innerText.trim().length,syntheticSpeechRecognized:/synthetic|pilot|test|hello/i.test(([...document.querySelectorAll('textarea,[role=textbox],[contenteditable=true]')].find(e=>e.offsetParent!==null&&!e.disabled)).innerText)})");
 assert(result.syntheticSpeechRecognized,'Dictation must transcribe the synthetic speech');
 console.log(JSON.stringify({nativeDictation:'passed',...result,dictationRoutes:[...network.values()].filter(r=>/transcrib|audio|dictat/.test(r.path))}));
} catch(error){
 console.log(JSON.stringify({nativeDictation:'failed',reason:String(error.message),failedRoutes:failed.slice(-20),voiceRoutes:[...network.values()].filter(r=>/voice|realtime|transcrib|synthes/.test(r.path)),controls:socket?.readyState===WebSocket.OPEN?await evaluate("[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>b.getAttribute('aria-label')||b.innerText).filter(Boolean).slice(-24)").catch(()=>[]):[]}));
 process.exitCode=1;
} finally {
 if(socket?.readyState===WebSocket.OPEN)await call('Browser.close').catch(()=>{});
 socket?.close();chrome.kill('SIGTERM');
 await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),sleep(5000)]);
 if(chrome.exitCode===null)chrome.kill('SIGKILL');
 await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
