// Only synthetic QA identities are created. No provider login or existing writer is altered.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { supabaseAdmin } from '../../src/integrations/supabase/client.server';
import { createChatGPTProxyLaunch, handleChatGPTProxyRequest } from '../../src/lib/chatgpt-proxy.server';
import { pilotChatGptBootstrap, handlePilotVoiceConfiguration } from '../../src/lib/chatgpt-pilot-voice.server';
import { assertChatGptPilotAccess } from '../../src/lib/chatgpt-pilot-transport.server';

const db=supabaseAdmin as any;
const envPath='/etc/trst-chatgpt-pilot/app.env';
const recordPath='/etc/trst-chatgpt-pilot/qa-access.json';
const keep=process.argv.includes('--keep');
const origin='https://chatgpt-pilot.topratedseotools.com';
assert.equal(process.cwd(),'/home/ubuntu/pilots/chatgpt-account1');
assert.equal(process.env.CHATGPT_BROWSER_PILOT,'1');
if(process.argv.includes('--cleanup')) {
  if(!existsSync(recordPath)){ console.log('QA_ACCESS_ABSENT');process.exit(0); }
  const record=JSON.parse(readFileSync(recordPath,'utf8'));
  assert.equal(record.purpose,'Isolated Account 1 ChatGPT pilot acceptance');
  const identity=await db.auth.admin.getUserById(record.userId);
  assert(!identity.error && identity.data.user?.user_metadata?.is_qa_fixture===true);
  assert.equal(identity.data.user.user_metadata.purpose,record.purpose);
  const revoked=await db.from('tool_access_grants').update({status:'revoked'}).eq('id',record.grantId).eq('user_id',record.userId);
  assert(!revoked.error);
  const deleted=await db.auth.admin.deleteUser(record.userId);assert(!deleted.error);
  const text=readFileSync(envPath,'utf8');
  const current=JSON.parse(text.split('\n').find(line=>line.startsWith('CHATGPT_PILOT_USER_IDS='))!.split('=').slice(1).join('='));
  const remaining=String(current).split(',').filter(id=>id!==record.userId);
  if(!remaining.length)remaining.push(crypto.randomUUID());
  writeFileSync(envPath,text.split('\n').filter(line=>!line.startsWith('CHATGPT_PILOT_USER_IDS=')).join('\n')+'CHATGPT_PILOT_USER_IDS='+JSON.stringify(remaining.join(','))+'\n',{mode:0o600});
  unlinkSync(recordPath);console.log('QA_ACCESS_REMOVED');process.exit(0);
}
assert(!existsSync(recordPath),'A QA identity already exists. Inspect its expiry before replacing it.');
const original=readFileSync(envPath,'utf8');
const users:string[]=[];
const check=(result:any)=>{assert(!result.error,'QA database operation failed');return result.data;};
let retained=false;
try {
  const account=check(await db.from('tool_accounts').select('id').eq('tool_slug','chatgpt').limit(1).single());
  const result=await db.auth.admin.createUser({email:'chatgpt-pilot-qa-'+Date.now()+'@topratedseotools.com',
    password:randomBytes(32).toString('base64url'),email_confirm:true,
    user_metadata:{is_qa_fixture:true,purpose:'Isolated Account 1 ChatGPT pilot acceptance'}});
  assert(!result.error && result.data.user,'QA identity creation failed');
  const user=String(result.data.user.id);users.push(user);
  const expiresAt=new Date(Date.now()+3600000).toISOString();
  const grant=check(await db.from('tool_access_grants').insert({user_id:user,tool_slug:'chatgpt',account_id:account.id,
    status:'active',expires_at:expiresAt,notes:'Isolated pilot QA fixture; not a customer.'}).select('id').single());
  check(await db.from('chatgpt_user_controls').upsert({user_id:user,provider_account_key:'account_1',status:'active',device_limit:2}));
  process.env.CHATGPT_PILOT_USER_IDS=user;
  const next=original.split('\n').filter(line=>!line.startsWith('CHATGPT_PILOT_USER_IDS=')).join('\n')+'CHATGPT_PILOT_USER_IDS='+JSON.stringify(user)+'\n';
  writeFileSync(envPath,next,{mode:0o600});
  assertChatGptPilotAccess(user,'account_1');
  assert.throws(()=>assertChatGptPilotAccess(user,'account_2'));
  assert.throws(()=>assertChatGptPilotAccess('unlisted-fixture','account_1'));
  const launch=await createChatGPTProxyLaunch(user);
  const exchanged=await handleChatGPTProxyRequest(new Request(launch.launchUrl));
  assert.equal(exchanged.status,302,'The real ticket exchange must succeed');
  const cookies=exchanged.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  assert(cookies.includes('trst_cg_proxy='));
  const request=(path:string,headers:Record<string,string>={})=>new Request(origin+path,{headers:{cookie:cookies,...headers}});
  const bootstrap=await pilotChatGptBootstrap(request('/api/chatgpt-proxy-bootstrap'),'');
  assert.equal(bootstrap.status,200);
  const script=await bootstrap.text();
  assert(script.includes('iceTransportPolicy: "relay"'));
  assert.equal((await handlePilotVoiceConfiguration(new Request(origin+'/__trst/voice-config'))).status,403);
  assert.equal((await handlePilotVoiceConfiguration(request('/__trst/voice-config',{'sec-fetch-site':'cross-site'}))).status,403);
  // Before real DNS/TLS and TURN activation the authenticated voice endpoint must fail closed.
  const voice=await handlePilotVoiceConfiguration(request('/__trst/voice-config'));
  assert([200,503].includes(voice.status));
  if(voice.status===200){const configuration=await voice.json();assert(configuration.expiresAt>Date.now()/1000);assert(configuration.iceServers.length>0);}
  const replay=await handleChatGPTProxyRequest(new Request(launch.launchUrl));
  assert.equal(replay.status,403,'Launch tickets must not be reusable');
  if(keep){
    // Revoke the probe session; only a newly issued launch can be used later.
    check(await db.from('chatgpt_proxy_sessions').update({status:'revoked'}).eq('user_id',user));
    writeFileSync(recordPath,JSON.stringify({userId:user,grantId:grant.id,expiresAt,purpose:'Isolated Account 1 ChatGPT pilot acceptance'})+'\n',{mode:0o600});
    retained=true;
  }
  console.log(JSON.stringify({qaAdmission:'passed',ticketExchange:'passed',ticketReplay:'rejected',
    nativeBootstrap:'passed',anonymousVoice:'rejected',crossSiteVoice:'rejected',
    voiceConfiguration:voice.status===200?'configured':'unavailable-fails-closed',
    accountTwo:'rejected',unlistedWriter:'rejected',qaAccessRetained:retained,expiresInSeconds:retained?3600:0}));
} finally {
  if(!retained){
    writeFileSync(envPath,original,{mode:0o600});
    for(const id of users){const removed=await db.auth.admin.deleteUser(id);assert(!removed.error,'Disposable QA identity cleanup failed');}
  }
}
