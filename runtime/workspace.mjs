const dashboard = "https://topratedseotools.com/dashboard";
const tools = [
  ["Paraphraser", "/paraphrasing-tool", "Rewrite text in a different tone or style."],
  ["AI Detector", "/ai-content-detector", "Check text for patterns associated with AI generation."],
  ["Summarizer", "/summarize", "Condense text into its main points."],
];

function page(content, status = 200) {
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
</style>
</head>
<body>
<header><div class="bar"><strong>TopRated SEO Tools</strong><a href="${dashboard}">Writer dashboard</a></div></header>
<main><h1>QuillBot Workspace</h1>${content}</main>
</body></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow, noarchive",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

export function workspacePage() {
  const links = tools.map(([name, path, description]) =>
    `<a href="${path}"><strong>${name}</strong><span>${description}</span></a>`).join("");
  return page(`<nav aria-label="QuillBot tools">${links}</nav>`);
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
