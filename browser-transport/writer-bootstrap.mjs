export function mountQuillBotAccountWidget(fetchUsage, openHistory) {
  if (document.getElementById("trst-qb-controls")) return;

  function element(tag, text, style) {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.cssText = style;
    return node;
  }

  const corner = "z-index:2147483645;background:#0f172a;color:#fff;border:1px solid #3f7fd1;box-shadow:0 8px 30px rgba(0,0,0,.3);";
  const controls = element("div", "", "position:fixed;bottom:20px;right:20px;z-index:2147483645;display:grid;justify-items:end;gap:8px;max-width:calc(100vw - 40px);font:13px/1.4 system-ui,sans-serif");
  controls.id = "trst-qb-controls";
  const workspace = element("a", "Workspace", "padding:8px 14px;background:#fff;color:#175f34;border:1px solid #175f34;border-radius:8px");
  workspace.href = "/";
  const history = element("button", "My history", "padding:8px 14px;background:#175f34;color:white;border:0;border-radius:8px;cursor:pointer");
  history.type = "button";
  history.onclick = openHistory;

  const panel = element("section", "", corner + "box-sizing:border-box;width:min(275px,calc(100vw - 40px));border-radius:12px;padding:12px 14px;font:12px/1.45 system-ui,-apple-system,sans-serif");
  panel.id = "trst-qb-account-widget";
  panel.setAttribute("aria-label", "Top Rated SEO Tools account");
  const title = element("div", "", "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:5px");
  const close = element("button", "\u00d7", "width:24px;height:24px;border:0;border-radius:6px;background:rgba(255,255,255,.08);color:#e2e8f0;font:700 17px/24px system-ui;cursor:pointer;padding:0;flex:none");
  close.type = "button";
  close.setAttribute("aria-label", "Hide Top Rated SEO Tools widget");
  title.append(element("strong", "Top Rated SEO Tools", "font-weight:800;color:#60a5fa;font-size:13px"), close);
  const name = element("div", "", "font-weight:600;overflow-wrap:anywhere");
  const email = element("div", "", "font-size:11px;color:#cbd5e1;overflow-wrap:anywhere");
  const row = element("div", "", "margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.14);display:flex;justify-content:space-between;gap:12px");
  const usage = element("strong", "\u2014", "color:#e2e8f0");
  row.append(element("span", "Daily paraphrases", "color:#cbd5e1"), usage);
  panel.append(title, name, email, row);
  controls.append(workspace, history, panel);

  const pill = element("button", "\u2039", "position:fixed;top:50%;right:0;transform:translateY(-50%);" + corner + "width:20px;height:44px;padding:0;border-right:0;border-radius:8px 0 0 8px;color:#60a5fa;align-items:center;justify-content:center;font:700 16px system-ui;cursor:pointer");
  pill.id = "trst-qb-account-widget-tab";
  pill.type = "button";
  pill.setAttribute("aria-label", "Show Top Rated SEO Tools widget");
  pill.setAttribute("aria-controls", panel.id);
  document.body.append(controls, pill);

  const preference = "account_widget_collapsed";
  function setCollapsed(collapsed) {
    panel.style.display = collapsed ? "none" : "block";
    pill.style.display = collapsed ? "flex" : "none";
    pill.setAttribute("aria-expanded", String(!collapsed));
    try { localStorage.setItem(preference, collapsed ? "1" : "0"); } catch {}
  }
  let collapsed = false;
  try { collapsed = localStorage.getItem(preference) === "1"; } catch {}
  setCollapsed(collapsed);
  close.onclick = () => { setCollapsed(true); pill.focus(); };
  pill.onclick = () => { setCollapsed(false); close.focus(); };

  function renderIdentity() {
    const writer = window.__trstQbWriter;
    name.textContent = writer?.name || "Writer";
    email.textContent = writer?.email || "";
    email.hidden = !email.textContent;
  }

  let pending = false;
  async function update() {
    if (pending) return;
    pending = true;
    try {
      const response = await fetchUsage("/__qbtest/__trst/usage", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error("Usage unavailable");
      const data = await response.json();
      usage.textContent = data.daily_limit == null ? String(data.used) : data.used + " / " + data.daily_limit;
    } catch {
      usage.textContent = "Unavailable";
    } finally {
      renderIdentity();
      pending = false;
    }
  }

  renderIdentity();
  window.addEventListener("trst-qb-writer-ready", renderIdentity);
  window.addEventListener("trst-qb-usage", update);
  window.addEventListener("focus", update);
  void update();
  setInterval(update, 15000);
}

export function bootstrapPrelude(user){
 return `(() => {
 window.__trstQbProxy=true;
 const PREFIX="trst-qb:"+${JSON.stringify(user)}+":";
 const get=Storage.prototype.getItem,set=Storage.prototype.setItem,remove=Storage.prototype.removeItem,key=Storage.prototype.key,clear=Storage.prototype.clear;
 Storage.prototype.getItem=function(k){return get.call(this,PREFIX+k)};
 Storage.prototype.setItem=function(k,v){return set.call(this,PREFIX+k,v)};
 Storage.prototype.removeItem=function(k){return remove.call(this,PREFIX+k)};
 Storage.prototype.clear=function(){const keys=[];for(let i=0;i<this.length;i++){const k=key.call(this,i);if(k?.startsWith(PREFIX))keys.push(k);}for(const k of keys)remove.call(this,k)};

 const dbOpen=IDBFactory.prototype.open,dbDelete=IDBFactory.prototype.deleteDatabase;
 IDBFactory.prototype.open=function(name,...args){return dbOpen.call(this,PREFIX+name,...args)};
 IDBFactory.prototype.deleteDatabase=function(name){return dbDelete.call(this,PREFIX+name)};
 if(IDBFactory.prototype.databases){const list=IDBFactory.prototype.databases;IDBFactory.prototype.databases=async function(){return (await list.call(this)).filter(db=>db.name?.startsWith(PREFIX)).map(db=>({...db,name:db.name.slice(PREFIX.length)}))};}
 if(window.caches){for(const method of ['open','has','delete']){const fn=caches[method].bind(caches);caches[method]=(name,...args)=>fn(PREFIX+name,...args);}const list=caches.keys.bind(caches);caches.keys=async()=> (await list()).filter(k=>k.startsWith(PREFIX)).map(k=>k.slice(PREFIX.length));}
 let operation='';
 function logical(url){try{return new URL(url,location.href).pathname.replace(/^\\/__qbtest/,'').replace('/__host/media.quillbot.com','')}catch{return ''}}
 function note(response){const id=response.headers.get('x-trst-operation');if(id){operation=id;window.__trstQbHistorySaved=false;window.dispatchEvent(new Event('trst-qb-usage'));}if(response.status===429)alert('Daily limit reached');return response}
 const fetch0=window.fetch.bind(window);
 window.fetch=async(input,init={})=>{const p=logical(input instanceof Request?input.url:input);if(p.startsWith('/api/paraphraser/')){const headers=new Headers(input instanceof Request?input.headers:init.headers);headers.set('x-trst-operation',operation);init={...init,headers};}return note(await fetch0(input,init));};

 function openHistory(){
  let panel=document.querySelector('#trst-qb-history');if(panel){panel.remove();return;}
  panel=document.createElement('section');panel.id='trst-qb-history';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','My QuillBot history');panel.style.cssText='position:fixed;right:0;top:0;height:100vh;width:min(520px,100vw);overflow:auto;background:#fff;box-shadow:-6px 0 30px #1233;padding:24px;z-index:2147483647;font:14px/1.5 system-ui;color:#183b25';document.body.append(panel);
  const heading=document.createElement('h2');heading.textContent='My QuillBot history';const close=document.createElement('button');close.textContent='Close';close.onclick=()=>panel.remove();const note=document.createElement('p');note.textContent='Only your results appear here. Showing your most recent 50 results.';panel.append(close,heading,note);
  fetch0('/__qbtest/__trst/history',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('History unavailable');return r.json()}).then(data=>{if(!data.items.length){const empty=document.createElement('p');empty.textContent='Your completed results will appear here.';panel.append(empty);}for(const item of data.items){const card=document.createElement('article');card.style.cssText='border:1px solid #dce8df;border-radius:10px;padding:16px;margin:16px 0';const date=document.createElement('small');date.textContent=(item.tool||'Paraphraser')+' \u00b7 '+new Date(item.created_at).toLocaleString();card.append(date);for(const [label,text] of [['Original',item.input],['Result',item.output]]){const title=document.createElement('h3'),body=document.createElement('p'),copy=document.createElement('button');title.textContent=label;body.textContent=text;body.style.whiteSpace='pre-wrap';copy.textContent='Copy '+label.toLowerCase();copy.onclick=()=>navigator.clipboard.writeText(text).then(()=>{copy.textContent='Copied';setTimeout(()=>copy.textContent='Copy '+label.toLowerCase(),1200)});card.append(title,body,copy);}panel.append(card);}}).catch(e=>{const error=document.createElement('p');error.textContent=e.message;panel.append(error)});
 }
 window.__trstOpenHistory=openHistory;
 let savedSnapshot='',saveTimer,observedOutput=null,outputObserver=null;
 function observeOutput(){
  const output=document.querySelector('#paraphraser-output-box');if(!output||output===observedOutput){setTimeout(observeOutput,500);return;}observedOutput=output;outputObserver?.disconnect();
  const capture=()=>{clearTimeout(saveTimer);saveTimer=setTimeout(async()=>{const input=document.querySelector('#paraphraser-input-box')?.innerText||'',result=output.innerText||'';if(!input.trim()||!result.trim()||input.trim()===result.trim())return;const signature=JSON.stringify([input,result]);if(signature===savedSnapshot)return;try{const response=await fetch0('/__qbtest/__trst/history',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input,output:result})});if(response.ok){savedSnapshot=signature;window.__trstQbHistorySaved=true;}}catch{}},1800)};
  outputObserver=new MutationObserver(capture);outputObserver.observe(output,{subtree:true,childList:true,characterData:true});capture();setTimeout(observeOutput,500);
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',observeOutput,{once:true});else observeOutput();

 const open=XMLHttpRequest.prototype.open,send=XMLHttpRequest.prototype.send;
 XMLHttpRequest.prototype.open=function(method,url,...rest){this.trstPath=logical(url);return open.call(this,method,url,...rest)};
 XMLHttpRequest.prototype.send=function(body){if(this.trstPath?.startsWith('/api/paraphraser/'))this.setRequestHeader('x-trst-operation',operation);this.addEventListener('readystatechange',()=>{if(this.readyState===4){const id=this.getResponseHeader('x-trst-operation');if(id){operation=id;window.__trstQbHistorySaved=false;window.dispatchEvent(new Event('trst-qb-usage'));}if(this.status===429)alert('Daily limit reached');}});return send.call(this,body)};
 const style=document.createElement('style');style.textContent='[title="Log in"],[data-testid*="profile"],[data-testid*="account"]{display:none!important}';document.head.append(style);
 document.addEventListener('click',e=>{const target=e.target.closest('button,a,[role="button"]');if(target&&/^(Citation Generator|Plagiarism Checker)$/.test(target.innerText.trim())){e.preventDefault();e.stopImmediatePropagation();alert('This tool is temporarily unavailable. Please contact Admin and mention reference QB-03.');return;}if(target&&target.innerText.trim()==='History'){e.preventDefault();e.stopImmediatePropagation();window.__trstOpenHistory?.();return;}if(target&&/^(Projects|Settings|Apps and Extensions)$/.test(target.innerText.trim())){e.preventDefault();e.stopImmediatePropagation();}},true);
 const mountAccountWidget=${mountQuillBotAccountWidget.toString()};
 const ready=()=>{const loader=document.createElement('div');loader.id='trst-qb-loader';loader.style.cssText='position:fixed;inset:0;background:#f6fbf7;z-index:2147483646;display:grid;place-items:center;font:17px Arial;color:#185629';loader.textContent='Opening your QuillBot workspace...';document.body.append(loader);const started=Date.now();let stable=0,previous=null;const watch=setInterval(()=>{const editor=document.querySelector('#paraphraser-input-box,#aidr-input-editor,[contenteditable="true"],textarea');const mounted=editor&&Object.keys(editor).some(k=>k.startsWith('__reactFiber')||k.startsWith('__reactProps'));if(window.__trstQbAuthReady&&!mounted&&Date.now()-started>15000&&document.querySelector('main,#root,[class*="page"]')){loader.remove();window.__trstQbUiReady=true;clearInterval(watch);return;}if(mounted&&window.__trstQbAuthReady){if(previous===editor)stable++;else stable=0;if(stable>=15){loader.remove();window.__trstQbUiReady=true;clearInterval(watch);}}else stable=0;previous=editor;},100);setTimeout(()=>{if(loader.isConnected)loader.textContent='QuillBot is taking longer to open. Please reload this page.';},90000);mountAccountWidget(fetch0,openHistory);};
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
})();\n`;
}
