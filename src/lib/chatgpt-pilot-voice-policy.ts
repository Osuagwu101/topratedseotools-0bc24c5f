import { createHmac, randomBytes } from "node:crypto";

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

