// The four apps customers must never reach through the shared ChatGPT account.
export const BLOCKED_CONNECTORS = {
  GitHub: 'connector_76869538009648d5b282a4bb21c3d157',
  Gmail: 'connector_2128aebfecb84f64a069897515042a44',
  Supabase: 'asdk_app_69d3e5ee6a708191baa733f7b8931995',
  'Remote Desktop Commander': 'asdk_app_6a057d268ebc81919918d37eec718425',
};
// Any way of naming one of them in a request: connector, plugin or account-link ids.
const BLOCKED_IDS = [
  ...Object.values(BLOCKED_CONNECTORS),
  'plugin_connector_1p_1a69035c238881919c4190932b2df699', 'pluginrel_6ae165a2d15c8191aec341171fdce720',
  'plugin_connector_1p_95d39881713c8191931482a62d6edff9', 'pluginrel_6a90cec942d081918e277126868c0912',
  'pluginrel_3608bbc21ae08191857e318df2b244b6', 'pluginrel_84a4970e3a6c81918fdf01f6ead22c97',
];
const APP_ADMIN = /\/(?:aip|connectors?|plugins?|apps|ps)(?:\/|$)/i;
const READ_BY_POST = /\/aip\/connectors\/(?:links\/)?list_accessible\/?$/i;
export const MAX_INSPECT_BYTES = 8 * 1024 * 1024;

const decode = url => { try { return decodeURIComponent(url); } catch { return url; } };
const namesBlockedApp = text => BLOCKED_IDS.some(id => text.includes(id));

/** Customers may look at apps but never connect, install, change or call these. */
export function blockedByPath(method, url) {
  const path = decode(url);
  if (namesBlockedApp(path)) return true;
  return !['GET', 'HEAD', 'OPTIONS'].includes(method) && APP_ADMIN.test(path.split('?')[0]) && !READ_BY_POST.test(path.split('?')[0]);
}
export function needsBodyCheck(req) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && /json|text\/plain/i.test(req.headers['content-type'] ?? '');
}
export const blockedByBody = buffer => namesBlockedApp(buffer.toString('utf8'));

/** True only when the signed-in account has none of the four apps linked. Unknown is false. */
export function appsAreClear(links) {
  if (!Array.isArray(links)) return false;
  const ids = new Set(Object.values(BLOCKED_CONNECTORS));
  return !links.some(l => ids.has(l?.connector_id) || /git ?hub|gmail|supabase|desktop.?commander/i.test(String(l?.name ?? '')));
}

export async function listAppLinks(cdpPort) {
  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  const target = targets.find(t => t.type === 'page' && t.url.startsWith('https://chatgpt.com/'));
  if (!target) throw Error('browser not on ChatGPT');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('browser timeout')), 15000);
      const done = (fn, v) => { clearTimeout(timer); fn(v); };
      socket.addEventListener('error', () => done(reject, Error('browser connection')), { once: true });
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
        awaitPromise: true, returnByValue: true,
        expression: `(async()=>{const s=await (await fetch('/api/auth/session',{cache:'no-store'})).json();if(!s.accessToken||s.error)throw Error('login');const r=await fetch('/backend-api/aip/connectors/links/list_accessible',{method:'POST',headers:{authorization:'Bearer '+s.accessToken,'content-type':'application/json'},body:'{"principals":[]}'});if(!r.ok)throw Error('list');const j=await r.json();return j.links.map(l=>({name:l.name,connector_id:l.connector_id}))})()`,
      } })), { once: true });
      socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        if (message.error || message.result?.exceptionDetails) return done(reject, Error('browser check'));
        done(resolve, message.result.result.value);
      });
    });
  } finally {
    socket.close();
  }
}

/** Re-checks the linked apps on a timer; a stale or failed answer closes customer access. */
export function createAppWatch({ list, clock = Date.now, maxAgeMs = 90_000, log = () => {} }) {
  let clear = false, checkedAt = 0, previous;
  return {
    async refresh() {
      try { clear = appsAreClear(await list()); checkedAt = clock(); }
      catch { /* keep the last answer until it goes stale */ }
      const now = this.clear();
      if (now !== previous) log({ component: 'app-watch', customersAllowed: now });
      previous = now;
    },
    clear: () => clear && clock() - checkedAt < maxAgeMs,
  };
}
