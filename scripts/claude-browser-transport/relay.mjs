import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ORIGIN = 'https://claude.ai';
const BINDING = 'trstRelayData';
const passHeaders = new Set(["anthropic-client-build", "x-organization-uuid", "connect-accept-encoding", "connect-content-encoding", "connect-protocol-version", "connect-timeout-ms",'accept','accept-language','content-type','range','if-none-match','if-modified-since','anthropic-client-sha','anthropic-client-version','anthropic-client-platform']);
export function validateRelayRequest(input) {
  if (!input || typeof input.path !== 'string' || input.path.length > 8192 || !input.path.startsWith('/') || input.path.startsWith('//')) throw Error('path');
  const decoded = decodeURIComponent(input.path.split('?')[0]);
  if (/[\\\x00-\x1f]/.test(decoded) || decoded.startsWith('//') || decoded.split('/').some(p=>p==='.'||p==='..')) throw Error('path');
  const url = new URL(input.path,ORIGIN);
  if (url.origin !== ORIGIN || url.username || url.password || url.hash) throw Error('origin');
  if (/^\/(?:cdn-cgi|login|logout|settings|__host|__browser)(?:\/|$)/.test(url.pathname) || /^\/(?:api|edge-api)\/(?:auth|logout|session)(?:\/|$)/.test(url.pathname)) throw Error('route');
  const method=String(input.method??'GET').toUpperCase();
  if (!['GET','HEAD','POST','PUT'].includes(method)) throw Error('method');
  const headers={};
  for (const [name,value] of Object.entries(input.headers??{})) {
    if(passHeaders.has(name.toLowerCase()) && typeof value==='string' && value.length<16384 && !/[\r\n]/.test(value)) headers[name.toLowerCase()]=value;
  }
  const body=typeof input.body==='string'?input.body:undefined;
  const bodyBase64=typeof input.bodyBase64==='string'?input.bodyBase64:undefined;
  if(body && bodyBase64)throw Error('body');
  if(body && Buffer.byteLength(body)>25*1024*1024)throw Error('body');
  if(bodyBase64 && (!/^[A-Za-z0-9+/]*={0,2}$/.test(bodyBase64) || bodyBase64.length%4 || Buffer.byteLength(bodyBase64,'base64')>25*1024*1024))throw Error('body');
  if((body||bodyBase64) && ['GET','HEAD'].includes(method))throw Error('body');
  if(url.pathname.startsWith('/claudeai-rpc/') && (method!=='POST' || !/^\/claudeai-rpc\/anthropic\.bard\.api\.v1alpha\.ConversationService\/(GetNewConversationDefaults|StreamTimeline|PerformAction)$/.test(url.pathname)))throw Error('route');
  return {url:url.href,method,headers,body,bodyBase64};
}

/* Dictation and Read Aloud: only Claude's speech-to-text and text-to-speech sockets may be opened through the browser. */
export function validateVoicePath(path) {
  if (typeof path !== 'string' || path.length > 2048) throw Error('voice path');
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN || url.hash || !/^\/api\/ws\/(?:speech_to_text|text_to_speech)\/[a-z0-9_]{1,64}$/.test(url.pathname)) throw Error('voice path');
  return url.pathname + url.search;
}
export function validateVoiceFrames(frames) {
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > 64) throw Error('frames');
  let size = 0;
  for (const f of frames) {
    if (!f || (f.t !== 'text' && f.t !== 'bin') || typeof f.d !== 'string') throw Error('frame');
    if (f.t === 'bin' && (!/^[A-Za-z0-9+/]*={0,2}$/.test(f.d) || f.d.length % 4)) throw Error('frame');
    size += f.d.length;
  }
  if (size > 4 * 1024 * 1024) throw Error('frames');
  return frames.map(f => ({ t: f.t, d: f.d }));
}

