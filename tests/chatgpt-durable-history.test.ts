import {strict as assert} from 'node:assert';
import {mock} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {encryptChatGptSession,normaliseChatGptSession} from '../src/lib/chatgpt-session.server';
import {continuationBody,historyMessages,mergeSnapshots} from '../src/lib/chatgpt-history-model';
process.env.CHATGPT_SESSION_ENCRYPTION_KEY='11'.repeat(32);
process.env.CHATGPT_DURABLE_HISTORY='1';
process.env.CHATGPT_PROXY_PUBLIC_ORIGIN='https://chatgpt.topratedseotools.com';
const origin=process.env.CHATGPT_PROXY_PUBLIC_ORIGIN;
const userA=randomUUID(),userB=randomUUID(),chatA=randomUUID(),chatB=randomUUID(),chatC=randomUUID();
const vault=(identity:string)=>encryptChatGptSession(normaliseChatGptSession(JSON.stringify({cookies:[{name:'__Secure-next-auth.session-token',value:identity,domain:'.chatgpt.com',path:'/'}]})));
const sessions=[userA,userB].map((user_id,i)=>({id:randomUUID(),user_id,source_kind:'grant',source_id:'grant'+i,status:'active',token_hash:'',device_fingerprint:String(i+1).repeat(32),expires_at:new Date(Date.now()+100000).toISOString(),provider_account_key:'account_1'}));
const tables:Record<string,any[]>={chatgpt_history_threads:[],chatgpt_history_links:[],chatgpt_history_resumes:[],chatgpt_conversation_owners:[],chatgpt_proxy_sessions:sessions,chatgpt_user_controls:sessions.map(s=>({user_id:s.user_id,status:'active',device_limit:2,provider_account_key:'account_1'})),chatgpt_devices:sessions.map(s=>({id:randomUUID(),user_id:s.user_id,device_fingerprint:s.device_fingerprint})),chatgpt_provider_accounts:[{account_key:'account_1',status:'stored',verified_at:new Date().toISOString(),encrypted_payload:vault('official-one')}],tool_settings:[{tool_slug:'chatgpt',enabled:true,one_click_auth_enabled:true}],tool_access_grants:sessions.map(s=>({id:s.source_id,user_id:s.user_id,tool_slug:'chatgpt',status:'active',expires_at:null}))};
let dbFailure=false;
const blobs=new Map<string,Uint8Array>();
const database={storage:{from(){return {
 async upload(key:string,bytes:Uint8Array){blobs.set(key,new Uint8Array(bytes));return {data:{path:key},error:null}},
 async download(key:string){return {data:blobs.has(key)?new Blob([blobs.get(key)!]):null,error:blobs.has(key)?null:{message:'missing'}}}
}}},from(table:string){
 const checks:((r:any)=>boolean)[]=[];let mutation:string|undefined,payload:any,options:any,offset=0,end=999,limit=1000;
 const run=()=>{
  if(dbFailure&&table.startsWith('chatgpt_history_'))return {data:null,error:{message:'unavailable'}};
  const all=tables[table]??(tables[table]=[]);let rows=all.filter(r=>checks.every(f=>f(r)));
  if(mutation==='insert'||mutation==='upsert') {
   const cols=table==='chatgpt_file_owners'?['provider_identity','file_id']:table==='chatgpt_history_links'?['provider_identity','upstream_id']:['chatgpt_conversation_owners','chatgpt_history_backup_issues'].includes(table)?['provider_account_key','conversation_id']:table==='chatgpt_history_resumes'?['token_hash']:['id'];
   const existing=all.find(r=>cols.every(k=>r[k]===payload[k]));
   if(existing){if(mutation==='insert')return {data:null,error:{code:'23505'}};if(!options?.ignoreDuplicates)Object.assign(existing,payload);rows=[existing];}
   else {const row={created_at:new Date().toISOString(),...structuredClone(payload)};all.push(row);rows=[row];}
  }else if(mutation==='update')rows.forEach(r=>Object.assign(r,structuredClone(payload)));
  return {data:structuredClone(rows.slice(offset,Math.min(end+1,offset+limit))),error:null};
 };
 const q:any={select(){return q},eq(k:string,v:any){checks.push(r=>r[k]===v);return q},neq(k:string,v:any){checks.push(r=>r[k]!==v);return q},in(k:string,v:any[]){checks.push(r=>v.includes(r[k]));return q},is(k:string,v:any){checks.push(r=>(r[k]??null)===v);return q},gt(k:string,v:any){checks.push(r=>r[k]>v);return q},order(){return q},limit(n:number){limit=n;return q},range(a:number,b:number){offset=a;end=b;return q},insert(p:any){mutation='insert';payload=p;return q},update(p:any){mutation='update';payload=p;return q},upsert(p:any,o:any){mutation='upsert';payload=p;options=o;return q},async maybeSingle(){const r=run();return {...r,data:r.data?.[0]??null}},async single(){return q.maybeSingle()},then(fn:any){return Promise.resolve(run()).then(fn)}};return q;
}};
mock.module('../src/integrations/supabase/client.server',()=>({supabaseAdmin:database}));
const {handleChatGPTProxyRequest:handle,hashChatGPTProxyToken}=await import('../src/lib/chatgpt-proxy.server');
const {savedThread,saveSnapshot,savedHistoryItems,claimHistoryResume,threadForAlias,createHistoryResume,finishHistoryResume}=await import('../src/lib/chatgpt-history.server');
sessions.forEach((s,i)=>s.token_hash=hashChatGPTProxyToken(String(i+1).repeat(43)));
const expiredLogins=new Set<string>();
const snapshotIdentities=new Map<string,string>();
const snapshotErrors=new Map<string,number>();
const malformedConversations=new Set<string>();
const documentErrors=new Map<string,{status:number;body:string}>();
const networkFailures=new Set<string>();
let offline=false;const snapshots=new Map<string,any>();let nextId=chatA;const upstreamBodies:any[]=[];
function snapshot(id:string,prompt:string,answer:string) {const root=randomUUID(),u=randomUUID(),a=randomUUID();return {id,conversation_id:id,title:prompt,create_time:1,update_time:Date.now()/1000,current_node:a,mapping:{[root]:{id:root,parent:null,children:[u],message:null},[u]:{id:u,parent:root,children:[a],message:{id:u,author:{role:'user'},content:{content_type:'text',parts:[prompt]}}},[a]:{id:a,parent:u,children:[],message:{id:a,author:{role:'assistant'},content:{content_type:'text',parts:[answer]}}}}};}
const sandboxLinks=new Map<string,string>();
const providerFiles=new Map<string,Uint8Array>(),signedUploads=new Map<string,string>();let uploadCounter=0,reservationRequests=0;
const realFetch=globalThis.fetch;
globalThis.fetch=(async(input:any,init:any)=>{
 const url=new URL(String(input));const h=new Headers(init?.headers);const identity=(h.get('cookie')??'').includes('official-three')?'official-three':(h.get('cookie')??'').includes('official-two')?'official-two':'official-one';
 if(url.pathname==='/api/auth/session'&&(offline||[...expiredLogins].some(login=>(h.get('cookie')??'').includes(login))))return new Response('',{status:401});
 if(url.pathname==='/api/auth/session')return Response.json({accessToken:'token-'+identity,user:{id:identity}});
 if(url.hostname==='uploads.blob.core.windows.net') {
  assert(!h.has('cookie')&&!h.has('authorization'),'Storage URL must never receive provider credentials');
  if(init?.method==='PUT')providerFiles.set(signedUploads.get(url.pathname)!,new Uint8Array(init.body));
  return init?.method==='PUT'?new Response(null,{status:201}):new Response(providerFiles.get(url.pathname.slice(1))!,{headers:{'Content-Type':url.pathname.includes('image')?'image/png':'application/octet-stream'}});
 }
 if(url.pathname==='/backend-api/estuary/content'&&['file_generated_document','file_fresh_document'].includes(url.searchParams.get('id')??''))return new Response('generated-document-bytes',{headers:{'Content-Type':'application/octet-stream'}});
 if(url.pathname==='/backend-api/estuary/content')return new Response(null,{status:302,headers:{Location:'https://uploads.blob.core.windows.net/'+url.searchParams.get('id')}});
 if(url.pathname==='/backend-api/files/upload_reservations') {
  reservationRequests++;return Response.json({eligible:true,reservation_id:'opaque-reservation',upload_url:'/backend-api/estuary/upload_content_bytes?reservation_id=opaque-reservation'});
 }
 if(url.pathname==='/backend-api/files'&&init?.method==='POST') {
  const id='file_qa_'+(++uploadCounter),path='/upload-'+uploadCounter;signedUploads.set(path,id);
  const payload=JSON.parse(init.body instanceof ArrayBuffer?new TextDecoder().decode(init.body):init.body);
  if(payload.file_name==='id-only.txt')return Response.json({id,upload_url:'https://uploads.blob.core.windows.net'+path});
  return Response.json({file_id:id,upload_url:'https://uploads.blob.core.windows.net'+path});
 }
 if(/^\/backend-api\/files\/file[-_][^/]+\/uploaded$/.test(url.pathname))return Response.json({status:'success'});
 if(/^\/backend-api\/files\/file[-_][^/]+\/download$/.test(url.pathname)) {
  const id=url.pathname.split('/')[3];return providerFiles.has(id)?Response.json({download_url:'https://chatgpt.com/backend-api/estuary/content?id='+id}):new Response('',{status:404});
 }
 if(url.pathname.includes('/interpreter/download')){const id=sandboxLinks.get(url.pathname+'?'+url.searchParams.toString());if(id)return Response.json({download_url:'https://chatgpt.com/backend-api/estuary/content?id='+id+'&cid=1'});}
 if(url.pathname.includes('/interpreter/download'))return new Response('generated-result-marker',{headers:{'Content-Type':'text/plain'}});
 if(url.pathname==='/backend-api/f/conversation') {
  const body=JSON.parse(init.body instanceof ArrayBuffer?new TextDecoder().decode(init.body):init.body);upstreamBodies.push(body);
  const id=body.conversation_id??nextId;const snap=snapshot(id,body.messages[0].content.parts[0],'Answer '+id);
  const userNode=Object.values(snap.mapping).find((n:any)=>n.message?.author.role==='user') as any;userNode.message.id=body.messages[0].id;userNode.message.content=structuredClone(body.messages[0].content);userNode.message.metadata=structuredClone(body.messages[0].metadata??{});
  if(process.env.CHATGPT_ATTACHMENT_HISTORY==='1')snap.mapping[snap.current_node].message.content.parts=['Here is your [result](sandbox:/mnt/data/result.txt)'];
  snapshots.set(id,snap);
  return new Response('data: '+JSON.stringify({conversation_id:id,message:{content:{parts:['Answer']}}})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 }
 if(url.pathname.startsWith('/backend-api/conversation/')) {
  const id=url.pathname.split('/').at(-1)!;
  if(networkFailures.has(id))throw new TypeError('fetch failed');
  if(malformedConversations.has(id))return Response.json({error:'failed to load conversation'});
  if(snapshotErrors.has(id))return new Response('',{status:snapshotErrors.get(id)});
  if(snapshotIdentities.has(id)&&snapshotIdentities.get(id)!==identity)return new Response('',{status:404});
  return snapshots.has(id)?Response.json(snapshots.get(id)):new Response('',{status:404});
 }
 if(url.pathname.startsWith('/c/')){const error=documentErrors.get(url.pathname.slice(3));if(error)return new Response(error.body,{status:error.status,headers:{'Content-Type':'text/html'}});}
 if(url.pathname==='/backend-api/conversations')return Response.json({items:[],total:0});
 return new Response('<html><head></head><body>ChatGPT</body></html>',{headers:{'Content-Type':'text/html'}});
}) as typeof fetch;
function req(i:number,path='/',body?:any,extra:any={}) {return new Request(origin+path,{method:body?'POST':'GET',headers:{Cookie:'trst_cg_proxy='+String(i+1).repeat(43)+'; trst_cg_device='+String(i+1).repeat(32),Origin:origin,Accept:path.startsWith('/backend-api/')?'application/json':'text/html','Content-Type':'application/json',...extra},body:body?JSON.stringify(body):undefined});}
const prompt=(text:string)=>({action:'next',parent_message_id:randomUUID(),messages:[{id:randomUUID(),author:{role:'user'},content:{content_type:'text',parts:[text]}}]});
try {
 const first=await handle(req(0,'/backend-api/f/conversation',prompt('Writer A private question')));assert.equal(first.status,200);await first.text();
 const saved=await savedThread(userA,chatA);assert(saved);assert.equal(historyMessages(saved.snapshot).length,2);
 assert(!tables.chatgpt_history_threads[0].encrypted_snapshot.includes('Writer A private question'));
 nextId=chatB;await (await handle(req(1,'/backend-api/f/conversation',prompt('Writer B private question')))).text();
 assert.equal((await savedHistoryItems(userA)).length,1);assert.equal(await savedThread(userB,chatA),null);
 const own=await handle(req(0,'/__trst/history/'+chatA));assert.equal(own.status,200);assert((await own.text()).includes('Writer A private question'));
 assert.equal((await handle(req(1,'/__trst/history/'+chatA))).status,404);
 assert.equal((await handle(req(1,'/backend-api/conversation/'+chatA))).status,404);
 // A valid-looking session must not hide a writer's saved chat when native loading fails.
 const savedBeforeFailures=tables.chatgpt_history_threads.find(row=>row.id===chatA).encrypted_snapshot;
 for(const status of [401,403,404,500,503]) {
  snapshotErrors.set(chatA,status);
  for(const prefix of ['/backend-api','/__codex-api']) {
   const fallback=await handle(req(0,prefix+'/conversation/'+chatA,undefined,{Accept:'application/json'}));
   assert.equal(fallback.status,200,'Saved conversation should load after upstream '+status);
   assert.equal(fallback.headers.get('X-TRST-Saved-Conversation'),'1');
   const restored=await fallback.json();assert.equal(restored.id,chatA);assert(restored.mapping);
   assert(JSON.stringify(restored).includes('Writer A private question'));
  }
  const forbidden=await handle(req(1,'/backend-api/conversation/'+chatA));assert.equal(forbidden.status,404);
 }
 snapshotErrors.delete(chatA);
 const native=await handle(req(0,'/backend-api/conversation/'+chatA));assert.equal(native.status,200);assert.equal(native.headers.get('X-TRST-Saved-Conversation'),null,'A working native response remains native');
 malformedConversations.add(chatA);const malformed=await handle(req(0,'/backend-api/conversation/'+chatA));assert.equal(malformed.headers.get('X-TRST-Saved-Conversation'),'1');malformedConversations.delete(chatA);
 networkFailures.add(chatA);const disconnected=await handle(req(0,'/backend-api/conversation/'+chatA));assert.equal(disconnected.status,200);assert.equal(disconnected.headers.get('X-TRST-Saved-Conversation'),'1');networkFailures.delete(chatA);
 for(const status of [200,404,503]) {
  documentErrors.set(chatA,{status,body:'<html><body>Could not load this ChatGPT conversation</body></html>'});
  const page=await handle(req(0,'/c/'+chatA));assert.equal(page.status,200);assert.equal(page.headers.get('X-TRST-Saved-Conversation'),'1');assert((await page.text()).includes('Writer A private question'));
 }
 documentErrors.delete(chatA);
 const originalAccount=tables.chatgpt_provider_accounts[0].encrypted_payload;
 tables.chatgpt_provider_accounts[0].encrypted_payload=vault('fresh-uncached-cookie');offline=true;
 const expiredRead=await handle(req(0,'/backend-api/conversation/'+chatA));assert.equal(expiredRead.status,200);assert.equal(expiredRead.headers.get('X-TRST-Saved-Conversation'),'1');
 const rejectedWrite=await handle(req(0,'/backend-api/f/conversation',prompt('Must not bypass authentication')));assert.equal(rejectedWrite.status,503,'Saved reads must never authorize writes with an expired login');
 offline=false;tables.chatgpt_provider_accounts[0].encrypted_payload=originalAccount;
 assert.equal(tables.chatgpt_history_threads.find(row=>row.id===chatA).encrypted_snapshot,savedBeforeFailures,'Read fallback must not replace saved work with an error payload');
 // Expiry revokes access while retaining both the ciphertext and permanent user ownership.
 const ciphertext=tables.chatgpt_history_threads[0].encrypted_snapshot;
 tables.tool_access_grants[0].expires_at=new Date(Date.now()-1000).toISOString();assert.equal((await handle(req(0,'/__trst/history'))).status,401);assert.equal(tables.chatgpt_history_threads[0].encrypted_snapshot,ciphertext);
 tables.tool_access_grants[0].expires_at=new Date(Date.now()+100000).toISOString();sessions[0].status='active';assert.equal((await handle(req(0,'/__trst/history/'+chatA))).status,200);
 // Replacing the actual official login inside the SAME slot must retain history.
 tables.chatgpt_provider_accounts[0].encrypted_payload=vault('official-two');
 assert.equal((await handle(req(0,'/c/'+chatA))).status,200);
 const page=await handle(req(0,'/backend-api/conversations?offset=0&limit=28'));assert.equal((await page.json()).items[0].id,chatA);
 const continued=await handle(req(0,'/__trst/history/'+chatA+'/continue',{}));assert.equal(continued.status,303);
 const token=new URL(continued.headers.get('location')!,origin).searchParams.get('trst_resume')!;
 assert.equal((await handle(req(1,'/backend-api/f/conversation',prompt('steal'),{'x-trst-history-resume':token}))).status,409);
 nextId=chatC;const secondPrompt=prompt('Please continue with my next question');
 const continuedReply=await handle(req(0,'/__codex-api/f/conversation',secondPrompt,{'x-trst-history-resume':token}));assert.equal(continuedReply.status,200);await continuedReply.text();
 const sent=upstreamBodies.at(-1);assert(!sent.conversation_id);assert(sent.messages[0].content.parts[0].includes('Writer A private question'));assert(!sent.messages[0].content.parts[0].includes('Writer B private question'));
 const combined=await savedThread(userA,chatA);assert.equal(historyMessages(combined.snapshot).length,4);assert.equal(historyMessages(combined.snapshot).at(-2).content.parts[0],'Please continue with my next question');
 assert.equal((await savedHistoryItems(userA)).length,1);assert.equal(tables.chatgpt_history_links.filter(x=>x.user_id===userA).length,2);
 assert.equal((await handle(req(0,'/__codex-api/f/conversation',secondPrompt,{'x-trst-history-resume':token}))).status,409);
 // Re-fetching the same new provider snapshot never creates a cycle or removes the first half.
 const id=combined.latest_upstream_id;await saveSnapshot(userA,'account_1',combined.latest_provider_identity,id,snapshots.get(id),chatA);
 assert.equal(historyMessages((await savedThread(userA,chatA)).snapshot).length,4);
 const malicious=snapshot(randomUUID(),'<script>alert(1)</script>','answer');const merged=mergeSnapshots(null,malicious,malicious.id);assert.equal(merged.title,'<script>alert(1)</script>');
 assert.throws(()=>continuationBody({action:'next',messages:[]},combined.snapshot,randomUUID()));
 const huge=snapshot(randomUUID(),'x'.repeat(90001),'answer');assert.throws(()=>continuationBody(prompt('next'),huge,randomUUID()),/too long/);
 const files=snapshot(randomUUID(),'question','answer');(historyMessages(files)[0].content.parts as any[]).push({image_asset_pointer:'secret'});assert.throws(()=>continuationBody(prompt('next'),files,randomUUID()),/files or images/);
 const handoff=randomUUID(),handoffToken=await createHistoryResume(userA,chatA,sessions[0].id);
 await finishHistoryResume(handoffToken,handoff);
 assert.equal((await threadForAlias(userA,handoff)).id,chatA,'A resumed stream retains its source thread even before the first snapshot is available.');
 assert.equal(await threadForAlias(userB,handoff),null,'Pending continuation links remain private.');
 const {captureHistoryStream}=await import('../src/lib/chatgpt-history.server');
 const bytes=new TextEncoder().encode('data: '+JSON.stringify({conversation_id:chatA,text:'héllo'})+'\n\ndata: [DONE]\n\n');
 let cursor=0,found='',finished='';
 const fragmented=new ReadableStream({pull(c){if(cursor===bytes.length)c.close();else c.enqueue(bytes.slice(cursor,++cursor));}});
 const streamed=await new Response(captureHistoryStream(fragmented,async id=>{found=id;},async id=>{finished=id;})).text();
 assert(streamed.includes('héllo'));assert.equal(found,chatA);assert.equal(finished,chatA);
 const {historyPage,historyBootstrap}=await import('../src/lib/chatgpt-history-ui.server');
 assert(!historyPage('',[],{id:chatA,title:'<script>alert(1)</script>',snapshot:malicious}).includes('<script>alert(1)</script>'));
 new Function(historyBootstrap('').replace(/^<script>|<\/script>$/g,''));
 const {runInNewContext}=await import('node:vm');
 for(const prefix of ['backend-api','backend-anon','__codex-api','__codex-anon-api']) {
  let forwarded:any;
  const storage=new Map<string,string>();
  const scope:any={URL,Headers,Request,location:{href:origin+'/?trst_resume='+token,origin,pathname:'/'},history:{replaceState(){}},sessionStorage:{setItem:(k:string,v:string)=>storage.set(k,v),getItem:(k:string)=>storage.get(k),removeItem:(k:string)=>storage.delete(k)},document:{readyState:'loading',addEventListener(){},getElementById(){return null;}}};
  scope.window={fetch:async(input:any,init:any)=>{forwarded=init;return new Response('',{status:200});}};
  runInNewContext(historyBootstrap('').replace(/^<script>|<\/script>$/g,''),scope);
  await scope.window.fetch('/'+prefix+'/f/conversation',{method:'POST',body:'{}'});
  assert.equal(new Headers(forwarded.headers).get('x-trst-history-resume'),token,'Native API prefix must carry the continuation intent: '+prefix);
 }
 const hidden=snapshot(randomUUID(),'visible question','visible answer');
 const visibleNode=hidden.current_node,hiddenNode=randomUUID();hidden.mapping[hiddenNode]={parent:visibleNode,message:{author:{role:'assistant'},channel:'analysis',content:{content_type:'thoughts',parts:['hidden analysis']}}};hidden.current_node=hiddenNode;
 assert.equal(historyMessages(hidden).length,2);assert(!JSON.stringify(continuationBody(prompt('next'),hidden,randomUUID())).includes('hidden analysis'));

 const {backupChatGptAccount}=await import('../src/lib/chatgpt-history-backup.server');
 const missing=randomUUID();tables.chatgpt_conversation_owners.push({conversation_id:missing,provider_account_key:'account_1',user_id:userA});
 const report=await backupChatGptAccount('account_1',tables.chatgpt_provider_accounts[0].encrypted_payload);assert.equal(report.failed,0);assert.equal(report.unavailable,1);
 assert(tables.chatgpt_history_backup_issues.some(x=>x.conversation_id===missing&&x.status==='upstream_missing'));
 // An expired old login can still be replaced when every transcript is already accounted for.
 offline=true;const offlinePayload=vault('official-two');const offlineReport=await backupChatGptAccount('account_1',offlinePayload);assert.equal(offlineReport.failed,0);offline=false;
 // Recovery uses the pasted login before changing either stored account or its launches.
 const {backupChatGptSessionChange}=await import('../src/lib/chatgpt-history-backup.server');
 const recoveryChat=randomUUID(),expiredLogin='expired-before-replacement';expiredLogins.add(expiredLogin);
 snapshots.set(recoveryChat,snapshot(recoveryChat,'Recover my unsaved conversation','Private answer'));
 snapshotIdentities.set(recoveryChat,'official-two');
 tables.chatgpt_conversation_owners.push({conversation_id:recoveryChat,provider_account_key:'account_2',user_id:userA});
 const accountState=JSON.stringify(tables.chatgpt_provider_accounts),launchState=JSON.stringify(sessions);
 const noReplacement=await backupChatGptSessionChange('account_2',vault(expiredLogin));
 assert.equal(noReplacement.failed,1,'Revoke cannot bypass unsaved chats after the login expires');
 const wrongReplacement=await backupChatGptSessionChange('account_2',vault(expiredLogin),vault('official-three'));
 assert.equal(wrongReplacement.failed,1,'A different account cannot make a missing unsaved chat safe');
 assert(!tables.chatgpt_history_backup_issues.some(r=>r.conversation_id===recoveryChat),'Recovery 404 must not create a false upstream-missing record');
 assert.equal(await threadForAlias(userA,recoveryChat),null);
 snapshotErrors.set(recoveryChat,503);
 const transientReplacement=await backupChatGptSessionChange('account_2',vault(expiredLogin),vault('official-two'));
 assert.equal(transientReplacement.failed,1,'Transient provider failures still block replacement');
 snapshotErrors.delete(recoveryChat);
 const recovered=await backupChatGptSessionChange('account_2',vault(expiredLogin),vault('official-two'));
 assert.equal(recovered.failed,0);assert.equal(recovered.captured,1);
 const recoveredThread=await threadForAlias(userA,recoveryChat);assert(recoveredThread);
 assert(historyMessages(recoveredThread.snapshot).some(m=>m.content.parts.includes('Recover my unsaved conversation')));
 assert.equal(await threadForAlias(userB,recoveryChat),null);
 assert.equal(JSON.stringify(tables.chatgpt_provider_accounts),accountState,'Backup recovery must not persist the proposed credentials');
 assert.equal(JSON.stringify(sessions),launchState,'Backup recovery must not revoke launches before the save guard passes');
 // A pre-existing explicit missing record remains valid; a replacement cannot invent one.
 const knownMissing=randomUUID();
 tables.chatgpt_conversation_owners.push({conversation_id:knownMissing,provider_account_key:'account_2',user_id:userA});
 tables.chatgpt_history_backup_issues.push({conversation_id:knownMissing,provider_account_key:'account_2',user_id:userA,status:'upstream_missing'});
 const preservedMissing=await backupChatGptAccount('account_2',vault('official-three'),false,{preserveMissingLedger:true});
 assert.equal(preservedMissing.failed,0);assert.equal(preservedMissing.unavailable,1);
 // Binary attachments survive expiry and a second same-slot account replacement.
 process.env.CHATGPT_ATTACHMENT_HISTORY='1';
 const {attachmentRows,readAttachment,restoreAttachments,drainAttachmentCaptures,attachmentsAccountedFor,claimOwnedGeneratedFile}=await import('../src/lib/chatgpt-attachments.server');
 // The native composer must use its supported standard-upload fallback. A
 // reservation has no file ID until claim_and_finish, so forwarding it loses
 // ownership registration and later rejects the writer's own attachment.
 const beforeReservations=(tables.chatgpt_file_owners??[]).length;
 for(const path of ['/backend-api/files/upload_reservations','/__codex-api/files/upload_reservations/']) {
  const reserved=await handle(req(0,path,{intended_use_case:'multimodal',entry_surface:'chat_composer',requires_gizmo_id:false,store_in_library:true,library_persistence_mode:'opportunistic'}));
  assert.equal(reserved.status,200);
  assert.deepEqual(await reserved.json(),{eligible:false,reason:'unsupported_upload_route'});
 }
 assert.equal(reservationRequests,0,'Unsupported reservation optimization must not reach the provider');
 assert.equal((tables.chatgpt_file_owners??[]).length,beforeReservations,'Reservation or request IDs must never become file ownership');
 tables.tool_access_grants[0].expires_at=new Date(Date.now()-1000).toISOString();
 assert.equal((await handle(req(0,'/backend-api/files/upload_reservations',{}))).status,401,'Expired writers cannot use the fallback to bypass access checks');
 tables.tool_access_grants[0].expires_at=new Date(Date.now()+100000).toISOString();sessions[0].status='active';
 const upload=await handle(req(0,'/__codex-api/files',{file_name:'notes.txt',file_size:18,use_case:'multimodal'}));assert.equal(upload.status,200);
 const docId=(await upload.json()).file_id;providerFiles.set(docId,new TextEncoder().encode('private-file-marker'));
 const imgUpload=await handle(req(0,'/backend-api/files',{file_name:'photo.png',file_size:18,use_case:'multimodal'}));assert.equal(imgUpload.status,200);
 const imageId=(await imgUpload.json()).file_id;providerFiles.set(imageId,new Uint8Array([137,80,78,71,13,10,26,10]));
 const alternateUpload=await handle(req(0,'/backend-api/files',{file_name:'id-only.txt',file_size:4,use_case:'multimodal'}));
 assert.equal(alternateUpload.status,200,'A successful upload response with provider id must be registered');
 const alternateId=(await alternateUpload.json()).id;
 assert(tables.chatgpt_file_owners.some(f=>f.user_id===userA&&f.file_id===alternateId),'Upload ownership must exist before replying to the browser');
 const withFiles=prompt('Describe my image and read my private notes');
 withFiles.messages[0].content={content_type:'multimodal_text',parts:[{content_type:'image_asset_pointer',asset_pointer:'file-service://'+imageId,width:1,height:1},'Describe my image and read my private notes']} as any;
 // An attachment can carry a client-side ID separately from its provider file_id.
 // The client ID is not a provider file and must not hide the owned file_id.
 (withFiles.messages[0] as any).metadata={attachments:[{id:randomUUID(),file_id:docId,name:'notes.txt',mime_type:'text/plain'}]};
 const binaryChat=randomUUID();nextId=binaryChat;
 const attachedReply=await handle(req(0,'/backend-api/f/conversation',withFiles));
 assert.equal(attachedReply.status,200,'A client attachment ID must not hide the owned provider file_id');
 await attachedReply.text();
 await drainAttachmentCaptures();
 const assets=await attachmentRows(userA,binaryChat);assert.equal(assets.length,3);assert(assets.every(r=>r.status==='ready'));
 assert([...blobs.values()].every(b=>!new TextDecoder().decode(b).includes('private-file-marker')));
 const doc=assets.find(r=>r.ref.fileId===docId)!;
 const download='/__trst/history/'+binaryChat+'/attachments/'+doc.id;
 assert.equal(await (await handle(req(0,download))).text(),'private-file-marker');
 assert.equal((await handle(req(1,download))).status,404);
 assert.equal((await handle(req(1,'/backend-api/files/'+docId+'/download'))).status,404);
 assert.equal((await handle(req(1,'/backend-api/estuary/content?id='+docId))).status,404);
 const stolen=prompt('read another writer file');(stolen.messages[0] as any).metadata={attachments:[{id:docId,name:'stolen.txt'}]};
 assert.equal((await handle(req(1,'/backend-api/f/conversation',stolen))).status,404);
 (stolen.messages[0] as any).metadata.attachments[0]={id:randomUUID(),file_id:docId,name:'stolen.txt'};
 assert.equal((await handle(req(1,'/backend-api/f/conversation',stolen))).status,404,'A client ID must not bypass the other writer file check');
 const concealed=prompt('read both references');(concealed.messages[0] as any).metadata={attachments:[{id:docId,file_id:'file_not_uploaded_by_writer'}]};
 assert.equal((await handle(req(0,'/backend-api/f/conversation',concealed))).status,404,'An owned reference must not conceal an unowned reference');
 assert.equal((await handle(req(0,'/backend-api/files'))).status,403);
 assert.equal(await readAttachment(userB,binaryChat,doc.id),null);
 tables.tool_access_grants[0].expires_at=new Date(Date.now()-1000).toISOString();assert.equal((await handle(req(0,download))).status,401);
 tables.tool_access_grants[0].expires_at=new Date(Date.now()+100000).toISOString();sessions[0].status='active';
 assert.equal(await (await handle(req(0,download))).text(),'private-file-marker');
 // Old provider blobs vanish. All subsequent uploads must come from independent private storage.
 providerFiles.clear();tables.chatgpt_provider_accounts[0].encrypted_payload=vault('official-three');
 const binaryThread=await savedThread(userA,binaryChat);const assetPage=await handle(req(0,'/__trst/history/'+binaryChat));assert((await assetPage.text()).includes('notes.txt'));
 const resumeResponse=await handle(req(0,'/__trst/history/'+binaryChat+'/continue',{}));
 const binaryToken=new URL(resumeResponse.headers.get('location')!,origin).searchParams.get('trst_resume')!;
 nextId=randomUUID();const restoredReply=await handle(req(0,'/__codex-api/f/conversation',prompt('Continue using my files'),{'x-trst-history-resume':binaryToken}));assert.equal(restoredReply.status,200);await restoredReply.text();
 await drainAttachmentCaptures();
 const restoredBody=upstreamBodies.at(-1),newFiles=restoredBody.messages[0].metadata.attachments;
 assert.equal(newFiles.length,3);assert(newFiles.every((f:any)=>f.id!==docId&&f.id!==imageId));
 assert(newFiles.some((f:any)=>new TextDecoder().decode(providerFiles.get(f.id)).includes('private-file-marker')));
 assert(restoredBody.messages[0].content.parts.some((p:any)=>p.asset_pointer?.startsWith('file-service://file_qa_')));
 assert(!JSON.stringify(restoredBody).includes('file-service://'+imageId));
 assert(!historyMessages((await savedThread(userA,binaryChat)).snapshot).at(-2).metadata.attachments.length,'Replay-only attachments must not multiply across future account changes');
 const oldBlob=blobs.get(doc.storage_key)!;blobs.set(doc.storage_key,new TextEncoder().encode('{}'));await assert.rejects(()=>readAttachment(userA,binaryChat,doc.id));blobs.set(doc.storage_key,oldBlob);
 const unsupported=structuredClone(binaryThread.snapshot);historyMessages(unsupported)[0].content.parts.push({content_type:'audio',asset_pointer:'audio://unknown'});
 await assert.rejects(()=>restoreAttachments(userA,binaryChat,unsupported,'other',new Headers()),/not backed up/);
 assert(await attachmentsAccountedFor(userA,binaryChat,binaryThread.snapshot));
 const pendingRow=tables.chatgpt_history_attachments.find(r=>r.id===doc.id);pendingRow.status='pending';
 assert(!await attachmentsAccountedFor(userA,binaryChat,binaryThread.snapshot));
 offline=true;const pendingReport=await backupChatGptAccount('account_1',vault('uncached-expired-official'));assert(pendingReport.failed>0,'Expired login must not bypass pending attachment backups');const pendingRecovery=await backupChatGptSessionChange('account_1',vault('uncached-expired-official'),vault('another-expired-login'));assert(pendingRecovery.failed>0,'A second unusable login cannot bypass pending attachment backups');assert.equal(pendingRow.status,'pending');offline=false;pendingRow.status='ready';
 const newDocument=prompt('Continue with this new document too');(newDocument.messages[0] as any).metadata={attachments:[{id:'file_new_document',name:'new.txt'}]};
 const withNewDocument=continuationBody(newDocument,binaryThread.snapshot,randomUUID(),[{file:{id:'file_restored'},ref:{kind:'file'}}]);
 assert(withNewDocument.messages[0].metadata.attachments.some((a:any)=>a.id==='file_new_document'),'New attachments must be retained alongside restored files');
 const generatedId='file_generated_race',generatedChat=randomUUID(),generated=snapshot(generatedChat,'create an image','here');
 generated.mapping[generated.current_node].message.content.parts.push({content_type:'image_asset_pointer',asset_pointer:'file-service://'+generatedId});snapshots.set(generatedChat,generated);
 tables.chatgpt_conversation_owners.push({conversation_id:generatedChat,provider_account_key:'account_1',user_id:userA});
 assert(!await claimOwnedGeneratedFile(userB,'race-identity',generatedId,generatedChat,'account_1',new Headers()));
 assert(await claimOwnedGeneratedFile(userA,'race-identity',generatedId,generatedChat,'account_1',new Headers()));
 const {signedAssetUrl,boundedBytes,attachmentRefs,providerDownloadFileId}=await import('../src/lib/chatgpt-attachment-model');
 // A generated Word document has only a sandbox path in the transcript. Its
 // separate provider file ID appears when the native download URL is resolved.
 const sandboxChat=randomUUID(),sandboxSnap=snapshot(sandboxChat,'make a document','[Download](sandbox:/mnt/data/chapter.docx)');
 const messageId=sandboxSnap.mapping[sandboxSnap.current_node].message.id,sandboxFile='file_generated_document';
 snapshots.set(sandboxChat,sandboxSnap);tables.chatgpt_conversation_owners.push({conversation_id:sandboxChat,provider_account_key:'account_1',user_id:userA});
 const lookup='/backend-api/conversation/'+sandboxChat+'/interpreter/download?'+new URLSearchParams({message_id:messageId,sandbox_path:'/mnt/data/chapter.docx'});
 sandboxLinks.set(lookup,sandboxFile);
 // Old cached links have an opaque cid and must use the owned conversation
 // Referer plus an authoritative provider resolution, never a filename claim.
 const content='/backend-api/estuary/content?id='+sandboxFile+'&cid=1';
 const referer={Referer:origin+'/c/'+sandboxChat};
 assert.equal((await handle(req(1,content,undefined,referer))).status,404);
 assert.equal((await handle(req(0,content.replace(sandboxFile,'file_unrelated_document'),undefined,referer))).status,404);
 assert.equal((await handle(req(0,content,undefined,referer))).status,200);
 assert(!await claimOwnedGeneratedFile(userB,'sandbox-proof',sandboxFile,sandboxChat,'account_1',new Headers()));
 assert(await claimOwnedGeneratedFile(userA,'sandbox-proof',sandboxFile,sandboxChat,'account_1',new Headers()));
 // Fresh native lookups register the exact returned file before Chrome starts
 // its binary download, which may omit Referer entirely.
 const freshFile='file_fresh_document';sandboxLinks.set(lookup,freshFile);
 assert.equal((await handle(req(1,lookup))).status,404);
 assert.equal((await handle(req(0,lookup))).status,200);
 const freshContent='/backend-api/estuary/content?id='+freshFile+'&cid=1';
 assert.equal((await handle(req(0,freshContent))).status,200);
 assert.equal((await handle(req(1,freshContent))).status,404);
 assert.equal(providerDownloadFileId('https://evil.example/backend-api/estuary/content?id='+freshFile),null);
 assert.equal(providerDownloadFileId('https://chatgpt.com@evil.example/backend-api/estuary/content?id='+freshFile),null);
 assert.equal(providerDownloadFileId('/backend-api/estuary/content?id=not-a-provider-file'),null);
 assert.equal(providerDownloadFileId('/backend-api/estuary/content?id='+freshFile),freshFile);

 // Native image generation returns visible tool messages using sediment:// pointers.
 const toolImage='file_tool_image',toolChat=randomUUID(),toolSnap=snapshot(toolChat,'make a flyer','Done');
 const toolNode=randomUUID(),finalNode=toolSnap.mapping[toolSnap.current_node],parentNode=finalNode.parent;
 toolSnap.mapping[toolNode]={parent:parentNode,children:[toolSnap.current_node],message:{id:toolNode,author:{role:'tool',name:'image_gen'},recipient:'all',channel:'commentary',content:{content_type:'multimodal_text',parts:[{content_type:'image_asset_pointer',asset_pointer:'sediment://'+toolImage,width:1024,height:1536},'Internal tool text must not replay']}}};
 finalNode.parent=toolNode;
 assert.equal(attachmentRefs(toolSnap).find(r=>r.fileId===toolImage)?.role,'assistant');
 assert(!JSON.stringify(historyMessages(toolSnap)).includes('Internal tool text'));
 const hiddenTool=structuredClone(toolSnap);hiddenTool.mapping[toolNode].message.channel='analysis';assert(!attachmentRefs(hiddenTool).some(r=>r.fileId===toolImage));
 providerFiles.set(toolImage,new Uint8Array([137,80,78,71,13,10,26,10]));snapshots.set(toolChat,toolSnap);
 tables.chatgpt_conversation_owners.push({conversation_id:toolChat,provider_account_key:'account_1',user_id:userA});
 assert.equal((await handle(req(1,'/backend-api/estuary/content?id='+toolImage+'&cid='+toolChat))).status,404);
 const nativeImage=await handle(req(0,'/backend-api/estuary/content?id='+toolImage+'&cid='+toolChat));assert.notEqual(nativeImage.status,404);
 const {captureAttachments}=await import('../src/lib/chatgpt-attachments.server');
 await saveSnapshot(userA,'account_1','tool-identity',toolChat,toolSnap);
 await captureAttachments(userA,toolChat,'tool-identity',toolChat,toolSnap,new Headers());
 const toolAssets=await attachmentRows(userA,toolChat);assert.equal(toolAssets.length,1);assert.equal(toolAssets[0].status,'ready');
 providerFiles.delete(toolImage);assert.equal((await readAttachment(userA,toolChat,toolAssets[0].id))?.bytes.length,8);
 assert.equal(await readAttachment(userB,toolChat,toolAssets[0].id),null);
 const stolenImage=prompt('use image');stolenImage.messages[0].content={content_type:'multimodal_text',parts:[{content_type:'image_asset_pointer',asset_pointer:'sediment://'+toolImage},'use image']} as any;
 assert.equal((await handle(req(1,'/backend-api/f/conversation',stolenImage))).status,404);
 for(const url of ['http://files.oaiusercontent.com/a','https://127.0.0.1/a','https://files.oaiusercontent.com.evil.test/a','https://evil.test/a'])assert.throws(()=>signedAssetUrl(url));
 await assert.rejects(()=>boundedBytes(new Response(new Uint8Array(10)),4),/25 MB/);
 const scan=structuredClone(binaryThread.snapshot);historyMessages(scan)[1].content.parts=['[bad](sandbox:/mnt/data/../secret) [remote](https://evil.test/a)'];assert(!attachmentRefs(scan).some(r=>r.kind==='download'));
 process.env.CHATGPT_ATTACHMENT_HISTORY='0';
 dbFailure=true;assert.equal((await handle(req(0,'/__trst/history'))).status,503);dbFailure=false;
 console.log('Durable ChatGPT history + encrypted attachments, new-account file/image replay, download privacy, expiry/renewal, integrity, safe hosts and size limits passed: encrypted capture, two-user privacy, expiry/renewal, same-slot login replacement, merged history, context continuation, single-use tab token, repeat snapshot merge, attachment/length limits, and database failure.');
}finally{globalThis.fetch=realFetch;mock.restore();}
