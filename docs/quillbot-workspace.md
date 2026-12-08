# QuillBot OneClick rollout

The TopRated workspace runs on the main app. QuillBot hosts tool execution, sign-in, documents and history. The writer's own QuillBot account determines which tools and quotas are available.

## Activate writer access

1. Invite the writer to a seat from the QuillBot Team Dashboard. Have the writer accept the invitation using their own QuillBot account.
2. Confirm active TopRated QuillBot access for that writer and turn on QuillBot OneClick in Admin. The customer record controls the workspace device limit.
3. For offboarding, remove the TopRated entitlement and remove the writer's QuillBot team seat. This revokes access at both services.

## Cut over OVH

Deploy the app and route the entire `quillbot.topratedseotools.com` HTTPS virtual host to the current main app port. Preserve the original Host and HTTPS scheme in the reverse proxy. Remove legacy path overrides and the versioned `quillbot-oneclick-*.js` dashboard injection. Make sure the virtual host follows the live app port in the blue/green deployment configuration. Suppress access logging for the one-use ticket handoff, or configure it to omit the query string.

Before opening writer access, confirm that an unauthenticated request to the root returns the workspace's 401 page, the former paraphraser URL redirects to the root, and the old handoff routes are unreachable. Launch from the writer dashboard with a test writer and confirm that the address settles at the root, a second writer can sign in to their own QuillBot account, and Admin revocation blocks the workspace. A 401 at the root without a workspace cookie is expected. The dashboard link on that page starts recovery.

Retire the legacy relay and review the centrally stored session with the account owner after verifying the cutover.
