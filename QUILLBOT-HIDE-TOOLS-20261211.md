# QuillBot OneClick: Projects and Citation Generator hidden (2026-12-11)

Projects and Citation Generator are hidden from the writer sidebar until private per-writer storage is built.
The server still blocks both routes (relay `closed` list), so hiding is cosmetic plus a safety net.

Change: `browser-transport/writer-bootstrap.mjs` (full live file, sha256 da2a53e46febf737...)
- CSS also hides `a[href*="citation-generator"]` and `a[href$="/projects"]`
- a throttled MutationObserver hides any sidebar item whose text is exactly "Projects" or "Citation Generator"

Undo on server: `cp browser-transport/writer-bootstrap.mjs.before-hide-projects-20261211 browser-transport/writer-bootstrap.mjs`, then `pm2 restart trst-quillbot-oneclick`.

Note: this file is the deployed server version; the copy on main was older.
