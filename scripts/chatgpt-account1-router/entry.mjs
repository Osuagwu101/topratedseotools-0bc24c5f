import { readFileSync } from 'node:fs';
import { createAccountRouter } from './router.mjs';
import { createSessionLookup } from './session-lookup.mjs';

const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw Error('Database configuration missing');
const headers = { apikey: key, ...(!key.startsWith('sb_secret_') ? { Authorization: 'Bearer ' + key } : {}) };
// closed: owner only. test: owner only, and treated as a customer. open: customers admitted.
const mode = () => { try { return readFileSync('/etc/trst-chatgpt-router/mode', 'utf8').trim(); } catch { return 'closed'; } };
createAccountRouter({
  lookup: createSessionLookup({ base, headers }),
  mode,
  ownerId: process.env.TRST_OWNER_CANARY_ID,
}).listen(6141, '127.0.0.1');
