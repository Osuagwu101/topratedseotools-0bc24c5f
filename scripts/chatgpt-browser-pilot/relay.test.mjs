import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, validateRelayRequest } from './relay.mjs';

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
