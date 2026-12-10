import {test,expect} from "bun:test";
import {inspectClaudeWriterRpc,blockedConnectorIds,readClaudeProto,sanitizeClaudeBootstrap,filterClaudeWriterHistory,claudeWriterHasExternalReferences,isolateClaudeWriterPayload} from "../src/lib/claude-writer-policy";
import {claudeBrowserRoutePolicy} from "../src/lib/claude-browser-route-policy";
const conv="11111111-1111-4111-8111-111111111111",human="22222222-2222-4222-8222-222222222222",assistant="33333333-3333-4333-8333-333333333333";
const enc=new TextEncoder();
function vi(n:number){const b=[];do{let v=n%128;n=Math.floor(n/128);b.push(v+(n?128:0));}while(n);return Uint8Array.from(b);}
function cat(...parts:Uint8Array[]){const b=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){b.set(p,i);i+=p.length;}return b;}
function f(n:number,v:string|Uint8Array){const b=typeof v==="string"?enc.encode(v):v;return cat(vi(n*8+2),vi(b.length),b);}
function send(extra=new Uint8Array()){return cat(f(1,f(2,conv)),f(2,cat(f(1,human),f(2,assistant),f(3,"test message"),extra)));}
const path="/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/";
test("new text messages identify their conversation and message",()=>{expect(inspectClaudeWriterRpc(path+"PerformAction",send(),"application/proto",null)).toEqual({conversation:conv,messageId:human,kind:"send",model:undefined,fileIds:[]});});
test("stream framing identifies conversation and rejects appended frames",()=>{const b=f(1,conv),frame=cat(new Uint8Array([0,0,0,0,b.length]),b);expect(inspectClaudeWriterRpc(path+"StreamTimeline",frame,"application/connect+proto",null).conversation).toBe(conv);expect(()=>inspectClaudeWriterRpc(path+"StreamTimeline",cat(frame,frame),"application/connect+proto",null)).toThrow();});
test("duplicate conversation identifiers fail closed",()=>{expect(()=>inspectClaudeWriterRpc(path+"PerformAction",cat(f(1,cat(f(2,conv),f(2,human))),f(2,cat(f(1,human),f(2,assistant),f(3,"test")))),"application/proto",null)).toThrow();});
test("unknown actions, attachments and compressed messages are rejected",()=>{
 expect(()=>inspectClaudeWriterRpc(path+"PerformAction",cat(f(1,f(2,conv)),f(16,f(1,human))),"application/proto",null)).toThrow();
 expect(()=>inspectClaudeWriterRpc(path+"PerformAction",send(f(4,"other writer file")),"application/proto",null)).toThrow();
 expect(()=>inspectClaudeWriterRpc(path+"PerformAction",send(),"application/proto","gzip")).toThrow();
});
test("RPC sends allow account connectors except GitHub, Supabase, shared memory and learned blocked ids",()=>{
 const opts=(id:string,on=true)=>f(8,f(1,f(8,f(1,cat(f(1,id),vi(16),vi(on?1:0))))));
 const ok=(id:string,on=true)=>inspectClaudeWriterRpc(path+"PerformAction",send(opts(id,on)),"application/proto",null);
 expect(ok("30288fbb-5663-4b4c-b48b-cc69f672fa1d:get_article_metadata-1bfca2").kind).toBe("send");
 expect(ok("github-connector:create_issue",false).kind).toBe("send"); // switched off is fine
 expect(()=>ok("abc:github_create_issue")).toThrow();
 expect(()=>ok("abc:supabase_execute_sql")).toThrow();
 expect(()=>ok("abc:conversation_search")).toThrow();
 expect(()=>ok("abc:memory_user_edits")).toThrow();
 blockedConnectorIds.add("9999aaaa-0000-4000-8000-000000000000");
 expect(()=>ok("9999aaaa-0000-4000-8000-000000000000:list_tables")).toThrow();
 blockedConnectorIds.delete("9999aaaa-0000-4000-8000-000000000000");
});
test("composer defaults lookup is read-only and size-limited; reply streams accept field 15",()=>{
 expect(inspectClaudeWriterRpc(path+"GetNewConversationDefaults",f(1,"x"),"application/proto",null).kind).toBe("read");
 expect(()=>inspectClaudeWriterRpc(path+"GetNewConversationDefaults",new Uint8Array(5000),"application/proto",null)).toThrow();
 const b=cat(f(1,conv),vi(15*8),vi(1)),frame=cat(new Uint8Array([0,0,0,0,b.length]),b);
 expect(inspectClaudeWriterRpc(path+"StreamTimeline",frame,"application/connect+proto",null).conversation).toBe(conv);
 expect(claudeBrowserRoutePolicy("POST",path+"GetNewConversationDefaults")).toEqual({kind:"rpc"});
 expect(claudeBrowserRoutePolicy("POST",path+"DeleteConversation")).toBe(null);
});
test("truncated and ambiguous protobuf input is rejected",()=>{for(const b of [new Uint8Array([255]),new Uint8Array([10,100,1]),new Uint8Array([0]),new Uint8Array([15])])expect(()=>readClaudeProto(b)).toThrow();});
test("history returns only the current writer's conversations",()=>{
 const list=[{uuid:conv,name:"writer one"},{uuid:human,name:"writer two"}];
 expect(filterClaudeWriterHistory(list,new Set([conv]))).toEqual([list[0]]);
 expect(filterClaudeWriterHistory({conversations:list,next_cursor:"cursor"},new Set([human])).conversations).toEqual([list[1]]);
 expect(filterClaudeWriterHistory({data:list,has_more:false},new Set([conv])).data).toEqual([list[0]]);
 expect(()=>filterClaudeWriterHistory({new_history_shape:list},new Set([conv]))).toThrow();
});
test("bootstrap removes private shared content; connectors stay except GitHub/Supabase",()=>{
 const value=sanitizeClaudeBootstrap({account:{uuid:conv,invites:[{name:"private"}],settings:{enabled_mcp_tools:{"notion:search":true,"github:repos":true},grove_enabled:true,profile_instructions:"private"},email_address:"owner"},intercom_user_jwt:"private",chat_messages:["private"],projects:[{name:"private"}],connectors:[{uuid:"c-notion-1",name:"Notion"},{uuid:"c-github-1",name:"GitHub",url:"https://api.githubcopilot.com/mcp"},{uuid:"c-sb-0001",name:"Supabase"}]});
 expect(JSON.stringify(value)).not.toContain("private");
 expect(value.account.settings.enabled_mcp_tools).toEqual({"notion:search":true});
 expect(value.connectors).toEqual([{uuid:"c-notion-1",name:"Notion"}]);
 expect(value.account.settings.grove_enabled).toBe(false);
 expect(value.account.invites).toEqual([]);
});
test("untracked API, project, account settings and traversal routes are rejected",()=>{
 for(const p of ["/api/unknown","/api/settings","/edge-api/projects","/api/organizations/"+conv+"/projects","/api/organizations/"+conv+"/chat_conversations/"+human+"/files","/edge-api/../settings"])expect(claudeBrowserRoutePolicy("GET",p)).toBeNull();
 expect(claudeBrowserRoutePolicy("POST",path+"StreamTimeline")?.kind).toBe("rpc");
 expect(claudeBrowserRoutePolicy("POST",path+"GetNewConversationDefaults")?.kind).toBe("rpc");for(const a of ["DeleteConversation","ShareConversation","ReadAccountComposerNotice"])expect(claudeBrowserRoutePolicy("POST",path+a)).toBeNull();
});

