// Adapts QuillBot's core client bundle so the shared provider session drives auth,
// instead of the page trying to sign itself in. Anchors are matched structurally and
// the minified identifiers are discovered at adapt time, so QuillBot's periodic
// re-minification (which only renames variables) keeps working without a re-pin.

const DISCOVER = {
  dn:    /(\w+)=(\w+)\("dn",(\w)=>\{(\w+)\.dispatch\(\3\)\}\)/,
  core:  /e\("dl",(\w+)=\w+\(\w+,window\.__QUILLBOT_CORE_STATE__\|\|\{common:\w+,user:\{\}\},\w+\(\)\)\),delete window\.__QUILLBOT_CORE_STATE__/,
  auth:  /(\w+)\(\{[^{}]*syncedWithDb:/,
  reg:   /registerFirebaseListeners\(\)\{/,
  upd:   /(\w+\(this,"updateDetails",async\((\w),(\w),(\w)\)=>\{)/,
  force: /(async forceRefreshUserToken\((\w)=!0\)\{)/,
};

export function clientBundleHasAuth(source){
  return DISCOVER.reg.test(source) && source.includes('__QUILLBOT_CORE_STATE__');
}

function requireOnce(source, re, label){
  const m = [...source.matchAll(new RegExp(re.source, 'g'))];
  if(m.length !== 1) throw Error('QuillBot client anchor '+label+' matched '+m.length);
  return m[0];
}

function requireConsistent(source, re, label){
  const all = [...source.matchAll(new RegExp(re.source, 'g'))];
  const names = [...new Set(all.map(m=>m[1]))];
  if(all.length === 0 || names.length !== 1) throw Error('QuillBot client anchor '+label+' resolved to '+names.length+' names');
  return all[0];
}
export function adaptClient(source){
  if(!clientBundleHasAuth(source)) throw Error('QuillBot client adapter: not the auth bundle');
  const dn   = requireOnce(source, DISCOVER.dn,   'dn');
  const core = requireOnce(source, DISCOVER.core, 'core');
  const auth = requireConsistent(source, DISCOVER.auth, 'auth');
  requireOnce(source, DISCOVER.reg,   'reg');
  requireOnce(source, DISCOVER.upd,   'updateDetails');
  requireOnce(source, DISCOVER.force, 'forceRefreshUserToken');
  const DISPATCH = dn[1];
  const STORE    = dn[4];
  const ACTION   = auth[1];
  if(core[1] !== STORE) throw Error('QuillBot client adapter: store name mismatch '+core[1]+'/'+STORE);

  const sync = `async trstSync(success){
 if(this.trstSyncing)return this.trstSyncing;
 this.trstSyncing=(async()=>{
  for(let attempts=0;!${STORE}&&attempts<200;attempts++)await new Promise(r=>setTimeout(r,50));
  if(!${STORE})throw Error('QuillBot UI did not initialize');
  let state;
  try{const r=await fetch('/__qbtest/__trst/auth-state',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Assigned QuillBot session unavailable');state=await r.json();if(!state.authenticated||!state.premium)throw Error('Assigned Premium session unavailable');}
  catch(error){if(!window.__trstQbSyncedOnce){window.__trstQbAuthReady=false;this.authenticated=false;this.premium=false;this.user=null;this.idToken=null;${DISPATCH}(${ACTION}({isAuthenticated:false,premium:false,syncedWithDb:true}));}throw error;}
  const changed=this.authenticated!==state.authenticated||this.premium!==state.premium||this.uid!==state.uid;
  const user={uid:state.uid,email:state.email,displayName:state.name,emailVerified:true,premium:state.premium,acceptedPremiumModesTnc:state.accepted_premium_modes_tnc,providerData:[],metadata:{},getIdToken:async()=>state.client_token};
  this.auth={currentUser:user};this.user=user;this.uid=user.uid;this.authenticated=state.authenticated;this.premium=state.premium;this.idToken=state.client_token;this.userType='account';this.sessionsExceeded=false;this.sessExT=Date.parse(state.session_expires_at);
  document.cookie='authenticated=true; Path=/; Secure; SameSite=Lax';
  document.cookie='premium='+String(state.premium)+'; Path=/; Secure; SameSite=Lax';
  document.cookie='useridtoken='+state.client_token+'; Path=/; Secure; SameSite=Lax';
  document.cookie='acceptedPremiumModesTnc='+String(state.accepted_premium_modes_tnc)+'; Path=/; Secure; SameSite=Lax';
  window.__trstQbAuthReady=true;window.__trstQbSyncedOnce=true;window.__trstQbWriter={name:state.name,email:state.email};
  const payload={uid:user.uid,email:user.email,fullName:state.name,isAuthenticated:state.authenticated,premium:state.premium,syncedWithDb:true,userType:'account',emailVerified:true,sessionsExceeded:false,acceptedPremiumModesTnc:state.accepted_premium_modes_tnc};
  if(changed)${DISPATCH}(${ACTION}(payload));
  this.updateGlobalsCharLimit();if(changed)this.update();
  if(typeof success==='function')success();
  return state;
 })();
 try{return await this.trstSyncing;}finally{this.trstSyncing=null;}
}
`;

  let out = source.replace(DISCOVER.reg, sync + 'registerFirebaseListeners(){if(window.__trstQbProxy){this.trstSync().catch(()=>{});this.trstRefresh=setInterval(()=>this.trstSync().catch(()=>{}),60000);return;}');
  out = out.replace(DISCOVER.upd, (m, full, a1, a2) => full + 'if(window.__trstQbProxy)return this.trstSync(' + a2 + ');');
  out = out.replace(DISCOVER.force, (m, full) => full + 'if(window.__trstQbProxy)return this.idToken||(await this.trstSync()).client_token;');
  out = out.replace(DISCOVER.dn, (m, name, def, arg, store) => name + '=' + def + '("dn",' + arg + '=>{if(!' + store + '&&window.__trstQbProxy){(window.__trstQbPendingActions??=[]).push(' + arg + ');return ' + arg + ';}return ' + store + '.dispatch(' + arg + ')})');
  out = out.replace(DISCOVER.core, (m) => m.replace(',delete window.__QUILLBOT_CORE_STATE__', ',(window.__trstQbPendingActions||[]).splice(0).forEach(a=>' + STORE + '.dispatch(a)),delete window.__QUILLBOT_CORE_STATE__'));

  for(const needle of ['trstSync','__trstQbProxy','__trstQbPendingActions'])
    if(!out.includes(needle)) throw Error('QuillBot client adapter: injection incomplete ('+needle+')');
  if(out === source) throw Error('QuillBot client adapter: no changes applied');
  return out;
}
