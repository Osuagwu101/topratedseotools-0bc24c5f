import { createHmac, randomBytes } from "node:crypto";
import { chatgptProxyBootstrapResponse } from "./chatgpt-proxy-bootstrap.server";
import { chatGptPilotEnabled, assertChatGptPilotAccess } from "./chatgpt-pilot-transport.server";
import { requireProxySession } from "./chatgpt-proxy.server";

export type PilotVoiceConfiguration = {
  expiresAt: number;
  iceServers: RTCIceServer[];
};

/** Coturn REST credentials, independent of the writer's identity. */
export function issuePilotVoiceConfiguration(now = Date.now()): PilotVoiceConfiguration | null {
  const raw = process.env.CHATGPT_PILOT_TURN_URLS;
  const secret = process.env.CHATGPT_PILOT_TURN_SECRET;
  if (!raw && !secret) return null;
  if (!raw || !secret || secret.length < 32) throw Error("Pilot voice relay configuration is incomplete.");
  const urls = raw.split(",").map(value => value.trim());
  if (!urls.length || urls.length > 4 || urls.some(value =>
    !/^turns?:voice-pilot\.topratedseotools\.com:(?:3478|5349)(?:\?transport=(?:udp|tcp))?$/.test(value))) {
    throw Error("Pilot voice requires its dedicated TURN hostname.");
  }
  const expiresAt = Math.floor(now / 1000) + 900;
  const username = expiresAt + ":" + randomBytes(16).toString("hex");
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return { expiresAt, iceServers: [{ urls, username, credential }] };
}

export function pilotVoiceBootstrap(configuration: PilotVoiceConfiguration | null, base: string) {
  return `(() => {
    let relay = ${JSON.stringify(configuration)};
    const Native = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!Native) return;
    const forced = configuration => {
      if (!relay || Date.now() >= relay.expiresAt * 1000)
        throw new DOMException("The private voice relay is unavailable. Reload the pilot and try again.", "InvalidStateError");
      return { ...configuration, iceServers: relay.iceServers.map(server => ({ ...server })),
        iceTransportPolicy: "relay", iceCandidatePoolSize: 0 };
    };
    class PrivatePeerConnection extends Native {
      constructor(configuration, constraints) { super(forced(configuration), constraints); }
      setConfiguration(configuration) { return super.setConfiguration(forced(configuration)); }
    }
    window.RTCPeerConnection = PrivatePeerConnection;
    if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = PrivatePeerConnection;
    const refresh = async () => {
      try {
        const response = await fetch(${JSON.stringify(base + "/__trst/voice-config")}, {
          credentials: "same-origin", cache: "no-store", redirect: "error"
        });
        relay = response.ok ? await response.json() : null;
      } catch { relay = null; }
    };
    setInterval(refresh, 5 * 60 * 1000);
  })();`;
}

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