const SAME_SITE={lax:'Lax',strict:'Strict',none:'None',no_restriction:'None'};
export function validateSessionCookies(input) {
  const list=input?.cookies;
  if(!Array.isArray(list) || list.length<1 || list.length>150) throw Error('cookies');
  const out=[];
  for(const c of list){
    if(!c || typeof c!=='object') throw Error('cookie');
    const name=typeof c.name==='string'?c.name:'';const value=typeof c.value==='string'?c.value:'';
    const domain=typeof c.domain==='string'?c.domain.trim().toLowerCase():'';const host=domain.replace(/^\./,'');
    if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(name) || !value || value.length>128000 || /[;\r\n\x00]/.test(value)) throw Error('cookie');
    if(host!=='claude.ai' && !host.endsWith('.claude.ai')) throw Error('domain');
    const path=typeof c.path==='string' && c.path.startsWith('/') && c.path.length<1024 ? c.path : '/';
    const cookie={name,value,domain,path,secure:true,httpOnly:c.httpOnly===true};
    const sameSite=SAME_SITE[String(c.sameSite??'').toLowerCase()];
    if(sameSite) cookie.sameSite=sameSite;
    if(typeof c.expires==='number' && Number.isFinite(c.expires) && c.expires>0) cookie.expires=c.expires;
    // A sessionKey without an expiry would be dropped whenever Chrome restarts.
    else if(name==='sessionKey') cookie.expires=Math.floor(Date.now()/1000)+30*86400;
    out.push(cookie);
  }
  if(!out.some(c=>c.name==='sessionKey')) throw Error('sessionKey');
  return out;
}

