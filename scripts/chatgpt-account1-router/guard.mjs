// What customers may not do on the shared ChatGPT account. The four apps stay linked for the owner.
// Each of them must be set to "Always ask" in ChatGPT: customers are never able to approve.
export const BLOCKED_CONNECTORS = {
  GitHub: 'connector_76869538009648d5b282a4bb21c3d157',
  Gmail: 'connector_2128aebfecb84f64a069897515042a44',
  Supabase: 'asdk_app_69d3e5ee6a708191baa733f7b8931995',
  'Remote Desktop Commander': 'asdk_app_6a057d268ebc81919918d37eec718425',
};
const BLOCKED_IDS = [
  ...Object.values(BLOCKED_CONNECTORS),
  'plugin_connector_1p_1a69035c238881919c4190932b2df699', 'pluginrel_6ae165a2d15c8191aec341171fdce720',
  'plugin_connector_1p_95d39881713c8191931482a62d6edff9', 'pluginrel_6a90cec942d081918e277126868c0912',
  'pluginrel_3608bbc21ae08191857e318df2b244b6', 'pluginrel_84a4970e3a6c81918fdf01f6ead22c97',
];
const BLOCKED_NAMES = /^(git ?hub|gmail|supabase|(remote )?desktop.?commander)$/i;
// Areas where a customer may read but never change anything.
const NO_CHANGES = /\/(?:aip|connectors?|plugins?|apps|ps|settings|flora)(?:\/|$)/i;
const READ_BY_POST = /\/aip\/connectors\/(?:links\/)?list_accessible\/?$/i;
const LISTING = /\/(?:aip|connectors?|plugins?|apps|ps)(?:\/|$)/i;
// Every way the ChatGPT page answers an approval prompt.
const APPROVAL_KEYS = new Set(['from_client', 'codex_mcp_elicitation_response']);
export const MAX_INSPECT_BYTES = 8 * 1024 * 1024;

const decode = url => { try { return decodeURIComponent(url); } catch { return url; } };
const pathOf = url => decode(url).split('?')[0];
const reading = method => ['GET', 'HEAD', 'OPTIONS'].includes(method);
const namesBlockedApp = text => BLOCKED_IDS.some(id => text.includes(id));

export function blockedByPath(method, url) {
  const path = pathOf(url);
  if (namesBlockedApp(decode(url))) return true;
  // Live voice can approve actions out of sight of this server.
  if (/\/realtime(?:\/|$)/i.test(path)) return true;
  return !reading(method) && NO_CHANGES.test(path) && !READ_BY_POST.test(path);
}
export function needsBodyCheck(req) {
  if (reading(req.method)) return false;
  const upload = /^(multipart|image|audio|video)\/|^application\/(octet-stream|pdf)/i.test(req.headers['content-type'] ?? '');
  return !upload || /conversation/i.test(pathOf(req.url));
}
const hasApprovalKey = value => !!value && typeof value === 'object' &&
  Object.entries(value).some(([key, child]) => APPROVAL_KEYS.has(key) || hasApprovalKey(child));

export function blockedByBody(buffer) {
  const text = buffer.toString('utf8');
  let json;
  try { json = JSON.parse(text); } catch { return namesBlockedApp(text) || [...APPROVAL_KEYS].some(k => text.includes(k)); }
  return namesBlockedApp(JSON.stringify(json)) || hasApprovalKey(json);
}

export const isListing = url => LISTING.test(pathOf(url));
const isBlockedEntry = entry => !!entry && typeof entry === 'object' && !Array.isArray(entry) &&
  [entry, entry.plugin, entry.app, entry.connector].some(o => o && typeof o === 'object' && Object.values(o).some(v =>
    typeof v === 'string' && (BLOCKED_IDS.includes(v) || BLOCKED_NAMES.test(v))));
/** Removes the four apps from an app listing before a customer sees it. */
export function hideBlockedApps(value) {
  if (Array.isArray(value)) return value.filter(v => !isBlockedEntry(v) && !BLOCKED_IDS.includes(v)).map(hideBlockedApps);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, child]) => !BLOCKED_IDS.includes(key) && !isBlockedEntry(child))
    .map(([key, child]) => [key, hideBlockedApps(child)]));
}
