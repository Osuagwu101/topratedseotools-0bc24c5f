# QuillBot OneClick — core v12.200 compatibility fix (2026-12-10)

Backup of the fix that restored QuillBot OneClick after QuillBot shipped core
bundle **v12.200** (previously pinned to v12.188). v12.200 renamed every
minified identifier and split the core bundle into a separate hashed chunk, so
the old adapter — which matched exact minified names from a sha-pinned file —
no longer patched the bundle the writer page actually loads, and the page fell
back to real Firebase sign-in (failing with "could not open this tool").

The QuillBot OneClick runtime lives only on the server
(`/home/ubuntu/worktrees/quillbot-feasibility-20261006`), not in any pushed
branch. This file and the adapter beside it are a backup of the change.

## 1. `browser-transport/client-auth-adapter.mjs` (full file, included here)

Rewritten so it:
- Locates anchors **structurally** (regex on stable strings like
  `registerFirebaseListeners(){`, `"updateDetails"`, `forceRefreshUserToken`,
  `("dn",...)`, `__QUILLBOT_CORE_STATE__`) instead of a sha-pinned file.
- **Discovers** the minified dispatcher / store / action-creator names at adapt
  time and builds the injected `trstSync` from them, so QuillBot's periodic
  re-minification keeps working without a re-pin.
- Exports `clientBundleHasAuth(source)` so the server can detect the auth chunk
  by content regardless of its hashed filename.
- Fails closed: throws if any anchor stops matching (→ server returns a 503
  "QuillBot update pending" for that chunk rather than serving unpatched code).

## 2. `runtime/server-browser.mjs` — exact changes applied on the server

The full file is large and unchanged except for these four edits.

### a. Import (was `adaptClient,CLIENT_AUTH_PATH`)
```js
import {adaptClient,clientBundleHasAuth} from '../browser-transport/client-auth-adapter.mjs';
```

### b. Replace the `currentClient()` function + `let adaptedClient...` block with a per-chunk cache
```js
const adaptedChunks=new Map();
function adaptCachedClient(key,body){
 let hit=adaptedChunks.get(key);if(hit)return hit;
 const out=adaptClient(body);
 if(adaptedChunks.size>8)adaptedChunks.clear();
 adaptedChunks.set(key,out);return out;
}
```

### c. In `assignedAccount()`, remove the prewarm line
```js
 await currentClient();   // <-- deleted
```

### d. Asset interception — adapt whichever /core chunk carries the auth code
Was:
```js
   if(asset[1]==='libs.quillbot.com'&&asset[2]===CLIENT_AUTH_PATH&&request.method==='GET'&&res.ok)return new Response(await currentClient(),{status:200,headers});
   return new Response(request.method==='HEAD'||[204,304].includes(res.status)?null:await res.arrayBuffer(),{status:res.status,headers});
```
Now:
```js
   if(asset[1]==='libs.quillbot.com'&&request.method==='GET'&&res.ok&&/^\/core\/v[\d.]+\/browser\/[\w.-]+\.js(?:$|\?)/.test(asset[2])){
    const body=await res.text();
    if(clientBundleHasAuth(body)){try{return new Response(adaptCachedClient(asset[2],body),{status:200,headers});}catch{return new Response('/* QuillBot update pending */',{status:503,headers:quillBotResponseHeaders('application/javascript')});}}
    return new Response(body,{status:res.status,headers});
   }
   return new Response(request.method==='HEAD'||[204,304].includes(res.status)?null:await res.arrayBuffer(),{status:res.status,headers});
```

## Server-side backups
Pre-change files saved on the server as:
- `browser-transport/client-auth-adapter.mjs.before-v12200-20261210`
- `runtime/server-browser.mjs.before-v12200-20261210`

And committed on the server's local branch `quillbot-feasibility-20261006`
(commit 40d7e95).

## Verified
Live-tested on 2026-12-10: writer launch → Paraphraser Premium (Academic,
Standard, multi-sentence, Synonyms slider), writer identity shown and the
shared provider identity hidden.
