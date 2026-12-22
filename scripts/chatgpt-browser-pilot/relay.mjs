// Browser request transport adapted from the Claude relay. No cookie import endpoint.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const ORIGIN = 'https://chatgpt.com';
const BINDING = 'trstPilotRelayData';
const allowedHeaders = new Set(['accept','content-type','range','if-none-match','if-modified-since',
  'oai-client-version','oai-client-build-number','oai-client-type','chatgpt-project-id',
  'openai-sentinel-chat-requirements-token','openai-sentinel-chat-requirements-prepare-token',
  'openai-sentinel-proof-token','openai-sentinel-turnstile-token','openai-sentinel-arkose-token']);
export function validateRelayRequest(input) {
  if (!input || input.account !== 'account_1') throw Error('account');
  if (typeof input.path !== 'string' || input.path.length > 8192 || !input.path.startsWith('/') || input.path.startsWith('//')) throw Error('path');
  const path = decodeURIComponent(input.path.split('?')[0]);
  if (/[\\\x00-\x1f]/.test(path) || path.startsWith('//') || path.split('/').some(p => p === '.' || p === '..')) throw Error('path');
  const target = new URL(input.path, ORIGIN);
  if (target.origin !== ORIGIN || target.hash || target.username || target.password) throw Error('origin');
  if (/^\/(?:auth|login|logout|settings|cdn-cgi)(?:\/|$)/.test(target.pathname) ||
      /^\/api\/auth\/(?!session$)/.test(target.pathname)) throw Error('route');
  const method = String(input.method || 'GET').toUpperCase();
  if (!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method)) throw Error('method');
  const headers = {};
  for (const [name,value] of Object.entries(input.headers || {})) {
    if (allowedHeaders.has(name.toLowerCase()) && typeof value === 'string' &&
        value.length < 16384 && !/[\r\n]/.test(value)) headers[name.toLowerCase()] = value;
  }
  const body = typeof input.body === 'string' ? input.body : undefined;
  const bodyBase64 = typeof input.bodyBase64 === 'string' ? input.bodyBase64 : undefined;
  if (body !== undefined && bodyBase64 !== undefined) throw Error('body');
  if (bodyBase64 && (!/^[A-Za-z0-9+/]*={0,2}$/.test(bodyBase64) || bodyBase64.length % 4)) throw Error('body');
  if (Buffer.byteLength(body || '') > 50*1024*1024 || Buffer.byteLength(bodyBase64 || '', 'base64') > 50*1024*1024) throw Error('size');
  if (['GET','HEAD'].includes(method) && (body || bodyBase64)) throw Error('body');
  return { url: target.href, method, headers, body, bodyBase64 };
}
export class BrowserConnection {
  pending=new Map(); jobs=new Map(); activeBodyBytes=0; nextId=0; context=null; connecting=null;
  async ready() {
    if(this.context && this.socket?.readyState===WebSocket.OPEN) return;
    if(this.connecting) return this.connecting;
    this.connecting=this.connect();
    try {await this.connecting;} finally {this.connecting=null;}
  }
  async connect() {
    const targets=await fetch(`http://127.0.0.1:${process.env.CHATGPT_PILOT_CDP_PORT || '9239'}/json/list`,{signal:AbortSignal.timeout(5000)}).then(r=>r.json());
    const target=targets.find(t=>t.type==='page' && new URL(t.url).origin===ORIGIN);
    if(!target) throw Error('Sign in to the dedicated ChatGPT pilot browser.');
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
  reset() {
    this.context=null;
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('browser disconnected'));}
    this.pending.clear();
    for(const job of this.jobs.values())job.fail();
    this.jobs.clear();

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
    const job=this.jobs.get(event.id);if(job)job.event(event);
  }
  waiters=[];
  hasCapacity(bodyBytes){return this.jobs.size<16 && this.activeBodyBytes+bodyBytes<=64*1024*1024;}
  async waitForSlot(bodyBytes,res,maxWaitMs=Number(process.env.CHATGPT_PILOT_QUEUE_WAIT_MS||20000)) {
    if(bodyBytes>64*1024*1024) return false;
    if(this.hasCapacity(bodyBytes)) return true;
    if(this.waiters.length>=128) return false;
    return new Promise(resolve=>{
      const entry={resolve:ok=>{clearTimeout(entry.timer);resolve(ok);},bodyBytes};
      entry.timer=setTimeout(()=>{this.waiters=this.waiters.filter(w=>w!==entry);resolve(false);},maxWaitMs);
      res.once('close',()=>{if(this.waiters.includes(entry)){this.waiters=this.waiters.filter(w=>w!==entry);entry.resolve(false);}});
      this.waiters.push(entry);
    });
  }
  wake(){
    while(this.waiters.length && this.hasCapacity(this.waiters[0].bodyBytes)) this.waiters.shift().resolve(true);
  }
  async relay(input,req,res) {
    await this.ready();
    const bodyBytes=input.bodyBase64?Buffer.byteLength(input.bodyBase64,'base64'):Buffer.byteLength(input.body??'');
    // The native client opens 20+ requests at cold start. Wait for a slot instead of failing them with 429.
    if(!(await this.waitForSlot(bodyBytes,res))) {if(!res.headersSent){res.writeHead(429);res.end('Browser is busy. Try again shortly.');}return;}
    this.activeBodyBytes+=bodyBytes;
    const id=randomBytes(16).toString('hex');let bytes=0;
    const finish=()=>{if(!this.jobs.has(id))return;clearTimeout(timer);this.jobs.delete(id);this.activeBodyBytes-=bodyBytes;this.wake();};
    const fail=(login=false)=>{finish();if(!res.headersSent){if(login){res.writeHead(401,{'Content-Type':'text/plain','Cache-Control':'no-store','X-TRST-Browser-Login':'required'});res.end('ChatGPT pilot browser is logged out.');return;}res.writeHead(503,{'Content-Type':'text/plain','Cache-Control':'no-store'});}res.end('ChatGPT pilot browser request did not complete.');};
    const timer=setTimeout(()=>fail(),600000);
    // Events are handled strictly in order; the meta step may wait on the browser.
    let queue=Promise.resolve();
    const handle=async event=>{
      if(!this.jobs.has(id))return;
      if(event.kind==='meta') {
        if(!Number.isInteger(event.status)||event.status<200||event.status>599)return fail();
        const headers={'Cache-Control':'no-store','X-TRST-Browser-Path':event.path};
        for(const [name,value] of Object.entries(event.headers??{})) if(['content-type','etag','last-modified','cf-mitigated','content-range','accept-ranges','x-served-file-size','content-disposition','connect-content-encoding','connect-accept-encoding','connect-protocol-version','grpc-status','grpc-message'].includes(name.toLowerCase())) headers[name]=value;
        if(event.path?.startsWith('/realtime/')&&event.headers?.location)headers['location']=event.headers.location;
        // File downloads check the promised size; only exact when the body was not re-encoded.
        const length=String(event.headers?.['content-length']??'');
        if(/^\d{1,15}$/.test(length)&&!event.headers?.['content-encoding'])headers['Content-Length']=length;
        if(event.status===401) headers['X-TRST-Browser-Login']='required';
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
        if((new URL(input.url).pathname.startsWith('/backend-api/') || new URL(input.url).pathname==='/realtime/wm') && !input.headers.authorization){
          const session=await fetch('/api/auth/session',{credentials:'include',cache:'no-store',redirect:'error'});
          const payload=await session.json();
          if(!session.ok || !payload.accessToken || payload.error)throw Error('session');
          input.headers.authorization='Bearer '+payload.accessToken;
        }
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

export function startRelay({port = 6139, browser = new BrowserConnection(), secret = process.env.CHATGPT_PILOT_RELAY_KEY} = {}) {
  if (!secret || secret.length < 32) throw Error('Pilot relay key required');
  return http.createServer(async (request,response) => {
    const actual = Buffer.from(String(request.headers.authorization || ''));
    const expected = Buffer.from('Bearer ' + secret);
    if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) {
      response.writeHead(401);response.end();return;
    }
    if (request.url !== '/request' || request.method !== 'POST') {
      response.writeHead(404);response.end();return;
    }
    let input;
    try {
      let size = 0;const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 70*1024*1024) throw Error('size');
        chunks.push(chunk);
      }
      input = validateRelayRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      response.writeHead(400);response.end('Invalid pilot request');return;
    }
    try { await browser.relay(input,request,response); }
    catch {
      if (!response.headersSent) response.writeHead(503,{'Cache-Control':'no-store'});
      response.end('Pilot browser requires an administrator connection check.');
    }
  }).listen(port,'127.0.0.1');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startRelay({port:Number(process.env.CHATGPT_PILOT_RELAY_PORT || 6139)});
}
