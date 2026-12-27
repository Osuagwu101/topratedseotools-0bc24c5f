const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
/** Read-only lookup of one launch session, retried once. */
export function createSessionLookup({ base, headers, fetchImpl = fetch, timeoutMs = 5000 }) {
  return async hash => {
    const u = new URL('/rest/v1/chatgpt_proxy_sessions', base);
    u.searchParams.set('select', 'user_id,provider_account_key,status,expires_at');
    u.searchParams.set('token_hash', 'eq.' + hash);
    u.searchParams.set('limit', '1');
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetchImpl(u, { headers, signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(Error('Session routing unavailable'), { retry: transientStatuses.has(response.status) });
        }
        return (await response.json())[0];
      } catch (error) {
        if (attempt === 2 || error.retry === false) throw error;
        await new Promise(r => setTimeout(r, 150));
      }
    }
  };
}
