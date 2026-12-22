import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, validateRelayRequest, BrowserConnection } from './relay.mjs';

test('only account one and provider origin enter the pilot, credentials are browser owned', () => {
  const base = { account:'account_1', path:'/backend-api/me', headers:{
    cookie:'writer-cookie', authorization:'Bearer writer', 'user-agent':'writer-agent',
    'x-forwarded-for':'192.0.2.1', 'sec-fetch-site':'same-origin', accept:'application/json',
  }};
  assert.deepEqual(validateRelayRequest(base).headers,{accept:'application/json'});
  for(const changes of [
    {account:'account_2'}, {account:undefined}, {path:'//outside.test/'}, {path:'/logout'},
    {path:'/api/auth/signout'}, {path:'/%2e%2e/settings'}, {path:'/x#secret'},
    {method:'GET',body:'invalid'}, {body:'a',bodyBase64:'YQ=='},
  ]) assert.throws(()=>validateRelayRequest({...base,...changes}));
});

test('the private relay refuses missing credentials, imported cookies and other accounts before browser calls', async () => {
  let calls = 0;
  const secret = 'synthetic-relay-key-'.padEnd(40,'x');
  const server = startRelay({port:0,secret,browser:{
    async relay(input,request,response) {
      calls++;
      response.writeHead(200,{'Content-Type':'text/event-stream'});
      response.end('data: {"text":"fixture response"}\n\n');
    },
  }});
  await new Promise(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  try {
    assert.equal((await fetch(url+'/request',{method:'POST',body:'{}'})).status,401);
    const send=(path,body)=>fetch(url+path,{method:'POST',headers:{Authorization:'Bearer '+secret},body:JSON.stringify(body)});
    assert.equal((await send('/session',{cookies:[{}]})).status,404);
    assert.equal((await send('/request',{account:'account_2',path:'/'})).status,400);
    assert.equal(calls,0);
    const response=await send('/request',{account:'account_1',path:'/backend-api/conversation',method:'POST',body:'{"prompt":"fixture"}'});
    assert.match(await response.text(),/fixture response/);
    assert.equal(calls,1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('native dictation uploads and speech audio responses preserve their binary payloads', async () => {
  const secret = 'synthetic-audio-key'.padEnd(40,'x');
  const recorded = Buffer.from([0,1,2,127,128,255]);
  const spoken = Buffer.from([73,68,51,0,255,1]);
  const server = startRelay({port:0,secret,browser:{
    async relay(input,request,response) {
      assert.equal(input.method,'POST');
      assert.equal(input.headers['content-type'],'audio/webm');
      assert.deepEqual(Buffer.from(input.bodyBase64,'base64'),recorded);
      response.writeHead(200,{'Content-Type':'audio/mpeg','Cache-Control':'no-store'});
      response.end(spoken);
    },
  }});
  await new Promise(resolve=>server.once('listening',resolve));
  try {
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/request',{
      method:'POST',headers:{Authorization:'Bearer '+secret},
      body:JSON.stringify({
        account:'account_1',path:'/backend-api/transcribe',method:'POST',
        headers:{'content-type':'audio/webm','user-agent':'writer-device'},
        bodyBase64:recorded.toString('base64'),
      }),
    });
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'audio/mpeg');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),spoken);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('a burst above the browser concurrency limit waits for a free slot instead of failing with 429', async () => {
  const browser = new BrowserConnection();
  for (let i = 0; i < 16; i++) browser.jobs.set('job' + i, {});
  const res = { once() {}, headersSent: false };
  const waiting = browser.waitForSlot(0, res, 2000);
  let settled = false; waiting.then(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(settled, false);
  browser.jobs.delete('job0'); browser.wake();
  assert.equal(await waiting, true);
});

test('a request that never gets a slot is refused after the wait limit', async () => {
  const browser = new BrowserConnection();
  for (let i = 0; i < 16; i++) browser.jobs.set('job' + i, {});
  assert.equal(await browser.waitForSlot(0, { once() {} }, 50), false);
  assert.equal(await browser.waitForSlot(65 * 1024 * 1024, { once() {} }, 50), false);
});