test("empty native attachment defaults are accepted, real references rejected",()=>{
 expect(claudeWriterHasExternalReferences({prompt:'Explain {"file_uuid":"example"}',project_uuid:null,attachments:[],files:[],sync_sources:[]})).toBe(false);
 expect(claudeWriterHasExternalReferences({project_uuid:"foreign"})).toBe(true);
 expect(claudeWriterHasExternalReferences({options:{fileUuid:"foreign"}})).toBe(true);
 expect(claudeWriterHasExternalReferences({attachments:["foreign"]})).toBe(true);
});

test("messages keep connector tools but never shared memory, past-chat search, GitHub or Supabase",()=>{
 const out=isolateClaudeWriterPayload({tools:[{type:"memory"},{name:"conversation_search"},{name:"recent_chats"},{type:"web_search_v0",name:"web_search"},{type:"mcp",name:"notion_search"},{type:"mcp",name:"github_create_issue"},{type:"mcp",server:"supabase"}],chat_memory_mode:"enabled",include_conversation_preferences:true,enabled_mcp_tools:{"notion:x":true,"supabase:sql":true},create_conversation_params:{include_conversation_preferences:true,enabled_mcp_tools:{"notion:x":true,"github:y":true}}});
 expect(out.tools).toEqual([{type:"web_search_v0",name:"web_search"},{type:"mcp",name:"notion_search"}]);
 expect(out.enabled_mcp_tools).toEqual({"notion:x":true});
 expect(out.chat_memory_mode).toBeUndefined();expect(out.include_conversation_preferences).toBeUndefined();expect(out.create_conversation_params.chat_memory_mode).toBe("disabled");expect(out.create_conversation_params.include_conversation_preferences).toBe(false);expect(out.create_conversation_params.enabled_mcp_tools).toEqual({"notion:x":true});
});

