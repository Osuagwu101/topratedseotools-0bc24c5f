# Pilot native voice

The native page creates its ordinary WebRTC voice connection. The pilot bootstrap restricts every
RTCPeerConnection constructor and setConfiguration call to the dedicated TURN server and relay-only
ICE candidates. The usual signaling stays on the authenticated browser request relay.
This does not use an OpenAI API key.

Set CHATGPT_PILOT_TURN_URLS to the pilot's turn/turns URLs and CHATGPT_PILOT_TURN_SECRET to the
same secret used by the separate coturn instance. The application issues 15-minute credentials
with a random opaque username, without TopRated user IDs, emails or device identifiers.
Credentials refresh every five minutes through an authenticated pilot endpoint with no-store.
Read-only diagnostic sessions, other users and Account 2 cannot obtain them.
Expired or unavailable configuration refuses new peer connections instead of using direct ICE.

The TURN config example requires dedicated host addresses, certificate files and a new secret
before it can run. Keep the server private configuration outside Git. Permit only the documented
listener ports and its small UDP allocation range. This example is not installed by deployment.
Coturn allocation lifetimes and credential expiration govern existing call lifetime. Rejecting
new credentials does not immediately terminate a TURN allocation already in progress.

The bootstrap remains unchanged when CHATGPT_BROWSER_PILOT is off. Pilot microphone access uses
the browser's normal consent prompt. Native dictation and Read Aloud HTTP bodies remain in the
browser HTTP relay, with the existing authenticated route and file ownership checks.

Local tests cover credential generation, expiry, constructor/reconfiguration enforcement,
bootstrap/refresh authorization and rejection of direct ICE configurations.
A real authenticated ChatGPT call is still required to verify its current signaling and
audio protocol. If its native client uses an additional WebSocket transport, that route must
be observed and reviewed before it is admitted by the pilot. No socket path is guessed.

Deployment requires a separate TURN host/service and the normal provider login on the pilot
Chrome profile. Native chat, dictation, Read Aloud and full-duplex voice each need acceptance.

A separate local Chromium media fixture attempted audio in both directions through a local TURN
server. Neither peer formed an ICE connection and no audio packets were received. This is an
unresolved media acceptance result. Passing configuration tests must not be presented as passing
voice playback. No real OpenAI voice session was opened in this test.
