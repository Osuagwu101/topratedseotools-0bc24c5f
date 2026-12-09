const dashboard = "https://topratedseotools.com/dashboard";
const tools = [
  ["Paraphraser", "/paraphrasing-tool", "Rewrite text in a different tone or style."],
  ["AI Detector", "/ai-content-detector", "Check text for patterns associated with AI generation."],
  ["Summarizer", "/summarize", "Condense text into its main points."],
];

function page(content, status = 200, editor = false) {
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QuillBot Workspace | TopRated SEO Tools</title>
<style>
  * { box-sizing:border-box }
  body { margin:0; background:#f4f7f4; color:#17251e; font:16px/1.5 system-ui,sans-serif }
  header { background:white; border-bottom:1px solid #d7e1d9 }
  .bar, main { width:min(100% - 2rem,68rem); margin:auto }
  .bar { display:flex; flex-wrap:wrap; justify-content:space-between; gap:1rem; padding:1rem 0 }
  main { padding:clamp(2rem,7vw,5rem) 0 }
  h1 { font-size:clamp(2rem,6vw,3.4rem); margin:0 0 1.25rem; line-height:1.15; letter-spacing:-.045em }
  a { color:#175536 }
  a:focus-visible { outline:3px solid #207451; outline-offset:4px }
  nav, .actions { display:flex; flex-wrap:wrap; gap:1rem }
  nav a { flex:1 1 15rem; display:block; background:white; border:1px solid #d7e1d9; border-radius:.75rem; padding:1.25rem; text-decoration:none }
  nav a:hover { border-color:#25805a; background:#edf6ee }
  nav strong { display:block; font-size:1.15rem; margin-bottom:.35rem }
  nav span { color:#364b3c }
  textarea, output, .result { display:block; width:100%; background:white; border:1px solid #d7e1d9; border-radius:.5rem; padding:1rem; font:inherit; white-space:pre-wrap }
  textarea { min-height:10rem }
  button { background:#175536; color:white; border:0; border-radius:.45rem; padding:.65rem 1rem; font:inherit; cursor:pointer }
  button:disabled { opacity:.55; cursor:wait }
  [hidden] { display:none }
  .editor-actions { display:flex; flex-wrap:wrap; align-items:center; gap:.75rem; margin:1rem 0 }
  .card { padding:1rem; background:#fff; border:1px solid #d7e1d9; border-radius:.5rem; margin:1rem 0 }
  .card p { white-space:pre-wrap; overflow-wrap:anywhere }
</style>
</head>
<body>
<header><div class="bar"><strong>TopRated SEO Tools</strong><a href="${dashboard}">Writer dashboard</a></div></header>
<main><h1>QuillBot Workspace</h1>${content}</main>${editor ? '<script src="/__trst/workspace-editor.js" defer></script>' : ""}
</body></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow, noarchive",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" + (editor ? "; script-src 'self'; connect-src 'self'; form-action 'none'" : ""),
    },
  });
}

export function workspacePage() {
  const links = tools.map(([name, path, description]) =>
    `<a href="${path}"><strong>${name}</strong><span>${description}</span></a>`).join("");
  return page(`<nav aria-label="QuillBot tools">${links}</nav>`);
}

export function toolPage(path) {
  const tool = tools.find(([, url]) => url === path);
  if (!tool) return null;
  const [name] = tool;
  const labels = { Paraphraser: "Paraphrase", "AI Detector": "Check text", Summarizer: "Summarize" };
  return page(`<p><a href="/">All tools</a></p>
    <h2>${name}</h2>
    <form data-tool="${name}">
      <label for="writing-input">Enter your text</label>
      <textarea id="writing-input" maxlength="5000" required></textarea>
      <div class="editor-actions"><button type="submit" disabled>${labels[name]}</button>
      <button type="button" id="retry" hidden>Retry</button></div>
      <p id="tool-status" role="status"></p>
    </form>
    <output id="writing-output" for="writing-input" hidden></output>
    <section aria-label="Writer history">
      <div class="editor-actions"><button id="history" type="button">My history</button></div>
      <div id="history-results" aria-live="polite"></div>
    </section>`, 200, true);
}

export function workspaceError(status, retry = false) {
  const message = status === 401
    ? "Open QuillBot from your writer dashboard to start a fresh session."
    : status === 403
      ? "QuillBot access is unavailable for this writer or device. Contact Admin if you need access restored."
      : "QuillBot could not open the workspace in time. Please try again.";
  return page(`<p role="alert">${message}</p>
<div class="actions">${retry ? '<a href="/">Retry</a>' : ""}<a href="${dashboard}">Open writer dashboard</a></div>`, status);
}

export async function withinWorkspaceDeadline(operation, milliseconds = 12000) {
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("QuillBot workspace timed out.")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
