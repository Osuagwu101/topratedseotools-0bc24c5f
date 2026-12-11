# QuillBot OneClick — fixes 2026-12-11

Follow-up to `QUILLBOT-V12200-FIX.md`. All changes live on the server only
(`/home/ubuntu/worktrees/quillbot-feasibility-20261006`); this is an off-server
backup. Full `client-auth-adapter.mjs` and `writer-store.mjs` are included here;
the `server-browser.mjs` edits are recorded below (that file is large and
otherwise unchanged).

## Symptoms fixed
1. **Only Standard mode worked.** Academic/Formal/Creative/Expand/Shorten/Custom
   returned the input unchanged.
2. **Daily paraphrase limit** — to be removed per owner request.
3. **"QuillBot could not open this tool"** flashing intermittently, even after a
   clean load (the "dull / not seamless" loading experience).

## 1. `browser-transport/writer-store.mjs` (full file included)
- **Mode switching:** `validate()` previously locked an operation to the first
  mode used and single-use-deduped each (mode,text). Since Standard is the
  default, every other mode was rejected → unchanged text. Now `validate()`
  keeps the owner + text-binding checks, tracks the latest mode, and caps
  paraphrase calls per reserved job (`++op.paraCalls>400`) instead of
  mode-locking. The operation object gains `paraCalls:0` in `reserve()`.
- **Daily limit removed:** `reserve()` no longer blocks on
  `s.daily_limit`/`s.used` (the limit check was deleted). Usage is still counted
  (for the "N paraphrases today" badge); it simply never blocks.

## 2. `browser-transport/client-auth-adapter.mjs` (full file included)
- **Loading stability:** `trstSync` now sets `window.__trstQbSyncedOnce=true` on
  the first successful sync, and its `catch` only tears the workspace down
  (`__trstQbAuthReady=false` + dispatch `isAuthenticated:false`) when
  `!window.__trstQbSyncedOnce`. After the first success, a transient re-check
  failure is swallowed and the workspace stays open.
  (Everything else is the v12.200 structural adapter from the previous backup.)

## 3. `runtime/server-browser.mjs` — exact edits applied on the server

### a. Removed the three paraphraser 403 gates
Deleted the block that 403'd paraphraser POSTs on operation mismatch — it was
rejecting legitimate render-helper calls (`single-flip`, `chunker`,
`paraphrase-thesaurus` arriving with no operation token) so QuillBot's paraphrase
returned 200 but the page couldn't finish drawing it. Removed (was right after
the `sentence-spiltter` reserve block, before `const toolBody=...`):
```js
  if(request.method==='POST' && /^\/api\/paraphraser\/single-paraphrase\/[0-9]+$/.test(safePath)){
    const input=await request.clone().json();
    if(!writerStore.validate(session.user_id,request.headers.get('x-trst-operation'),input.text,safePath))return new Response('Start a new paraphrase.',{status:403,headers:quillBotResponseHeaders()});
  }
  if(request.method==='POST'&&safePath.startsWith('/api/paraphraser/')&&!writerStore.authorize(session.user_id,request.headers.get('x-trst-operation')))return new Response('Start a new paraphrase.',{status:403,headers:quillBotResponseHeaders()});
  if(request.method==='POST'&&safePath.startsWith('/api/paraphraser/')&&!safePath.includes('/single-paraphrase/')){
   const body=await request.clone().json();
   if(!writerStore.helper(session.user_id,request.headers.get('x-trst-operation'),safePath,body))return new Response('This result does not belong to your active paraphrase.',{status:403,headers:quillBotResponseHeaders()});
  }
```
(`reserve()` on `sentence-spiltter` and `recordOutput()` after a successful
paraphrase are kept, so usage counting and per-writer history are unchanged.)

### b. Resilient `assignedAccount()` — keep serving known-good Premium
QuillBot now 400s `get-account-details` with an empty `{}` body intermittently
(the relay rewrites the body from the browser token; under load / around the
hourly token renewal this occasionally fails). The old code threw on any
non-ok, which surfaced as "could not open this tool". Replaced the whole
`assignedAccount` block (from `let accountCached=null,accountFlight=null;`
through its `try{return await accountFlight;}finally{accountFlight=null;}`) with:
```js
let accountCached=null,accountFlight=null,accountLastGood=null;
async function assignedAccount(){
 if(accountCached&&accountCached.until>Date.now())return accountCached;
 if(accountFlight)return accountFlight;
 accountFlight=(async()=>{
 const saved=await loadProvider("account_1");
 await syncBrowserSession(saved.state,saved.envelope);
 let res;
 for(let attempt=0;attempt<2;attempt++){
  res=await browserFetch('https://quillbot.com/api/auth/get-account-details',{method:'POST',headers:{'content-type':'application/json'},body:Buffer.from('{}')});
  if(res.ok)break;
  const upstream=res.headers.get('x-trst-upstream-status');
  if(upstream==='720'||res.status===401){await markSignedOut(saved.envelope,upstream||String(res.status));accountLastGood=null;throw new QuillBotAccessError('QuillBot signed out our shared login. Admin has been alerted and will reconnect it soon. Please try again later.',503);}
  if(attempt===0)await new Promise(r=>setTimeout(r,500));
 }
 let profile=null;
 if(res&&res.ok){try{profile=(await res.json()).data?.profile;}catch{}}
 if(profile&&profile.premium===true){
  const value={authenticated:true,premium:true,accepted_premium_modes_tnc:profile.accepted_premium_modes_tnc===true};
  accountLastGood={value,until:Date.now()+300000};
  accountCached={...value,until:Date.now()+15000};
  return accountCached;
 }
 if(accountLastGood&&accountLastGood.until>Date.now()){accountCached={...accountLastGood.value,until:Date.now()+5000};return accountCached;}
 throw new QuillBotAccessError('Assigned QuillBot Premium session unavailable.',503);
 })();
 try{return await accountFlight;}finally{accountFlight=null;}
}
```
Net effect: a retry, a 5-minute "last-known-good Premium" grace so transient
hiccups don't break loading, and a 15s cache (faster reopen). A real sign-out
(720/401) still fails hard and clears the grace.

## Server-side backups (dated)
- `browser-transport/writer-store.mjs.before-modeswitch-20261211`
- `browser-transport/writer-store.mjs.before-nolimit-20261211`
- `runtime/server-browser.mjs.before-paraphrase-gates-20261211`
- `runtime/server-browser.mjs.before-resilience-20261211`
- `browser-transport/client-auth-adapter.mjs.before-resilience-20261211`

## Verified live (2026-12-11)
Fresh launch → Academic reworded ("meticulously examined … resolved … sanction …
upcoming year"), switched to Creative and it re-reworded, workspace stayed open
throughout, writer identity shown and provider identity hidden.
