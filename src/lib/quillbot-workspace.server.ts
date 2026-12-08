import { QUILLBOT_WORKSPACE_ORIGIN, quillBotWorkspaceAccess } from "@/lib/quillbot-app-launch.server";
import {
  QUILLBOT_WORKSPACE_COOKIE,
  QuillBotAccessError,
  quillBotSessionCookies,
} from "@/lib/quillbot-launch.server";

const dashboard = "https://topratedseotools.com/dashboard";
const enterPath = "/__trst/quillbot-workspace";

const categories = [
  { id: "writing", name: "Writing and editing", tools: [
    ["Writing Studio", "/docs/new"], ["Paraphraser", "/paraphrasing-tool"],
    ["Grammar Checker", "/grammar-check"], ["AI Humanizer", "/ai-humanizer"],
    ["Summarizer", "/summarize"], ["Translator", "/translate"],
    ["AI Proofreader", "/online-proofreader"], ["Sentence Rewriter", "/sentence-rewriter"],
    ["Paragraph Rewriter", "/paragraph-rewriter"], ["Rewording Tool", "/rewording-tool"],
    ["Spell Checker", "/spell-checker"], ["Punctuation Checker", "/punctuation-checker"],
    ["Essay Checker", "/essay-checker"], ["Word Counter", "/word-counter"],
  ] },
  { id: "originality", name: "Originality and citations", tools: [
    ["AI Detector", "/ai-content-detector"], ["Plagiarism Checker", "/plagiarism-checker"],
    ["Citation Generator", "/citation-generator"], ["AI Image Detector", "/ai-image-detector"],
  ] },
  { id: "creation", name: "AI and design tools", tools: [
    ["AI Chat", "/ai-chat"], ["AI Search", "/ai-search"], ["Ask AI", "/ask-ai"],
    ["Presentation Maker", "/ai-presentation-maker"], ["Resume Builder", "/ai-resume-builder"],
    ["Image Generator", "/ai-image-generator"], ["Background Remover", "/background-remover"],
  ] },
  { id: "pdf", name: "PDF and file tools", tools: [
    ["Chat PDF", "/chat-pdf"], ["PDF Editor", "/pdf-tools/pdf-editor"],
    ["PDF Converter", "/pdf-tools/pdf-converter"], ["Merge PDFs", "/merge-pdf"],
    ["Split PDF", "/split-pdf"], ["Reorder PDF Pages", "/rearrange-pdf-pages"],
    ["Rotate PDF", "/rotate-pdf"], ["Extract PDF Pages", "/extract-pdf-pages"],
    ["Remove PDF Pages", "/remove-pdf-pages"],
  ] },
];

function html(body: string, status = 200) {
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>QuillBot Workspace | TopRated SEO Tools</title>
<style>
  * { box-sizing:border-box }
  body { margin:0; color:#202a3a; background:#f6f7fb; font:16px/1.55 system-ui,sans-serif }
  a { color:#483597; text-underline-offset:.2em }
  a:focus-visible, button:focus-visible { outline:3px solid #6551cd; outline-offset:4px }
  header { background:#fff; border-bottom:1px solid #e2e4ed }
  .bar, main { max-width:72rem; margin:auto; padding-inline:clamp(1rem,4vw,3rem) }
  .bar { padding-block:1rem; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:1rem }
  main { padding-block:clamp(2rem,6vw,4rem) }
  h1 { margin:0; font-size:clamp(2rem,6vw,3.5rem); line-height:1.12; letter-spacing:-.04em }
  p { max-width:62ch }
  nav { display:flex; flex-wrap:wrap; gap:.75rem 1.25rem; margin:1.75rem 0 }
  section { margin:2rem 0; scroll-margin:1rem }
  h2 { margin-bottom:.75rem; font-size:1.15rem }
  ul { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:.65rem; padding:0; margin:0; list-style:none }
  li a, .button { display:block; background:white; padding:.75rem 1rem; border:1px solid #daddec; border-radius:.55rem; text-decoration:none; font-weight:600 }
  li a:hover, .button:hover { border-color:#6551cd; background:#f1eeff }
  .actions { display:flex; flex-wrap:wrap; align-items:center; gap:1rem }
</style></head><body>
<header><div class="bar"><strong>TopRated SEO Tools</strong><a href="${dashboard}">Writer dashboard</a></div></header>
<main>${body}</main></body></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}

function workspace() {
  const links = categories.map(({ id, name }) => `<a href="#${id}">${name}</a>`).join("");
  const sections = categories.map(({ id, name, tools }) => `<section id="${id}">
    <h2>${name}</h2><ul>${tools.map(([label, path]) =>
      `<li><a href="https://quillbot.com${path}" target="_blank" rel="noopener noreferrer">${label}</a></li>`).join("")}</ul>
  </section>`).join("");
  return html(`<h1>QuillBot Workspace</h1>
    <p>Tools open on QuillBot in a new tab. Sign in with the account that accepted your team invitation to use your licensed tools and access your documents and history.</p>
    <nav aria-label="QuillBot tool categories">${links}</nav>
    ${sections}
    <a href="https://quillbot.com/" target="_blank" rel="noopener noreferrer">Browse the full QuillBot catalog</a>`);
}

function problem(message: string, status: number, retry?: string) {
  return html(`<h1>QuillBot Workspace</h1><p role="alert">${message}</p>
    <div class="actions">${retry ? `<a class="button" href="${retry}">Retry</a>` : ""}
    <a href="${dashboard}">Open writer dashboard</a></div>`, status);
}

async function withinDeadline<T>(pending: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("QuillBot workspace access timed out.")), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export function isQuillBotWorkspaceRequest(request: Request) {
  return new URL(request.url).host === new URL(QUILLBOT_WORKSPACE_ORIGIN).host;
}

export async function handleQuillBotWorkspaceRequest(request: Request) {
  const url = new URL(request.url);
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  }
  if (url.pathname === "/paraphrasing-tool") {
    return new Response(null, { status: 303, headers: { Location: "/", "Cache-Control": "no-store" } });
  }
  if (url.pathname !== "/" && url.pathname !== enterPath) {
    return problem("This workspace page could not be found.", 404, "/");
  }

  const access = quillBotWorkspaceAccess();
  const ticket = url.searchParams.get("ticket") ?? "";
  try {
    if (url.pathname === enterPath) {
      const session = await withinDeadline(access.exchange(request, ticket));
      const headers = new Headers({ Location: "/", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      for (const cookie of quillBotSessionCookies(
        session.token, session.fingerprint, session.expiresAt, "/", QUILLBOT_WORKSPACE_COOKIE,
      )) headers.append("Set-Cookie", cookie);
      return new Response(null, { status: 303, headers });
    }
    if (!(await withinDeadline(access.require(request)))) {
      return problem("Launch QuillBot from your writer dashboard to open this workspace.", 401);
    }
    return workspace();
  } catch (error) {
    if (error instanceof QuillBotAccessError) {
      return problem(
        error.status === 401 ? "This launch link expired or was already used. Start a fresh launch from your dashboard." : error.message,
        error.status,
      );
    }
    const retry = url.pathname === "/" ? "/" : /^[A-Za-z0-9_-]{43}$/.test(ticket)
      ? `${enterPath}?ticket=${ticket}`
      : undefined;
    return problem("The workspace could not verify access in time. Please try again.", 503, retry);
  }
}
