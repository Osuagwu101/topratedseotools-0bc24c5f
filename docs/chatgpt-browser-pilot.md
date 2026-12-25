# Isolated ChatGPT browser pilot

Source base: 499c564dc7c272fd9a42e5f2801953343622fbfc.
The experimental branch runs only in a separate private pilot process. Production defaults remain off.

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


## Edge and test access operations

The isolated installer is `scripts/chatgpt-browser-pilot/provision-edge.py`. Its default mode
stages only an ACME HTTP route for the two pilot hostnames, a root-managed TURN configuration
and a separate stopped TURN unit. It does not open voice ports or change either production
vhost. The official Ubuntu coturn package and required libraries are extracted privately under
`/opt/trst-chatgpt-pilot/turn`; the system-wide coturn service is not installed or started.

After both Hostinger A records point to 142.44.162.207, run the installer with `--activate`.
It checks DNS, obtains a separate certificate through the existing Certbot account, checks
both certificate hostnames, installs the TURN certificate renewal hook, starts only the pilot
TURN service, admits its bounded listener/allocation ports, and restarts only the pilot app.
The public voice service is not active until that command succeeds. Do not substitute the
production certificate, disable certificate verification or change domain nameservers.

`qa-access.ts` provisions only a disposable QA identity with an expiring one-hour grant and
an explicit Account 1 assignment. Its real database/session checks exercise ticket exchange,
replay rejection and authenticated bootstrap generation. `--keep` preserves that QA identity
for signed-in acceptance; `--cleanup` verifies its fixture metadata before revoking/removing
it. The private record and configuration never print user identifiers, tickets or credentials.
The initial retained fixture has a separate automatic cleanup timer, in addition to grant expiry.
Compile with esbuild using the repository tsconfig and external packages, and run with the
root-only pilot EnvironmentFile. Restart only the pilot app after changing its allowlist.

The coturn smoke fixture tests the actual coturn binary with temporary authentication and
loopback-only listeners. It does not test provider voice or public network reachability.


Public edge activation completed on 22 December 2026 after owner Hostinger sign-in. Both pilot
A records, the separate certificate, HTTPS route, TURN service and public TURN ports are active.
The `qa-access.ts --public-check` mode exercises actual public HTTPS launch/bootstrap/voice
configuration without printing session cookies or TURN credentials. It exits unsuccessfully
while the provider backend is unsigned; only real signed-in acceptance can establish readiness.


## Approved one-time owner sign-in

The owner explicitly approved a one-time private administrator sign-in window, as an exception
to the no-streaming rule. Writers still receive the native HTTP/DOM interface. The separate
`open-private-login.py` starts only pilot display-sharing and web units, each with a one-hour
maximum lifetime and loopback listeners (5907/6097). It never starts or alters the Claude or
production ChatGPT browsers. Use an SSH tunnel bound to Windows loopback only to open the
normal provider page. No cookie export, JSON import or credential handling by the app is used.
After owner sign-in, stop both temporary admin units and the local SSH tunnel; keep the provider
browser profile and relay running for native acceptance. Do not route this admin screen to writers.


## Pilot browser resource and profile isolation

The browser unit uses a soft 768 MiB threshold, a hard 1024 MiB ceiling and up to 128 MiB
swap. The previous 512 MiB hard limit caused repeated cgroup OOM kills during Google sign-in.
Normal website Google OAuth remains available, while Chrome profile sync and extensions are
disabled for this pilot browser using launch flags. Keep the browser sandbox enabled, retain
its dedicated profile and never apply these changes to production browser units. Recheck
restart counters and memory events during authenticated acceptance, rather than treating a
successful service start as proof that sign-in remains stable.


Normal Account 1 owner sign-in is verified. The native page produced an exact synthetic reply
and restored it after reload. Provider APIs now use the browser-owned login without parsing
an empty cookie export. The QA helper reuses one synthetic device identity across repeated
checks; it does not relax the normal device limit. Its private launch-file mode is intended only
for the authorised test controller, never for distribution to writers or public links.

Cold-start hashed public JS/CSS bundles are fetched separately with no cookies, bearer, writer
metadata, query parameters or referrer. The private authenticated browser remains mandatory
for provider APIs, HTML and non-versioned/state-changing paths. Test this from a fresh browser
profile to establish that initial API traffic no longer hits the relay's capacity limit.
