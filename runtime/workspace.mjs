const dashboard = "https://topratedseotools.com/dashboard";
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
  .actions { display:flex; flex-wrap:wrap; gap:1rem }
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

export function retryAfterSeconds(value, now = Date.now()) {
  if (value && /^\d+$/.test(value)) {
    const seconds = Number(value);
    if (Number.isSafeInteger(seconds) && seconds > 0) return seconds;
  }
  if (value && /[A-Za-z]/.test(value)) {
    const seconds = Math.ceil((Date.parse(value) - now) / 1000);
    if (seconds > 0) return seconds;
  }
  return 60;
}

export function workspaceChallenge(seconds) {
  const response = page(`<p role="alert">QuillBot has temporarily paused this workspace. Try again in ${seconds} seconds.</p>
<div class="actions"><a href="/">Retry</a><a href="${dashboard}">Open writer dashboard</a></div>`, 429);
  response.headers.set("retry-after", String(seconds));
  return response;
}