/* Replace the Claude login in this private browser profile with pasted cookies. */
export async function applyBrowserSession(cookies,{cdpPort=process.env.CLAUDE_BROWSER_CDP_PORT || '9225'}={}) {
  const base=`http://127.0.0.1:${cdpPort}`;
  let targets=await fetch(`${base}/json/list`,{signal:AbortSignal.timeout(5000)}).then(r=>r.json());
  let target=targets.find(t=>t.type==='page' && /^https:\/\/claude\.ai(\/|$)/.test(t.url)) ?? targets.find(t=>t.type==='page');
  if(!target) target=await fetch(`${base}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(5000)}).then(r=>r.json());
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('browser connection timeout')),5000);
    socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('browser connection failed'));},{once:true});
  });
  let nextId=0;const pending=new Map();let loaded=null;
  socket.addEventListener('message',event=>{
    const m=JSON.parse(String(event.data));
    if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error('browser command failed')):p.resolve(m.result);}
    else if(m.method==='Page.loadEventFired'&&loaded)loaded();
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++nextId;const timer=setTimeout(()=>{pending.delete(id);reject(Error('browser command timeout'));},10000);
    pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
    socket.send(JSON.stringify({id,method,params}));
  });
  try{
    await call('Network.enable');await call('Page.enable');
    const {cookies:existing=[]}=await call('Network.getAllCookies');
    for(const c of existing){
      const host=String(c.domain).replace(/^\./,'');
      if(host==='claude.ai'||host.endsWith('.claude.ai'))await call('Network.deleteCookies',{name:c.name,domain:c.domain,path:c.path});
    }
    await call('Storage.clearDataForOrigin',{origin:ORIGIN,storageTypes:'local_storage,session_storage,indexeddb,cache_storage,service_workers'}).catch(()=>{});
    await call('Network.setCookies',{cookies});
    const done=new Promise(resolve=>{loaded=resolve;setTimeout(resolve,30000);});
    await call('Page.navigate',{url:ORIGIN+'/new'});
    await done;
  }finally{socket.close();}
}

class BrowserConnection {
  voices=new Map();
  pending=new Map(); jobs=new Map(); activeBodyBytes=0; nextId=0; context=null; connecting=null;
  async ready() {
    if(this.context && this.socket?.readyState===WebSocket.OPEN) return;
    if(this.connecting) return this.connecting;
    this.connecting=this.connect();
    try {await this.connecting;} finally {this.connecting=null;}
  }
  async connect() {
    const targets=await fetch(`http://127.0.0.1:${process.env.CLAUDE_BROWSER_CDP_PORT || '9225'}/json/list`,{signal:AbortSignal.timeout(5000)}).then(r=>r.json());
    const target=targets.find(t=>t.type==='page' && new URL(t.url).origin===ORIGIN);
    if(!target) throw Error('Sign in to the dedicated Claude browser.');
    if(this.socket) this.socket.close();
    const socket=new WebSocket(target.webSocketDebuggerUrl);
    this.socket=socket;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('browser connection timeout')),5000);
      this.socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
      this.socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('browser connection failed'));},{once:true});
    });
    this.socket.addEventListener('message',event=>this.message(JSON.parse(String(event.data))));
    this.socket.addEventListener('close',()=>{if(this.socket===socket)this.reset();});
    await this.call('Page.enable');
    await this.call('Runtime.enable');
    const tree=await this.call('Page.getFrameTree');
    if(new URL(tree.frameTree.frame.url).origin!==ORIGIN) throw Error('browser origin');
    const world=await this.call('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'TopRated internal transport '+randomBytes(4).toString('hex')});
    this.context=world.executionContextId;
    await this.call('Runtime.addBinding',{name:BINDING,executionContextId:this.context});
    await this.call('Runtime.evaluate',{contextId:this.context,expression:`globalThis.trstRelayControllers=new Map();globalThis.trstRelayAcks=new Map();globalThis.trstRelayAck=(id,n)=>{const key=id+':'+n;const fn=trstRelayAcks.get(key);if(fn){trstRelayAcks.delete(key);fn();}};`});
  }
  async hasSessionKey() {
    try{const {cookies=[]}=await this.call('Network.getCookies',{urls:[ORIGIN+'/']});return cookies.some(c=>c.name==='sessionKey');}
    catch{return true;}
  }
  reset() {
    this.context=null;
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('browser disconnected'));}
    this.pending.clear();
    for(const job of this.jobs.values())job.fail();
    this.jobs.clear();
    for(const v of this.voices.values()){try{v.res.end(JSON.stringify({t:'close',c:1011,r:'browser reset'})+'\n');}catch{}}
    this.voices.clear();
  }
  call(method,params={}) {
    const id=++this.nextId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('browser command timeout'));},10000);
      this.pending.set(id,{resolve,reject,timer});
      this.socket.send(JSON.stringify({id,method,params}));
    });
  }
  message(message) {
    if(message.id) {
      const p=this.pending.get(message.id);if(!p)return;
      clearTimeout(p.timer);this.pending.delete(message.id);
      return message.error?p.reject(Error('browser command failed')):p.resolve(message.result);
    }
    if(message.method==='Runtime.executionContextDestroyed' && message.params.executionContextId===this.context) return this.reset();
    if(message.method==='Runtime.executionContextsCleared' && this.context)return this.reset();
    if(message.method!=='Runtime.bindingCalled' || message.params.name!==BINDING || message.params.executionContextId!==this.context)return;
    let event;try{event=JSON.parse(message.params.payload);}catch{return;}
    if(typeof event.voice==='string'){
      const v=this.voices.get(event.voice);if(!v)return;
      const {voice,...line}=event;
      try{v.res.write(JSON.stringify(line)+'\n');}catch{}
      if(line.t==='close'){this.voices.delete(voice);try{v.res.end();}catch{}}
      return;
    }
    const job=this.jobs.get(event.id);if(job)job.event(event);
  }
  /* Open Claude's dictation socket inside the signed-in page; stream its events as NDJSON lines. */
  async voiceOpen(path,res) {
    await this.ready();
    if(this.voices.size>=12){res.writeHead(429);res.end('Dictation is busy. Try again shortly.');return;}
    const id=randomBytes(16).toString('hex');
    this.voices.set(id,{res});
    res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-TRST-Voice':id});
    res.write(JSON.stringify({t:'id',id})+'\n');
    res.on('close',()=>{if(this.voices.delete(id))this.voiceClose(id).catch(()=>{});});
    const url=ORIGIN.replace(/^https:/,'wss:')+path;
    const expression=`(()=>{const id=${JSON.stringify(id)};const send=e=>${BINDING}(JSON.stringify({voice:id,...e}));
      globalThis.trstVoices??=new Map();
      let ws;try{ws=new WebSocket(${JSON.stringify(url)});}catch{send({t:'close',c:1011,r:'open failed'});return;}
      ws.binaryType='arraybuffer';trstVoices.set(id,ws);
      ws.onopen=()=>send({t:'open',p:ws.protocol||''});
      ws.onmessage=ev=>{if(typeof ev.data==='string')send({t:'text',d:ev.data});else{const b=new Uint8Array(ev.data);let r='';for(let i=0;i<b.length;i+=8192)r+=String.fromCharCode.apply(null,b.subarray(i,i+8192));send({t:'bin',d:btoa(r)});}};
      ws.onclose=ev=>{trstVoices.delete(id);send({t:'close',c:ev.code,r:String(ev.reason||'').slice(0,120)});};
    })();void 0`;
    try{const result=await this.call('Runtime.evaluate',{contextId:this.context,expression});if(result.exceptionDetails)throw Error('voice');}
    catch{if(this.voices.delete(id)){try{res.end(JSON.stringify({t:'close',c:1011,r:'browser'})+'\n');}catch{}}}
  }
  async voiceSend(id,frames) {
    if(!this.voices.has(id))return false;
    const result=await this.call('Runtime.evaluate',{contextId:this.context,returnByValue:true,expression:`(()=>{const ws=globalThis.trstVoices?.get(${JSON.stringify(id)});if(!ws||ws.readyState!==1)return false;for(const f of ${JSON.stringify(frames)}){if(f.t==='text')ws.send(f.d);else ws.send(Uint8Array.from(atob(f.d),c=>c.charCodeAt(0)));}return true;})()`});
    return result?.result?.value===true;
  }
  async voiceClose(id) {
    if(!this.context)return;
    await this.call('Runtime.evaluate',{contextId:this.context,expression:`(()=>{const ws=globalThis.trstVoices?.get(${JSON.stringify(id)});if(ws){globalThis.trstVoices.delete(${JSON.stringify(id)});try{ws.close(1000);}catch{}}})();void 0`});
  }
  async relay(input,req,res) {
    await this.ready();
    const bodyBytes=input.bodyBase64?Buffer.byteLength(input.bodyBase64,'base64'):Buffer.byteLength(input.body??'');
    if(this.jobs.size>=16 || this.activeBodyBytes+bodyBytes>64*1024*1024) {res.writeHead(429);res.end('Browser is busy. Try again shortly.');return;}
    this.activeBodyBytes+=bodyBytes;
    const id=randomBytes(16).toString('hex');let bytes=0;
    const finish=()=>{if(!this.jobs.has(id))return;clearTimeout(timer);this.jobs.delete(id);this.activeBodyBytes-=bodyBytes;};
    const fail=(login=false)=>{finish();if(!res.headersSent){if(login){res.writeHead(401,{'Content-Type':'text/plain','Cache-Control':'no-store','X-TRST-Browser-Login':'required'});res.end('Claude browser is logged out.');return;}res.writeHead(503,{'Content-Type':'text/plain','Cache-Control':'no-store'});}res.end('Claude browser request did not complete.');};
    const timer=setTimeout(()=>fail(),600000);
    // Events are handled strictly in order; the meta step may wait on the browser.
    let queue=Promise.resolve();
    const handle=async event=>{
      if(!this.jobs.has(id))return;
      if(event.kind==='meta') {
        if(!Number.isInteger(event.status)||event.status<200||event.status>599)return fail();
        const headers={'Cache-Control':'no-store','X-TRST-Browser-Path':event.path};
        for(const [name,value] of Object.entries(event.headers??{})) if(['content-type','etag','last-modified','cf-mitigated','content-range','accept-ranges','x-served-file-size','content-disposition','connect-content-encoding','connect-accept-encoding','connect-protocol-version','grpc-status','grpc-message'].includes(name.toLowerCase())) headers[name]=value;
        // File downloads check the promised size; only exact when the body was not re-encoded.
        const length=String(event.headers?.['content-length']??'');
        if(/^\d{1,15}$/.test(length)&&!event.headers?.['content-encoding'])headers['Content-Length']=length;
        // Claude answers a logged-out browser with 401 or 403. Flag it only when
        // the browser really has no sessionKey, so permission errors are not mistaken for logouts.
        if((event.status===401||event.status===403) && !(await this.hasSessionKey())) headers['X-TRST-Browser-Login']='required';
        if(!this.jobs.has(id))return;
        res.writeHead(event.status,headers);
      } else if(event.kind==='chunk') {
        const data=Buffer.from(event.data,'base64');bytes+=data.length;
        if(bytes>64*1024*1024)return fail();
        const ack=()=>this.call('Runtime.evaluate',{contextId:this.context,expression:`trstRelayAck(${JSON.stringify(id)},${event.seq})`}).catch(()=>fail());
        if(res.write(data))ack();else res.once('drain',ack);
      } else if(event.kind==='end'){finish();res.end();}
      else if(event.kind==='error')fail(event.login===true);
    };
    this.jobs.set(id,{fail,event:event=>{queue=queue.then(()=>handle(event)).catch(()=>fail());}});
    res.on('close',()=>{
      if(!this.jobs.has(id))return;finish();
      this.call('Runtime.evaluate',{contextId:this.context,expression:`trstRelayControllers.get(${JSON.stringify(id)})?.abort()`}).catch(()=>{});
    });
    const expression=`(async(input,id)=>{
      const send=(event)=>${BINDING}(JSON.stringify({id,...event}));
      const controller=new AbortController();trstRelayControllers.set(id,controller);
      try {
        const response=await fetch(input.url,{method:input.method,headers:input.headers,body:input.bodyBase64?Uint8Array.from(atob(input.bodyBase64),v=>v.charCodeAt(0)):input.body,credentials:'include',redirect:'manual',referrerPolicy:'no-referrer',cache:'no-store',signal:controller.signal});
        if(response.type==='opaqueredirect')throw Error('session');
        const final=new URL(response.url);if(final.origin!==${JSON.stringify(ORIGIN)}||/^\\/(login|logout)(\\/|$)/.test(final.pathname))throw Error('session');
        send({kind:'meta',status:response.status,path:final.pathname,headers:Object.fromEntries(response.headers)});
        if(response.body){const reader=response.body.getReader();let seq=0;while(true){const {done,value}=await reader.read();if(done)break;let raw='';for(let i=0;i<value.length;i++)raw+=String.fromCharCode(value[i]);const n=seq++;await new Promise(resolve=>{trstRelayAcks.set(id+':'+n,resolve);send({kind:'chunk',seq:n,data:btoa(raw)});});}}
        send({kind:'end'});
      }catch(e){send({kind:'error',login:e?.message==='session'});}finally{trstRelayControllers.delete(id);}
    })(${JSON.stringify(input)},${JSON.stringify(id)});void 0`;
    try {
      const result=await this.call('Runtime.evaluate',{contextId:this.context,expression,returnByValue:true});
      if(result.exceptionDetails)fail();
    }catch{fail();}
  }
}