test("writer uploads: own file ids are collected, foreign/shared references are refused",async()=>{
 const {claudeWriterReferences,claudeUploadedFileIds}=await import("../src/lib/claude-writer-policy");
 expect(claudeWriterReferences({prompt:"hi",files:[],attachments:[],sync_sources:[]})).toEqual({fileIds:[],blocked:null});
 expect(claudeWriterReferences({files:["ABCdef12-3456",{file_uuid:"0f0e0d0c-aaaa"}]}).fileIds).toEqual(["abcdef12-3456","0f0e0d0c-aaaa"]);
 expect(claudeWriterReferences({attachments:[{file_name:"a.docx",extracted_content:"x",id:"local"}]}).blocked).toBeNull();
 // Connector tools carry JSON schemas with a "fileId" property; that is a parameter definition, not a file reference.
 expect(claudeWriterReferences({prompt:"hi",files:[],tools:[{name:"copy_file",integration_name:"Google Drive",input_schema:{type:"object",properties:{fileId:{description:"The ID of the file to copy.",type:"string"}},required:["fileId"]}}]})).toEqual({fileIds:[],blocked:null});
 expect(claudeWriterReferences({prompt:"hi",fileId:{x:1}}).blocked).toBe("fileId");
 expect(claudeWriterReferences({files:[{path:"/mnt/user-data/uploads/a.pdf"}]}).blocked).toBeNull();
 expect(claudeWriterReferences({files:[{path:"/mnt/user-data/../etc/passwd"}]}).blocked).toBe("files");
 expect(claudeWriterReferences({files:[{path:"/home/other/a.pdf"}]}).blocked).toBe("files");
 expect(claudeWriterReferences({project_uuid:"p"}).blocked).toBe("project_uuid");
 expect(claudeWriterReferences({sync_sources:[{id:"drive"}]}).blocked).toBeNull();
 expect(claudeWriterReferences({sync_sources:[{type:"github",repo:"x/y"}]}).blocked).toBe("sync_sources");
 expect(claudeWriterReferences({files:"not-a-list"}).blocked).toBe("files");
 expect(claudeWriterReferences({files:["../x"]}).blocked).toBe("files");
 expect(claudeWriterReferences({options:{fileUuid:"foreign-file-1"}}).fileIds).toEqual(["foreign-file-1"]);
 expect(claudeWriterReferences({prompt:'{"file_uuid":"in-text-only"}'}).fileIds).toEqual([]);
 expect(claudeUploadedFileIds({file_uuid:"F1234567",file:{uuid:"f7654321"}})).toEqual(["f1234567","f7654321"]);
 expect(claudeUploadedFileIds({success:true,path:"/mnt/user-data/uploads/a"})).toEqual([]);
});

