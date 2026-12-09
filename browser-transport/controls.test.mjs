import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {WriterStore} from './writer-store.mjs';import {validateRelayRequest as route} from './relay.mjs';
test('writer operations cannot cross identities or replay',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const id=s.reserve('writer-a','Sentence one.');assert.equal(s.validate('writer-b',id,'Sentence one.','2'),false);assert.equal(s.validate('writer-a',id,'Unrelated text','2'),false);assert.equal(s.validate('writer-a',id,'Sentence one.','2'),true);assert.equal(s.validate('writer-a',id,'Sentence one.','2'),false);s.db.close();rmSync(d,{recursive:true});});
test('limits are immediate, durable and independent',()=>{const d=mkdtempSync(join(tmpdir(),'qb-')),path=join(d,'db');let s=new WriterStore(path);const user='00000000-0000-4000-8000-000000000001';s.setLimit(user,2);assert.ok(s.reserve(user,'one'));assert.ok(s.reserve(user,'two'));assert.equal(s.reserve(user,'three'),null);assert.equal(s.status('other').used,0);s.setLimit(user,1);assert.equal(s.reserve(user,'four'),null);s.db.close();s=new WriterStore(path);assert.equal(s.status(user).used,2);s.setLimit(user,3);assert.ok(s.reserve(user,'five'));s.db.close();rmSync(d,{recursive:true});});
test('failed submission refund belongs only to its writer',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const id=s.reserve('a','text');s.refund('b',id);assert.equal(s.status('a').used,1);s.refund('a',id);assert.equal(s.status('a').used,0);s.refund('a',id);assert.equal(s.status('a').used,0);s.db.close();rmSync(d,{recursive:true});});
test('only observed provider processing and bootstrap routes allowed',()=>{assert.equal(route({path:'/api/paraphraser/single-paraphrase/2',method:'POST',body:'{}'}).method,'POST');for(const path of ['/api/auth/sign-out','/api/auth/update-user-profile','/api/projects','/api/history','//other.test','/api/payments/checkout'])assert.throws(()=>route({path,method:'POST',body:'{}'}));assert.throws(()=>route({path:'/ssrprops?lib=@quillbot/projects'}));assert.throws(()=>route({path:'/__host/media.quillbot.com/api/history'}));assert.deepEqual(route({path:'/',headers:{cookie:'private',authorization:'private',useridtoken:'private'}}).headers,{});});

test('history ownership and helper binding are enforced',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));assert.equal(s.status('fresh').daily_limit,null);s.saveHistory('a','encrypted-a','hash-a');assert.equal(s.history('a').length,1);assert.equal(s.history('b').length,0);const op=s.reserve('a','One original sentence.');assert.equal(s.validate('a',op,'One original sentence.','/api/paraphraser/single-paraphrase/2'),true);s.recordOutput('a',op,{data:[{paras_3:[{alt:'One revised sentence.'}]}]});assert.equal(s.helper('a',op,'/api/paraphraser/single-flip',{text:'Unrelated sentence.',alt:'One revised sentence.',mode:2}),false);assert.equal(s.helper('b',op,'/api/paraphraser/single-flip',{text:'One original sentence.',alt:'One revised sentence.',mode:2}),false);assert.equal(s.helper('a',op,'/api/paraphraser/single-flip',{text:'One original sentence.',alt:'One revised sentence.',mode:2}),true);s.db.close();rmSync(d,{recursive:true});});
test('no daily limit unless Admin sets one, and clearing restores unlimited',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const u='00000000-0000-4000-8000-000000000009';for(let i=0;i<60;i++)assert.ok(s.reserve(u,'t'+i));assert.equal(s.status(u).used,60);s.setLimit(u,60);assert.equal(s.reserve(u,'over'),null);s.setLimit(u,null);assert.equal(s.status(u).daily_limit,null);assert.ok(s.reserve(u,'again'));s.db.close();rmSync(d,{recursive:true});});

test("workspace recovery routes writers back to the dashboard and offers retry", async () => {
  const { workspaceError } = await import("../runtime/workspace.mjs");
  const denied = workspaceError(401);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.match(await denied.text(), /Open writer dashboard/);
  assert.match(await workspaceError(503, true).text(), /href="\/">Retry/);
});

test("a stalled workspace check has a bounded deadline", async () => {
  const { withinWorkspaceDeadline } = await import("../runtime/workspace.mjs");
  assert.equal(await withinWorkspaceDeadline(Promise.resolve("ready")), "ready");
  await assert.rejects(withinWorkspaceDeadline(new Promise(() => {}), 5), /timed out/);
});

test("a visible writer editor opens only after verified auth, without React internals", async () => {
  const { isQuillBotEditorReady } = await import("./writer-bootstrap.mjs");
  const editor = { isConnected: true, getClientRects: () => [{}], matches: () => false };
  assert.equal(isQuillBotEditorReady(true, editor), true);
  assert.equal(isQuillBotEditorReady(false, editor), false);
  assert.equal(isQuillBotEditorReady(true, undefined), false);
  assert.equal(isQuillBotEditorReady(true, { ...editor, getClientRects: () => [] }), false);
  assert.equal(isQuillBotEditorReady(true, { ...editor, matches: () => true }), false);
});

test("native workspace respects upstream retry intervals and displays recovery", async () => {
  const { retryAfterSeconds, workspaceChallenge } = await import("../runtime/workspace.mjs");
  const now = Date.parse("2026-12-09T05:00:00Z");
  assert.equal(retryAfterSeconds("120", now), 120);
  assert.equal(retryAfterSeconds("Wed, 09 Dec 2026 05:02:00 GMT", now), 120);
  assert.equal(retryAfterSeconds(null, now), 60);
  const result = workspaceChallenge(34);
  assert.equal(result.status, 429);
  assert.equal(result.headers.get("retry-after"), "34");
  assert.match(await result.text(), /Try again in 34 seconds/);
});
