# ChatGPT OneClick privacy hardening — candidate

This keeps the existing saved-session launch, native upstream interface, per-writer access gates, saved history, and account assignments. It does not replace the product with another UI or device identity.

## Implemented request rules

- Explicit protocol header list replaces prefix forwarding. Writer UA/device hints remain excluded; unknown oai-* and x-openai-* fields are no longer automatically trusted.
- Writer locale/router state is not copied. The service supplies its default language. Upstream referrers contain only the upstream origin.
- Known device/fingerprint/contact metadata keys are removed from first-party query strings and ordinary JSON/form metadata. Local ticket/resume fields are removed as before.
- User content roots, attachment descriptors, document bytes and names are preserved. This is not document anonymization.
- Mandatory opaque verification payloads/tokens are preserved. No verification response or token is fabricated. Their internals have not been certified free of device data.
- Optional known telemetry intake routes return a local empty response after writer authentication. These rules do not intercept the provider's verification endpoints.
- Account-switch storage clearing uses a short-lived HttpOnly reset cookie instead of a stable writer-derived localStorage identifier.

## Staged browser containment

CHATGPT_STRICT_BROWSER_PRIVACY=1 adds restrictive response CSP (including worker-script responses), limits additional browser APIs to permitted same-origin routes, and rewrites issued file URLs to scoped content capabilities.

The content relay requires an active writer proxy session on every request and binds each capability to writer, proxy session, account and allowed read/write action. Its provider request carries no incoming writer cookies, bearer, UA, device ID, forwarded IP or referrer. Signed provider URL fields and submitted file bytes remain unchanged. Redirects are rejected, capabilities expire and diagnostic sessions cannot upload.

Strict mode is OFF unless explicitly configured. That is intentional: it is not yet certified to preserve all native functionality and must not be marketed or deployed as complete privacy.

## Release blockers

1. Native direct realtime/WebSocket and WebRTC features need private transport support. Strict mode currently refuses direct external WebSockets rather than silently connecting from the writer's device.
2. Signed-in browser regression captures must verify native launch, chat, uploads/downloads, images, idle activity and saved continuation. Unit/VM tests are not that certification.
3. Existing service-worker controllers have independent network contexts. Registration is blocked in strict mode, but existing controllers need an explicit migration/validation plan.
4. Review the legacy auxiliary same-origin /__qbtest/ nginx route before strict rollout. Its responses are outside this proxy's policy.
5. Stream-embedded URLs, external thumbnails/previews, Statsig initialization, frames and voice need compatibility testing/routing. JSON-issued file links alone do not cover every lazy-loaded native feature.
6. Metadata filtering is for known fields; arbitrary encodings/opaque verification data and intentional content are not a guarantee that nothing identifying can ever leave.

## Validation

The policy tests preserve submitted prompts and file references while removing known metadata; retain opaque provider verification payloads; reject malformed JSON; and check queries, telemetry paths and header rules.

Relay tests check wrong-writer/session/account denial before fetch, read-only diagnostics, expiry, signed URL integrity, exact file bytes, credential/header isolation, unsupported hosts, forbidden methods and redirect refusal.

The browser harness checks URL mapping and absence of native network calls for blocked fetch/XHR/beacon/worker/realtime operations. It is a controlled API harness, not a complete browser or live native workflow.

No complete-privacy claim is justified until the blockers above are resolved. These limitations also apply if the request-layer checks pass.