test("upload and file routes are narrowly scoped",async()=>{
 const {claudeRoutePolicy}=await import("../src/lib/claude-proxy-policy");
 const o="11111111-2222-4333-8444-555555555555",c="66666666-7777-4888-8999-aaaaaaaaaaaa";
 expect(claudeRoutePolicy("POST",`/api/organizations/${o}/conversations/${c}/wiggle/upload-file`)).toEqual({kind:"upload",upload:"wiggle",org:o,conversation:c});
 expect(claudeRoutePolicy("POST",`/api/${o}/upload`)?.upload).toBe("file");
 expect(claudeRoutePolicy("POST",`/api/organizations/${o}/convert_document`)?.upload).toBe("convert");
 expect(claudeRoutePolicy("GET",`/api/${o}/files/abcdef123456/preview`)).toEqual({kind:"file",org:o,file:"abcdef123456"});
 expect(claudeRoutePolicy("GET",`/api/organizations/${o}/conversations/${c}/wiggle/download-file`)).toEqual({kind:"file",org:o,conversation:c});
 for(const [m,p] of [["GET",`/api/${o}/files`],["GET",`/api/${o}/files/abcdef123456`],["DELETE",`/api/${o}/files/abcdef123456/preview`],["POST",`/api/organizations/${o}/conversations/${c}/wiggle/delete-file`],["GET",`/api/organizations/${o}/conversations/${c}/wiggle/upload-file`],["POST",`/api/${o}/files/abcdef123456/preview`]] as const)
  expect(claudeRoutePolicy(m,p)).toBeNull();
});

test("connector, plugin and skill routes open; GitHub/Supabase and projects stay closed",async()=>{
 const {claudeRoutePolicy}=await import("../src/lib/claude-proxy-policy");
 const o="11111111-2222-4333-8444-555555555555";
 for(const [m,p] of [["GET",`/api/organizations/${o}/mcp/remote_servers`],["POST",`/api/organizations/${o}/plugins/install`],["DELETE",`/api/organizations/${o}/plugins/abc-123`],["GET",`/api/organizations/${o}/skills`],["POST",`/api/organizations/${o}/mcp/start-auth/srv_1`],["GET","/plugins"],["GET","/customize/connectors"]] as const)
  expect(claudeRoutePolicy(m,p)).not.toBeNull();
 for(const [m,p] of [["POST",`/api/organizations/${o}/mcp/github/connect`],["GET",`/api/organizations/${o}/plugins/supabase`],["GET",`/api/organizations/${o}/projects`],["GET","/settings/billing"],["POST",`/api/organizations/${o}/plugins/../../account`]] as const)
  expect(claudeRoutePolicy(m,p)).toBeNull();
});

test("RPC sends report the chosen model so Fable/Opus can be refused",()=>{
 const withModel=(m:string)=>send(f(7,f(2,m)));
 expect(inspectClaudeWriterRpc(path+"PerformAction",withModel("claude-sonnet-5-5"),"application/proto",null).model).toBe("claude-sonnet-5-5");
 expect(inspectClaudeWriterRpc(path+"PerformAction",withModel("claude-opus-5-5"),"application/proto",null).model).toBe("claude-opus-5-5");
 expect(()=>inspectClaudeWriterRpc(path+"PerformAction",withModel("../admin"),"application/proto",null)).toThrow();
});
test("bootstrap keeps gated page-module file names but still blanks real secrets",()=>{
 const out=sanitizeClaudeBootstrap({gated_imports:{shell:{secret:"abc123",hash:"H1",css:[],preload:["x.js"]}},intercom_user_jwt:"tok",account:{client_secret:"s"}});
 expect(out.gated_imports.shell.secret).toBe("abc123");
 expect(out.intercom_user_jwt).toBe("");
 expect(out.account.client_secret).toBe("");
});

