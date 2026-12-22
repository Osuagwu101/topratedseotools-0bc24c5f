# ChatGPT pilot verification

Verified on 21 December 2026 against the experimental Account 1 branch.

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
| Real signed-in ChatGPT voice conversation | Blocked, no signed-in pilot profile |
| Public pilot deployment | Blocked, pilot hostnames do not resolve |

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
