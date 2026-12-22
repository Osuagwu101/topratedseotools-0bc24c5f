# ChatGPT pilot verification

Latest status: 22 December 2026, isolated Account 1 branch. Synthetic media results below were obtained on 21 December; subsequent native checks are dated in their sections.

| Check | Result |
| --- | --- |
| Production build | Passed |
| TypeScript | Passed |
| OneClick regression suite | Passed |
| Account 1 owner and voice credential access controls | Passed |
| Account 2, foreign-user and diagnostic-session rejection | Passed |
| Short-lived credentials and relay-only constructor/reconfiguration | Passed |
| Binary audio request and response transport | Passed |
| Synthetic two-way audio through TURN | Passed, process exit 0 |
| Real signed-in ChatGPT voice conversation | Pending real provider media test |
| Public pilot deployment | Active, HTTPS and TURN reachability verified |

The reproducible media fixture imports the actual pilot voice policy. It starts a temporary TURN
server on loopback, creates two peers in a fresh headless Chrome profile, generates audio in both
directions, then checks selected candidate type and received audio statistics. The successful
source-level run returned the following values.

| Peer | Connection | Selected candidate | Audio packets received | Audio energy |
| --- | --- | --- | --- | --- |
| First | connected | relay | 13 | 0.19 |
| Second | connected | relay | 12 | 0.20 |

Both ICE gathering states were complete and no ICE errors were recorded. The synthetic account
and credentials belong only to the fixture. No provider account, real user audio or session cookie
was used. Temporary server test files were removed after verification.

The earlier executor-based media attempt failed because network-interface discovery was blocked.
The successful server run resolved that test limitation. A separate shell-wrapper carriage-return
error was corrected, and the final source-level run exited successfully.

The public ChatGPT endpoint still returned its expected unsigned 401 and the existing bootstrap
still reported strict mode false. No production service, routing, account assignment or provider
login was changed. The code remains on an unmerged experimental branch.

These results establish the synthetic media path. Native ChatGPT login, signaling, dictation,
Read Aloud, Work Mode and a real voice conversation remain to be accepted on the pilot account.


## Private deployment check — 22 December 2026

The original block was not a completed pilot failing acceptance: no isolated application,
relay or persistent provider profile had been provisioned. The installer initially selected
an auxiliary Nginx route instead of the active ChatGPT root runtime. Root-route discovery
and PM2 port matching are corrected and covered by two passing regression cases.

The constrained on-server build was terminated before completion. A successful local build
was transferred separately, verified with SHA-256, extracted to a staging directory, then
moved into the isolated checkout. Its archive SHA-256 was
`b7117a01ebc69b07956eac361739f885d66f33192e88746959f33e9c36758992`.
No production build or route was replaced.

Private display, persistent browser, relay and app services are now active, each with zero
restarts at verification. They bind only the dedicated loopback ports. Both protected Nginx
configuration hashes stayed unchanged. The public live ChatGPT endpoint retained its
expected unsigned HTTP 401 response.

| Actual private check | Result |
| --- | --- |
| Unsigned application request | 401 |
| Relay request without its private key | 401 |
| Account 2 request to the pilot | 400 |
| Cookie-import endpoint | 404 |
| Native ChatGPT page in the dedicated browser | Present |
| Provider session request through the real browser relay | 200 JSON |
| Provider verification challenge on that response | Absent |
| Authenticated provider session | Absent: normal owner sign-in required |

The verifier now exits 2 for unsigned provider state, and only exits 0 when the provider
session is authenticated. Neither a working relay nor a 200 empty session is full native
acceptance. The dedicated pilot profile is intentionally fresh; production Account 2 sessions
were not copied. An authorised owner must complete normal Account 1 sign-in in that profile
before chat, attachments and native voice acceptance can run. Public pilot DNS/TLS, dedicated
QA identity admission and production TURN deployment also remain unfinished. The temporary
TURN fixture result above does not establish real provider voice acceptance.


## Additional staging and acceptance — 22 December 2026

