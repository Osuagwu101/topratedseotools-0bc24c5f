import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {WriterStore} from './writer-store.mjs';import {validateRelayRequest as route} from './relay.mjs';
test('writer operations cannot cross identities or replay',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const id=s.reserve('writer-a','Sentence one.');assert.equal(s.validate('writer-b',id,'Sentence one.','2'),false);assert.equal(s.validate('writer-a',id,'Unrelated text','2'),false);assert.equal(s.validate('writer-a',id,'Sentence one.','2'),true);assert.equal(s.validate('writer-a',id,'Sentence one.','2'),false);s.db.close();rmSync(d,{recursive:true});});
test('limits are immediate, durable and independent',()=>{const d=mkdtempSync(join(tmpdir(),'qb-')),path=join(d,'db');let s=new WriterStore(path);const user='00000000-0000-4000-8000-000000000001';s.setLimit(user,2);assert.ok(s.reserve(user,'one'));assert.ok(s.reserve(user,'two'));assert.equal(s.reserve(user,'three'),null);assert.equal(s.status('other').used,0);s.setLimit(user,1);assert.equal(s.reserve(user,'four'),null);s.db.close();s=new WriterStore(path);assert.equal(s.status(user).used,2);s.setLimit(user,3);assert.ok(s.reserve(user,'five'));s.db.close();rmSync(d,{recursive:true});});
test('failed submission refund belongs only to its writer',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const id=s.reserve('a','text');s.refund('b',id);assert.equal(s.status('a').used,1);s.refund('a',id);assert.equal(s.status('a').used,0);s.refund('a',id);assert.equal(s.status('a').used,0);s.db.close();rmSync(d,{recursive:true});});
test('only observed provider processing and bootstrap routes allowed',()=>{assert.equal(route({path:'/api/paraphraser/single-paraphrase/2',method:'POST',body:'{}'}).method,'POST');for(const path of ['/api/auth/sign-out','/api/auth/update-user-profile','/api/projects','/api/history','//other.test','/api/payments/checkout'])assert.throws(()=>route({path,method:'POST',body:'{}'}));assert.throws(()=>route({path:'/ssrprops?lib=@quillbot/projects'}));assert.throws(()=>route({path:'/__host/media.quillbot.com/api/history'}));assert.deepEqual(route({path:'/',headers:{cookie:'private',authorization:'private',useridtoken:'private'}}).headers,{});});

test('history ownership and helper binding are enforced',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));assert.equal(s.status('fresh').daily_limit,null);s.saveHistory('a','encrypted-a','hash-a');assert.equal(s.history('a').length,1);assert.equal(s.history('b').length,0);const op=s.reserve('a','One original sentence.');assert.equal(s.validate('a',op,'One original sentence.','/api/paraphraser/single-paraphrase/2'),true);s.recordOutput('a',op,{data:[{paras_3:[{alt:'One revised sentence.'}]}]});assert.equal(s.helper('a',op,'/api/paraphraser/single-flip',{text:'Unrelated sentence.',alt:'One revised sentence.',mode:2}),false);assert.equal(s.helper('b',op,'/api/paraphraser/single-flip',{text:'One original sentence.',alt:'One revised sentence.',mode:2}),false);assert.equal(s.helper('a',op,'/api/paraphraser/single-flip',{text:'One original sentence.',alt:'One revised sentence.',mode:2}),true);s.db.close();rmSync(d,{recursive:true});});
test('no daily limit unless Admin sets one, and clearing restores unlimited',()=>{const d=mkdtempSync(join(tmpdir(),'qb-'));const s=new WriterStore(join(d,'db'));const u='00000000-0000-4000-8000-000000000009';for(let i=0;i<60;i++)assert.ok(s.reserve(u,'t'+i));assert.equal(s.status(u).used,60);s.setLimit(u,60);assert.equal(s.reserve(u,'over'),null);s.setLimit(u,null);assert.equal(s.status(u).daily_limit,null);assert.ok(s.reserve(u,'again'));s.db.close();rmSync(d,{recursive:true});});

test("QuillBot account widget uses the signed-in writer and can be dismissed and reopened", async () => {
  const { runInNewContext, Script } = await import("node:vm");
  const { mountQuillBotAccountWidget, bootstrapPrelude } = await import("./writer-bootstrap.mjs");
  assert.doesNotThrow(() => new Script(bootstrapPrelude("test-writer")));
  function element(tag) {
    return {
      tag, children: [], style: {}, attributes: {},
      append(...children) { this.children.push(...children); },
      setAttribute(key, value) { this.attributes[key] = value; },
      focus() { this.focused = true; },
    };
  }
  function find(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children) {
      const match = find(child, predicate);
      if (match) return match;
    }
  }
  const body = element("body");
  const profileEvents = {};
  const window = { addEventListener(name, run) { profileEvents[name] = run; } };
  const values = new Map();
  let historyOpened = false;
  const context = {
    document: { body, createElement: element, getElementById: (id) => find(body, (item) => item.id === id) },
    window,
    localStorage: { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) },
    setInterval() {},
    fetchUsage: async () => ({ ok: true, json: async () => ({ used: 3, daily_limit: 10 }) }),
    openHistory: () => { historyOpened = true; },
  };
  runInNewContext(`(${mountQuillBotAccountWidget.toString()})(fetchUsage, openHistory)`, context);
  const panel = context.document.getElementById("trst-qb-account-widget");
  const pill = context.document.getElementById("trst-qb-account-widget-tab");
  const close = find(panel, (item) => item.attributes["aria-label"] === "Hide Top Rated SEO Tools widget");
  window.__trstQbWriter = { name: "Example Writer", email: "writer@example.test" };
  profileEvents["trst-qb-writer-ready"]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(find(panel, (item) => item.textContent === "Top Rated SEO Tools"));
  assert.ok(find(panel, (item) => item.textContent === "Example Writer"));
  assert.ok(find(panel, (item) => item.textContent === "writer@example.test"));
  assert.ok(find(panel, (item) => item.textContent === "3 / 10"));
  close.onclick();
  assert.equal(panel.style.display, "none");
  assert.equal(pill.focused, true);
  assert.equal(values.get("account_widget_collapsed"), "1");
  find(body, (item) => item.textContent === "My history").onclick();
  assert.equal(historyOpened, true);
  pill.onclick();
  assert.equal(panel.style.display, "block");
  assert.equal(pill.style.display, "none");
  assert.equal(close.focused, true);
});
