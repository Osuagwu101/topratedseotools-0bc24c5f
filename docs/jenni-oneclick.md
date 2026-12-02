# Jenni AI OneClick connection

This implementation reuses the TopRated server-controlled launch pattern while adapting authentication to Jenni's actual Firebase project (speare).

## Implemented
- A separate encrypted Jenni vault; a JSON paste is validated against Firebase account lookup and Jenni's first-party session endpoint before saving.
- Refresh-token renewal, project and user identity checks, email-verification checks and no credential values in errors or browser responses.
- Super Admin session save, recheck, removal and an Admin native-connection test.
- Single-use, short-lived launch tickets; live Admin authorization on every connection-test request.
- A fixed-host Jenni proxy with Firebase browser placeholders, server-side credential substitution, account/billing route restrictions, cross-origin rejection and a same-origin connection policy.
- A Jenni catalogue entry, launch routing and deployment health checks for jenni.topratedseotools.com.
- New tables are inaccessible to anon/authenticated clients. Secrets are only read by server-side Admin-authorized functions.

## Current rollout
Writer launch is deliberately disabled. createJenniProxyLaunch fails closed and cannot be enabled merely by changing a catalogue setting. Jenni's Firestore documents and collaboration traffic require a real-session document-isolation test and provider-specific ownership enforcement before writers can use a shared account. The Admin connection test is a setup step, not the completed writer rollout.

## Connect the real account
Open Admin > Tools > Jenni AI > Workspace setup. Sign in to the paid account on the official Jenni application, then paste its browser session into the Admin field, not into chat. Supported exports contain Jenni auth-token / refresh-token cookies, or a Firebase currentUser with stsTokenManager.accessToken and refreshToken. Empty objects, unrelated cookies, and another Firebase project's tokens are rejected. A lone __session cookie is insufficient for safe renewal.

A successful save verifies both Firebase identity and Jenni's workspace cookie. It does not prove the paid plan or document isolation. Use **Open Admin connection test** to inspect the native workspace and finish testing before implementing/activating writer document access.

## Validation
The Jenni tests cover accepted exports, fixed-provider verification, rejected identities, renewal, encrypted storage, route allowlisting, credential redaction, placeholder bootstrap, single-use tickets, cross-origin denial, current Admin checks and the writer-activation deny gate. No real paid Jenni session was available during these automated tests.