The authoritative nameservers are lunar.dns-parking.com and solar.dns-parking.com. The connected
Cloudflare account has no domain zone. Hostinger hPanel was checked in the connected browser
and requires owner sign-in. No existing DNS records or nameservers were changed.

The dedicated pilot HTTP/ACME vhost passed the real Nginx configuration test. The stage installer
verified unchanged hashes of both protected production vhosts. Its TURN unit/configuration and
private Ubuntu package are installed, but no public TURN listener or firewall rule is activated.
A separate certificate, HTTPS route and renewal hook are implemented for DNS-gated activation;
certificate issuance and public HTTPS acceptance have not happened.

The real coturn binary passed an authenticated two-way loopback packet test with 16 messages
received and zero lost packets. The first test assertion incorrectly expected eight messages;
the tool defaults to four client sessions, so four packets per session produce sixteen. The
assertion was corrected to require sixteen sent and sixteen received, then the fixture passed
with exit 0. All temporary listeners were stopped and test files were removed automatically.

A synthetic QA identity, explicitly assigned only to Account 1, passed the following checks
against the actual backend and source handlers: successful one-use launch exchange (302),
replay rejected (403), authenticated native bootstrap (200), anonymous voice configuration
rejected (403), cross-site voice rejected (403), and Account 2/unlisted-writer access rejected.
The authenticated voice endpoint currently returns 503 and fails closed because public TURN
has not been activated. No provider request was needed for this authorization test. The QA
grant expires in one hour and the retained fixture has automatic cleanup after seventy minutes.
No existing writer assignment or production provider login was changed.

Full native provider acceptance is still pending normal Account 1 owner sign-in. Hostinger
owner sign-in is independently required for the two DNS records and subsequent HTTPS/TURN
activation. The repository contains a staged operational path, not evidence that these owner
steps or a real ChatGPT voice call succeeded.


## Public edge activation — 22 December 2026

After the owner signed in to Hostinger, two A records were added, each with TTL 300:
chatgpt-pilot.topratedseotools.com and voice-pilot.topratedseotools.com point to 142.44.162.207.
Existing records, including live chatgpt, and nameservers were unchanged. The authoritative
nameserver and server resolver both returned the new addresses before activation.

The edge installer successfully issued the separate Let's Encrypt certificate, checked both
hostnames, activated the pilot HTTPS vhost and TURN unit, installed the renewal hook, configured
app TURN credentials privately, and opened only the intended TURN listener/allocation rules.
Protected production Nginx hashes remained unchanged. Public unsigned pilot access returned
401 and anonymous voice configuration returned 403; live ChatGPT retained its expected 401.

Independent checks from the connected Windows computer passed certificate validation for
HTTPS and TURN TLS port 5349, and a STUN binding exchange over UDP 3478 validated its transaction
ID and success type. This verifies public reachability; it is not a real provider voice call.
A startup SQLite warning was resolved with a dedicated systemd StateDirectory and coturn
userdb path. Only the pilot TURN unit was restarted.

Public HTTPS acceptance with the retained synthetic writer passed real one-time launch exchange,
bootstrap loading, authenticated voice configuration (200, no-store), cross-site voice rejection
(403), and ticket replay rejection (403). Backend /me returned 503 while the provider was signed
out. The private browser verifier independently returned provider session HTTP 200 JSON, no
provider challenge, and no authenticated session. Full native acceptance still correctly fails.

The sole remaining owner dependency is normal Account 1 sign-in in its dedicated server browser.
Signed-in replies, history, attachments, dictation, Read Aloud, Work Mode and actual native voice
still require acceptance. No production account assignment or provider session was changed.


## Sign-in refresh-loop root cause — 22 December 2026

The owner's report of repeated refreshes was traced to the pilot service resource limit.
Systemd recorded repeated `oom-kill` failures and automatic restarts approximately every
20–30 seconds. The browser restart counter reached 18. Kernel entries explicitly identify CONSTRAINT_MEMCG
and the pilot browser cgroup. The installed MemoryMax was 512 MiB,
which was insufficient during the normal Google sign-in flow. The relay contains no page
reload/navigation loop; this failure was the provider browser process being killed locally.

