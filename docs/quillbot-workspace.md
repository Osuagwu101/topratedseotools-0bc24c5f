# Shared QuillBot workspace rollout

The root workspace runs on the existing dedicated QuillBot runtime. Its catalog links to Paraphraser, AI Detector and Summarizer through the same writer session. The tools use a TopRated editor on the dedicated runtime. It calls the existing writer-authorized processing routes, with the same device, usage and history checks.

1. Deploy the updated `runtime/server-browser.mjs`, `runtime/workspace.mjs`, `runtime/workspace-editor.js` and `browser-transport/writer-bootstrap.mjs` to the dedicated runtime checkout. Keep its current environment, writer database and browser profile.
2. Restart the `trst-quillbot-oneclick` PM2 process. Verify the runtime health endpoint locally.
3. On the QuillBot virtual host, point the root request at the same dedicated runtime as the existing tool routes. Remove an unconditional root-to-start-page redirect if present. Preserve the existing launch and asset routes.
4. Deploy the updated versioned dashboard bridge through the existing asset and Nginx injection configuration. Validate Nginx configuration before reload.
5. Check that an unauthenticated root visit shows the dashboard recovery link, and that an authenticated dashboard launch settles at the root. Run the existing tool acceptance checks using two authorized test writers. Confirm history isolation and check the tool Retry action with a stalled editor.
