import { createAccountRouter } from './router.mjs';
import { createSessionLookup } from './session-lookup.mjs';
import { createAppWatch, listAppLinks } from './guard.mjs';

const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw Error('Database configuration missing');
const headers = { apikey: key, ...(!key.startsWith('sb_secret_') ? { Authorization: 'Bearer ' + key } : {}) };
const watch = createAppWatch({ list: () => listAppLinks(9239), log: e => console.warn(JSON.stringify(e)) });
await watch.refresh();
setInterval(() => watch.refresh(), 20_000);
createAccountRouter({
  lookup: createSessionLookup({ base, headers }),
  appsClear: () => watch.clear(),
  ownerId: process.env.TRST_OWNER_CANARY_ID,
}).listen(6141, '127.0.0.1');