The pilot browser now has MemoryHigh 768 MiB, MemoryMax 1024 MiB and MemorySwapMax 128 MiB.
The limits were first applied live to stop the crash loop, then persisted in the pilot unit
and source installer. Extensions appeared in the pilot profile during Google sign-in; the
pilot launch now disables Chrome sync and extensions, preserving the browser sandbox and
normal Google website OAuth. Existing provider profile data was retained. No cookie export,
JSON import or production account changes were made. One controlled pilot browser restart
applied the launch flags, followed by starting its private relay.

The installer regression and relay authorization/binary-audio tests passed. Runtime monitoring
must distinguish this local process stability check from signed-in provider acceptance.


After the controlled restart, a seven-sample, 90-second runtime observation passed: the same
browser process remained active, automatic restart count stayed zero, and no new OOM kills
were recorded. Memory declined from 414.6 MiB to 409.2 MiB. The monitor verified both isolation
launch flags on the actual browser command line. Both temporary owner sign-in services were
still active. Public live ChatGPT retained its expected unsigned 401 response.

The independent provider verifier still reported normal owner sign-in required (session
endpoint 200 JSON, no provider challenge, no authenticated token; verifier exit 2). The refresh
process failure is fixed, but successful owner reauthentication and authenticated native/voice
acceptance remain outstanding.


## Authenticated native acceptance and transport fixes — 22 December 2026

Normal owner sign-in succeeded in the dedicated Account 1 browser. The private verifier returned
an authenticated provider session and exit 0. The temporary admin screen services and SSH tunnel
were closed without stopping the provider browser. The session was still authenticated on a
later check at 12:17 UTC. The test access had expired and was cleaned up as designed.

Authenticated backend acceptance exposed a remaining pilot-only legacy cookie check: the handler
tried to normalize an empty exported-cookie bundle. That path now skips vault/cookie parsing only
when the isolated browser pilot is enabled. Production continues its existing vault validation.
A TypeScript check and production build passed. The verified build archive SHA-256 was
1a4b6363934edbe43c03caef0db94be50d598a31a9ef3cd93a2217f7bb75e52f.
It was installed only in the pilot checkout, retaining its previous output for rollback and
verifying unchanged hashes of both protected production vhosts.

The QA helper now persists and reuses a single synthetic device fingerprint. Previously repeated
helper runs correctly triggered the normal two-device suspension rule because each run generated
a new device. Only that disposable fixture was removed/recreated; no production limit was raised.
Two consecutive public checks then passed with one registered device and authenticated backend
HTTP 200, plus ticket exchange, bootstrap, voice configuration, cross-site and replay checks.

In the connected native writer browser, a synthetic message requested exactly PILOT_OK_20261222.
The native client showed the actual exact assistant answer. The answer survived a full reload.
The new writer's sidebar contained only its test conversation. Read Aloud was invoked, but no
media evidence has yet established playback; upload, dictation and real voice acceptance remain
outstanding. No real writer content or microphone input was used.

Cold-start diagnostics identified local relay-capacity 429 responses for concurrent public
versioned JS/CSS downloads and API traffic. Temporary route/status logging captured no query,
headers, cookies or request bodies, and was removed after diagnosis. A new pilot transport branch
fetches only hashed public JS/CSS server-side with cookies/credentials omitted, query removed and
only basic asset headers retained. Provider APIs and non-versioned/mutating asset paths still use
the private browser. Regression tests cover those boundaries; TypeScript and a full build passed.
The verified asset build (SHA-256 b1d64f94b3c86871b61afae0c9cce0d1d68e8254399d2fc90f0608fbbf2a90c5) was installed only in the pilot. Public authenticated checks passed after installation. The subsequent real native voice run loaded without local relay-capacity 429 responses; complete cold-start performance acceptance remains open.

A real-native-voice fixture is prepared to use a disposable browser, a synthetic WAV microphone,
relay-only ICE statistics and actual provider media. It never reuses the provider profile and
must not be described as passed before its actual run succeeds.