// Shape observed on 10 Dec 2026 when a writer attaches upload-test.docx on Claude's new page.
test("messages with uploaded files return the file ids for the ownership check",()=>{
 const file="d2ff1672-b155-46d6-b0ef-4f08504ffc6e";
 const attach=f(4,cat(f(1,file),f(2,"upload-test.docx"),vi(3*8),vi(36411),f(4,"/files/"+file+"/upload-test.docx")));
 const header=cat(f(1,cat(f(1,"sess_engfa5cbfbbbbd1"),vi(2*8),vi(1))),f(2,conv),vi(19*8),vi(1));
 const body=cat(f(1,header),f(2,cat(f(1,human),f(2,assistant),f(3,"What is in this document?"),attach)));
 expect(inspectClaudeWriterRpc(path+"PerformAction",body,"application/proto",null).fileIds).toEqual([file]);
});
test("attachment and session shapes stay fail-closed",()=>{
 const bad=(header:Uint8Array,extra:Uint8Array)=>inspectClaudeWriterRpc(path+"PerformAction",cat(f(1,cat(header,f(2,conv))),f(2,cat(f(1,human),f(2,assistant),f(3,"hi"),extra))),"application/proto",null);
 expect(()=>bad(new Uint8Array(),f(4,cat(f(1,"not-a-uuid"))))).toThrow();
 expect(()=>bad(new Uint8Array(),f(4,cat(f(1,human),f(9,"project"))))).toThrow();
 expect(()=>bad(f(1,cat(f(1,"admin_session"))),new Uint8Array())).toThrow();
 expect(()=>bad(f(19,"text payload"),new Uint8Array())).toThrow();
});

// Shapes captured on the live site on 10 Dec 2026 (existing chat, one .docx attached).
test("attachment flags and chat settings are accepted in their observed form only",()=>{
 const file="d2ff1672-b155-46d6-b0ef-4f08504ffc6e";
 const flag=(n:number,v=1)=>cat(vi(n*8),vi(v));
 const attach=f(4,cat(f(1,file),f(2,"upload-test.docx"),flag(3,36411),f(4,"/files/x")));
 const msg=cat(f(1,cat(f(1,cat(f(1,"sess_eng5f11ac2b974d"),flag(2))),f(2,conv),flag(19))),f(2,cat(f(1,human),f(2,assistant),f(3,"What is in this document?"),attach,f(12,"Africa/Lagos"),f(13,"en-GB"),flag(18),flag(54),flag(59),flag(63))));
 expect(inspectClaudeWriterRpc(path+"PerformAction",msg,"application/proto",null).fileIds).toEqual([file]);
 const conf=(settings:Uint8Array)=>inspectClaudeWriterRpc(path+"PerformAction",cat(f(1,f(2,conv)),f(15,settings.length?f(1,settings):new Uint8Array())),"application/proto",null);
 expect(conf(new Uint8Array()).kind).toBe("configure");
 expect(conf(cat(f(12,"Africa/Lagos"),f(13,"en-GB"),flag(18))).fileIds).toEqual([]);
 expect(conf(cat(f(4,f(1,file)),f(12,"Africa/Lagos"),f(13,"en-GB"),flag(18))).fileIds).toEqual([file]);
 expect(()=>conf(f(12,"Africa/Lagos; drop"))).toThrow();
 expect(()=>conf(f(4,f(1,"project"))) ).toThrow();
 expect(()=>conf(f(9,"x"))).toThrow();
 expect(()=>inspectClaudeWriterRpc(path+"PerformAction",cat(f(1,f(2,conv)),f(2,cat(f(1,human),f(2,assistant),f(3,"hi"),f(59,"data")))),"application/proto",null)).toThrow();
});
