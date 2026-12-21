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
