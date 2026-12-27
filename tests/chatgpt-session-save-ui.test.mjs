import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { chatGptSessionSaveMessage } from '../src/lib/chatgpt-session-save-message.ts';
const dom=new JSDOM('<div id="root"></div>',{url:'https://topratedseotools.com/admin/tools/chatgpt'});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const React=await import('react');const {act}=React;
const {createRoot}=await import('react-dom/client');
const queryModule=await import('@tanstack/react-query');
const {QueryClient,QueryClientProvider}=queryModule;
const require=createRequire(import.meta.url);
const source=readFileSync(new URL('../src/components/admin/ChatGptAccountsCard.tsx',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
async function mount(reloading=false){
 let active=reloading,status={id:'save-operation',account_key:'account_2',status:'pending',message:'Recovering chat and file backups…'},calls=0;
 const notices=[],checks=[];
 const functions={
  adminListChatGptAccounts:async()=>({can_manage:true,pending_save:active&&status.status==='pending'?status:null,accounts:[1,2].map(i=>({account_key:'account_'+i,status:'stored',verified_at:null,configured:true}))}),
  adminSaveChatGptSession:async()=>{calls++;active=true;return {...status};},
  adminGetChatGptSessionSaveStatus:async()=>({...status}),
  adminVerifyChatGptAccount:async({data})=>{checks.push(data);return {ok:true,message:data.session_data?"The pasted session can access ChatGPT":"ChatGPT account verified"};},
 };
 const modules={react:React,'@tanstack/react-query':queryModule,'lucide-react':{LoaderCircle:()=>React.createElement('span',{'data-spinner':true})},sonner:{toast:{success:message=>notices.push({kind:'success',message}),error:message=>notices.push({kind:'error',message})}},'@/lib/chatgpt-session.functions':functions,'@/lib/chatgpt-session-save-message':{chatGptSessionSaveMessage}};
 const exports={};new Function('require','exports',compiled)(name=>modules[name]??require(name),exports);
 const qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
 const root=createRoot(document.getElementById('root'));
 const flush=async()=>{for(let i=0;i<3;i++)await act(async()=>{await new Promise(r=>setTimeout(r,5));});};
 await act(async()=>root.render(React.createElement(QueryClientProvider,{client:qc},React.createElement(exports.ChatGptAccountsCard))));await flush();
 assert.equal(document.getElementById('account_1-session'),null,'Account 1 has no paste box');
 const input=()=>document.getElementById('account_2-session');
 const fill=async value=>{await act(async()=>{Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(input(),value);input().dispatchEvent(new window.Event('input',{bubbles:true}));});};
 const button=()=>input().parentElement.querySelector('button');
 return {qc,flush,input,fill,button,notices,checks,get calls(){return calls;},finish:async(next,message)=>{status={...status,status:next,message};await act(async()=>qc.invalidateQueries({queryKey:['admin-chatgpt-session-save']}));await flush();},close:async()=>{await act(async()=>root.unmount());qc.clear();}};
}
test('save keeps JSON and spinner until completion, then clears JSON and reports success',async()=>{
 const ui=await mount();try{
  await ui.fill('fresh session JSON');assert.equal(ui.input().value,'fresh session JSON');assert(!ui.button().disabled);
  await act(async()=>ui.button().click());await ui.flush();
  assert.equal(ui.calls,1);assert(ui.button().disabled);assert.equal(ui.input().value,'fresh session JSON');assert(document.querySelector('[role=status]'));assert.equal(ui.notices.length,0);
  await ui.finish('succeeded','Account session saved securely');
  assert.equal(ui.input().value,'');assert.equal(ui.notices[0].kind,'success');assert(!document.querySelector('[role=status]'));
 }finally{await ui.close();}
});
test('refresh resumes polling an existing task without re-submitting credentials',async()=>{
 const ui=await mount(true);try{
  assert.equal(ui.calls,0);assert.match(document.querySelector('[role=status]').textContent,/Recovering/);
  await ui.finish('failed','Account unchanged: backup incomplete');
  assert.equal(ui.calls,0);assert.equal(ui.notices[0].kind,'error');assert.match(ui.notices[0].message,/backup incomplete/);
 }finally{await ui.close();}
});
test('a failed backup preserves the pasted JSON and never reports a successful save',async()=>{
 const ui=await mount();try{
  await ui.fill('keep this fresh session');
  await act(async()=>ui.button().click());await ui.flush();
  await ui.finish('failed','Account unchanged: backup incomplete');
  assert.equal(ui.input().value,'keep this fresh session');
  assert(!ui.button().disabled);
  assert.equal(ui.notices.filter(n=>n.kind==='success').length,0);
  assert.equal(ui.notices[0].kind,'error');
 }finally{await ui.close();}
});
test('checking JSON in the form validates that candidate rather than the stored login',async()=>{
 const ui=await mount();try{
  assert.deepEqual(ui.checks,[{account_key:'account_2'}],'Account 1 has no stored login to verify');
  ui.checks.length=0;
  await ui.fill('fresh candidate JSON');
  const check=ui.input().parentElement.querySelectorAll('button')[1];
  assert.equal(check.textContent,'Check pasted session');
  await act(async()=>check.click());await ui.flush();
  assert.deepEqual(ui.checks,[{account_key:'account_2',session_data:'fresh candidate JSON'}]);
  assert.equal(ui.calls,0,'A check must not save the candidate');
  assert.equal(ui.input().value,'fresh candidate JSON');
  assert.match(ui.notices[0].message,/pasted session/);
  await ui.fill('');await act(async()=>check.click());await ui.flush();
  assert.deepEqual(ui.checks[1],{account_key:'account_2'},'An empty form still verifies the stored session');
 }finally{await ui.close();}
});
test.after(()=>dom.window.close());
