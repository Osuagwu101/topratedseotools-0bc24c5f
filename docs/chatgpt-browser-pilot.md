# Isolated ChatGPT browser pilot

Source base: 499c564dc7c272fd9a42e5f2801953343622fbfc.
The experimental branch has not been deployed. Production defaults remain off.

## Claude administrator login

The live Admin page exposes JSON replacement and Verify connection as separate actions.
The persistent Account 2 Chrome profile can already hold a direct official login.
In claude-proxy.server.ts, vaultSnapshot for Account 2 permits an empty encrypted vault.
In claude-accounts.functions.ts, storedCookieHeader returns undefined for a browser-backed account,
then verifyAccount calls /api/organizations through the persistent browser and records its status.
Account 1 still has a legacy stored-vault requirement. These paths are different.

The writer launch checks tool availability, entitlement, account status and a one-time ticket.
Subsequent requests check assignment, active access, and chat/file ownership.
The browser owns provider authentication. Claude's JSON replacement/restore path is an optional
mechanism for loading a previously saved login. It is separate from using an existing profile login.

A read-only service inventory confirmed both Claude browser/relay pairs and a private admin display
on production. The administrator's sign-in display is separate from the native interface delivered
to writers through the request relay.

## ChatGPT pilot controls

CHATGPT_BROWSER_PILOT=1 activates the experimental path in a dedicated process only.
Required settings are CHATGPT_PROXY_PUBLIC_ORIGIN=https://chatgpt-pilot.topratedseotools.com,
CHATGPT_STRICT_BROWSER_PRIVACY=1, CHATGPT_PILOT_USER_IDS listing test users,
CHATGPT_PILOT_RELAY_URL=http://127.0.0.1:6139/request, and a new CHATGPT_PILOT_RELAY_KEY
of at least 32 characters. The relay's browser CDP default is loopback port 9239.

Both app and relay restrict the experiment to Account 1. Account choice comes from server controls
and session records. The app additionally limits access to the test-user list.
Production hostname configuration is rejected. Account 2 requests cannot fall back into the pilot.
No provider cookie import endpoint is supplied by the pilot relay.

First-party requests, account verification, history fetches and attachment metadata use the browser.
The browser supplies its own cookies and gets its own bearer for backend requests.
Incoming writer cookies, bearer, user-agent, device and forwarded-IP headers are excluded from the
relay payload. Existing genuine provider verification token headers are passed through unchanged.

The normal OneClick ticket, device, entitlement, history and file ownership rules remain in use.
Strict browser connection controls and scoped file links use the existing ChatGPT implementation.
The server browser must sign in using the normal provider interface in its own profile.

## Isolated installation and rollback

Use a new browser service user and profile, CDP 9239, relay 6139, its own application port,
and the dedicated pilot hostname. Use a separate release directory and test database/ownership
records for fixture testing. Never copy Account 2's profile or modify its assignment records.

The current deploy-main script also updates the production ChatGPT vhost. It must not be used for
this experiment. The experimental branch must stay unmerged while isolation is being evaluated.
Stop only the new pilot services and remove only its pilot route to roll back.

## Verification and remaining acceptance

Local relay tests reject missing authentication, cookie imports, malformed targets and Account 2
before invoking the browser transport. The application test checks explicit user access, isolation
from the production hostname, and omission of writer authentication headers.
Existing two-account and file-isolation suites must pass with the pilot flag disabled.

Actual provider acceptance still requires administrator sign-in on the new profile, native page
hydration, visible replies, reload, history continuation, uploads/downloads and generated assets.
Compare launch and first-reply times with the existing native experience.
Realtime voice/WebRTC parity, service-worker migration, multipart privacy filtering and endpoint
query-schema parity with Claude remain open. The current strict policy blocks direct external
sockets. This branch is an experimental HTTP pilot, with these native features still pending.

## Native WebRTC voice changes

The pilot bootstrap now enforces the dedicated TURN relay for new peer connections and later
setConfiguration calls, with short-lived credentials issued to authenticated Account 1 pilot
users only. The voice README describes configuration, credential lifetime and acceptance.
The existing HTTP transport preserves native uploaded audio and returned speech bytes.
A real ChatGPT call and successful media-relay acceptance remain pending.