export function startRelay({port=6101,applySession=applyBrowserSession}={}) {
  const secret=process.env.CLAUDE_BROWSER_RELAY_KEY;
  if(!secret || secret.length<32)throw Error('Missing relay key');
  const browser=new BrowserConnection();
  let sessionBusy=false;
  return http.createServer(async(req,res)=>{
    if(req.url==='/health' && req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');return;}
    const incoming=Buffer.from(String(req.headers.authorization??''));const expected=Buffer.from('Bearer '+secret);
    if(incoming.length!==expected.length || !timingSafeEqual(incoming,expected)){res.writeHead(401);res.end();return;}
    if(req.url==='/session' && req.method==='POST'){
      if(sessionBusy){res.writeHead(409);res.end('A session update is already running.');return;}
      sessionBusy=true;
      try{
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>4*1024*1024)throw Error('size');chunks.push(chunk);}
        let cookies;
        try{cookies=validateSessionCookies(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
        catch{res.writeHead(400);res.end('Invalid session.');return;}
        await applySession(cookies);
        browser.socket?.close();browser.reset();
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"ok":true}');
      }catch{if(!res.headersSent)res.writeHead(503,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('Could not load the session into the browser.');}
      finally{sessionBusy=false;}
      return;
    }
    if(req.method==='POST' && ['/voice/open','/voice/send','/voice/close'].includes(req.url)){
      let input;
      try{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>6*1024*1024)throw Error('size');chunks.push(chunk);}input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{res.writeHead(400);res.end();return;}
      try{
        if(req.url==='/voice/open'){let path;try{path=validateVoicePath(input?.path);}catch{res.writeHead(400);res.end('Invalid dictation path.');return;}await browser.voiceOpen(path,res);return;}
        if(typeof input?.id!=='string'||!/^[0-9a-f]{32}$/.test(input.id)){res.writeHead(400);res.end();return;}
        if(req.url==='/voice/close'){await browser.voiceClose(input.id).catch(()=>{});browser.voices.get(input.id)?.res.end();browser.voices.delete(input.id);res.writeHead(204);res.end();return;}
        let frames;try{frames=validateVoiceFrames(input.frames);}catch{res.writeHead(400);res.end();return;}
        const ok=await browser.voiceSend(input.id,frames);res.writeHead(ok?204:410);res.end();return;
      }catch(e){
        if(!res.headersSent)res.writeHead(/^Sign in/.test(e?.message??'')?401:503,{'Content-Type':'text/plain','Cache-Control':'no-store'});
        res.end('Claude browser dictation is unavailable.');return;
      }
    }
    if(req.url!=='/request' || req.method!=='POST'){res.writeHead(404);res.end();return;}
    let input;
    try {
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>36*1024*1024)throw Error('size');chunks.push(chunk);}
      input=validateRelayRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    }catch{res.writeHead(400);res.end('Invalid browser transport request.');return;}
    try{await browser.relay(input,req,res);}
    catch(e){
      if(!res.headersSent && /^Sign in/.test(e?.message??'')){res.writeHead(401,{'Content-Type':'text/plain','Cache-Control':'no-store','X-TRST-Browser-Login':'required'});res.end('Claude browser is logged out.');return;}
      if(!res.headersSent)res.writeHead(503,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('Claude browser transport is unavailable.');
    }
  }).listen(port,'127.0.0.1');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)startRelay({port:Number(process.env.CLAUDE_RELAY_PORT || 6101)});
