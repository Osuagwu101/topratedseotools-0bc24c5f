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

The synthetic media fixture now passes on the isolated server test. Two headless Chromium peers
exchange generated audio through a temporary authenticated TURN server. Both peers report a
connected state, selected relay candidates, received audio packets and positive audio energy.
The fixture uses the actual pilot voice policy and bootstrap. No real OpenAI session is involved.

The initial restricted-executor failure was traced to blocked network-interface enumeration.
The server test uses a fresh disposable Chrome profile and loopback test services. It does not
reuse provider profiles. Test-only TURN dependencies are installed in a separate directory.
Set CHATGPT_MEDIA_TEST_RUNTIME to that directory and CHATGPT_MEDIA_TEST_BROWSER to Chrome,
then run the media-e2e.ts file with Bun. The fixture exits nonzero on media failure.

Authenticated ChatGPT acceptance remains blocked. No signed-in ChatGPT pilot profile exists on the
server, and the pilot and voice hostnames do not currently resolve. Native signaling, dictation,
Read Aloud, and a real provider voice conversation remain unverified.
