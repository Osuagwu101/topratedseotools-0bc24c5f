import { issuePilotVoiceConfiguration, pilotVoiceBootstrap } from "./chatgpt-pilot-voice-policy";
export { issuePilotVoiceConfiguration, pilotVoiceBootstrap } from "./chatgpt-pilot-voice-policy";
import { chatgptProxyBootstrapResponse } from "./chatgpt-proxy-bootstrap.server";
import { chatGptPilotEnabled, assertChatGptPilotAccess } from "./chatgpt-pilot-transport.server";
import { requireProxySession } from "./chatgpt-proxy.server";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};

async function voiceSession(request: Request) {
  if (!chatGptPilotEnabled() ||
      new URL(request.url).origin !== process.env.CHATGPT_PROXY_PUBLIC_ORIGIN) return null;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return null;
  const session = await requireProxySession(request);
  if (!session || session.diagnostic_session_id) return null;
  try { assertChatGptPilotAccess(String(session.user_id), session.provider_account_key); }
  catch { return null; }
  return session;
}

export async function handlePilotVoiceConfiguration(request: Request) {
  if (request.method !== "GET" || !(await voiceSession(request))) {
    return new Response(null, { status: 403, headers: privateHeaders });
  }
  const configuration = issuePilotVoiceConfiguration();
  return configuration
    ? Response.json(configuration, { headers: privateHeaders })
    : new Response(null, { status: 503, headers: privateHeaders });
}

export async function pilotChatGptBootstrap(request: Request, base: string) {
  if (!(await voiceSession(request))) return new Response(null, { status: 403, headers: privateHeaders });
  const original = await chatgptProxyBootstrapResponse(base).text();
  return new Response(pilotVoiceBootstrap(issuePilotVoiceConfiguration(), base) + "\n" + original, {
    headers: { ...privateHeaders, "Content-Type": "application/javascript; charset=utf-8" },
  });
}