## Native voice execution and corrective deployment — 22 December 2026

The disposable native browser used only a generated WAV microphone and synthetic test access.
The first real provider run exposed an authenticated pilot asset request returning 401 and
`/realtime/wm` returning 503. The asset fetch retained the native client's credentials:omit
setting after being mapped to the private app endpoint. The relay also only added the
browser-owned provider bearer to backend-api requests, omitting the native realtime route.

The pilot bootstrap now sets same-origin credentials for mapped same-origin fetches. The
production flag-off path retains its existing fetch credential semantics. The relay now
obtains its own official browser session token for exactly `/realtime/wm` as well as
backend-api routes; it still discards writer cookies/bearers and never accepts imported
provider credentials. No verification tokens or protections were altered.

TypeScript, production build, strict browser containment/credential checks, relay tests,
pilot transport tests, installer tests, privacy policy checks and 46 history isolation
checks passed. The changed server bundle and relay were transferred with verified archive
SHA-256 3b82366d839c182ece1e626546e4a4162ca35a5f34fc7cdf2c75cc3c08a74636.
Only the pilot app and relay restarted. Both protected production vhost hashes remained
unchanged. Public acceptance again returned authenticated backend HTTP 200, one registered
synthetic device, rejected replay/cross-site requests and valid voice configuration.

A subsequent actual native voice run loaded the VAD model (200), JavaScript runtime (200)
and 12 MB WASM runtime (200), and the provider accepted realtime negotiation with 201 SDP.
No required voice HTTP route failed in this run. However, it did not meet the assertion
requiring connected relay ICE plus packets in both directions and positive inbound audio
energy within the test window. **Real two-way voice is not verified.** The fixture now
collects connection states and bounded error descriptions to diagnose that remaining
media-stage failure without recording audio, headers, query strings or request bodies.

A separate disposable native upload/read-aloud fixture was prepared and started, using
only a synthetic text file containing UPLOAD_OK_20261222. Its result must be obtained and
verified before claiming upload, attachment reading or Read Aloud completion. Dictation,
downloads and full native acceptance also remain open. The branch remains draft/unmerged;
Account 2 and live routing remain unchanged.


The next durable voice trace confirmed peers remained `new`/`have-local-offer`, with
relay-only configuration and no sent/received packets. ICE gathering did complete, but
the native client did not apply a remote description. No unhandled page error was recorded.
The fixture's temporary-profile cleanup encountered an ENOTEMPTY race; cleanup now retries
boundedly. Additional test-only diagnostics capture requested response-header names/presence
and bounded public JavaScript snippets for the realtime call, without printing header values.
These diagnostics have not established a new application fix yet.

The remote execution transport then intermittently failed with connection resets,
`Timeout - no response from device` and `Result could not be stored (TypeError: fetch failed)`.
The second upload run writes results to `/var/log/trst-chatgpt-native-upload-qa.log` on the
server, but its final result was not recovered. No further rollout is justified by this
unknown result. Tests use expiring synthetic access with the existing scheduled QA cleanup.


## Resumed acceptance investigation — 22 December 2026

Recovered the durable upload run: its readiness check timed out looking for a particular
editable element ID, while the native interface and upload controls were visible. The
fixture now finds a visible semantic textbox, textarea or editable composer instead of
requiring that old ID. Dictation uses the same selection. Syntax checks pass; these
fixture changes are not a claim that attachment or dictation acceptance passed.

The run also reported local 429 responses for several background API requests. Owner-specific
suggestions appeared in the synthetic writer page. Their response source and privacy
filtering require investigation before admitting any real pilot writers. Do not publish
the private suggestion text. The existing allowlist continues to restrict the test.

A further voice diagnostics run was started with output saved on the server. Retrieval
failed repeatedly, including an SCP port 22 timeout and an SSH server-not-responding
timeout. A separate executor has no SSH credential and cannot reach the server; the
connected browser also timed out. No new application deployment or broader rollout was
performed during this resumed investigation. Server access must be restored to recover
the latest result, fix the remaining defects and complete actual native acceptance.
