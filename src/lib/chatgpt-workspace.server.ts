import {
  CHATGPT_PROXY_BASE,
  exchangeLaunchTicket,
  isDedicatedChatGPTProxyRequest,
  requireProxySession,
} from "./chatgpt-proxy.server";
import { attachmentRows, attachmentStorageEnabled } from "./chatgpt-attachments.server";
import { historyMessages, isHistoryId } from "./chatgpt-history-model";
import { savedHistoryItems, savedThread, savePrivateChatTurn } from "./chatgpt-history.server";
import { historyRoute } from "./chatgpt-history-ui.server";
import {
  ChatGptInputError,
  chatGptApiCredential,
  MAX_CHATGPT_TEXT,
  MAX_CHATGPT_UPLOAD,
  requestChatGptReply,
  type ChatText,
} from "./chatgpt-responses.server";

const policy = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

function workspaceResponse(body: string | null, status = 200, headers?: HeadersInit) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": policy,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      ...headers,
    },
  });
}

export function retiredChatGptBootstrap() {
  return workspaceResponse(null, 410, { "Content-Type": "text/plain" });
}

function transcript(thread: Awaited<ReturnType<typeof savedThread>>): ChatText[] {
  if (!thread) return [];
  return historyMessages(thread.snapshot).map(message => ({
    role: message.author.role,
    text: (message.content?.parts ?? [])
      .filter((part: unknown) => typeof part === "string").join("\n"),
  }));
}

function workspacePage(base: string, options: {
  id?: string;
  title?: string;
  threads?: { id: string; title: string }[];
  attachments?: { id: string; name: string }[];
  messages?: ChatText[];
  readOnly?: boolean;
  notice?: string;
  prompt?: string;
  response?: string;
} = {}) {
  const landing = `${base}/`;
  const list = options.threads?.map(thread =>
    `<li><a href="${base}/__trst/history/${escape(thread.id)}">${escape(thread.title)}</a></li>`).join("");
  const files = options.attachments?.map(file =>
    `<li><a href="${base}/__trst/history/${escape(options.id)}/attachments/${escape(file.id)}">${escape(file.name)}</a></li>`).join("");
  const messages = options.messages?.map(message =>
    `<article><strong>${message.role === "user" ? "You" : "ChatGPT"}</strong><p>${escape(message.text)}</p></article>`).join("");
  const title = escape(options.title || "ChatGPT");
  const composer = options.threads || options.readOnly ? "" : `
<form method="post" enctype="multipart/form-data" action="${base}/__trst/message">
  ${options.id ? `<input type="hidden" name="thread" value="${escape(options.id)}">` : ""}
  <label for="prompt">Message</label>
  <textarea id="prompt" name="prompt" rows="5" maxlength="${MAX_CHATGPT_TEXT}" required>${escape(options.prompt)}</textarea>
  <label for="attachment">Attach a file (optional, up to 20 MB)</label>
  <input id="attachment" type="file" name="attachment" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp">
  <p class="help">Your message, chat text and any file you attach are sent to OpenAI for processing. Attach the file again if a later message needs it.</p>
  <button type="submit">Send message</button>
</form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | TopRatedSEOTools</title><style>
:root{color-scheme:light dark;font:16px/1.55 system-ui}body{margin:0}main{max-width:52rem;margin:auto;padding:clamp(1rem,4vw,3rem)}
nav{display:flex;gap:1.25rem}h1{overflow-wrap:anywhere}article{border-block-end:1px solid GrayText;padding:1rem 0}
article p{white-space:pre-wrap;overflow-wrap:anywhere;margin:.4rem 0}form{display:grid;gap:.65rem;margin-block:2rem}
textarea{font:inherit;min-height:6rem;padding:.65rem;box-sizing:border-box;width:100%;border-radius:.4rem}
button{font:inherit;justify-self:start;border:0;border-radius:.4rem;padding:.6rem 1rem;background:#463dad;color:white}
.help{font-size:.9rem;margin:0}.notice{border-inline-start:.25rem solid #9075db;padding-inline-start:.75rem}li{margin-block:.5rem}
</style></head><body><main>
<nav aria-label="ChatGPT"><a href="${landing}">New chat</a><a href="${base}/__trst/history">Saved chats</a></nav>
<h1>${title}</h1>
${options.readOnly ? '<p class="notice">Admin diagnostic · View only</p>' : ""}
${options.notice ? `<p class="notice" role="status">${escape(options.notice)}</p>` : ""}
${options.threads ? list ? `<ul>${list}</ul>` : "<p>You have no saved chats.</p>" : ""}
${messages ?? ""}
${files ? `<h2>Saved attachments</h2><ul>${files}</ul>` : ""}
${options.response ? `<article><strong>ChatGPT</strong><p>${escape(options.response)}</p></article>` : ""}
${composer}</main></body></html>`;
}

// The ingress cap also applies when a browser omits Content-Length.
async function readMessage(request: Request) {
  const limit = MAX_CHATGPT_UPLOAD + 512 * 1024;
  if (Number(request.headers.get("content-length")) > limit) {
    throw new ChatGptInputError("Attach one file up to 20 MB.");
  }
  const reader = request.body?.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new ChatGptInputError("Attach one file up to 20 MB.");
    }
    chunks.push(new Uint8Array(value));
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    throw new ChatGptInputError("Use the ChatGPT message form.");
  }
  const form = await new Response(new Blob(chunks), { headers: { "Content-Type": contentType } }).formData();
  const prompt = form.get("prompt");
  const threadId = form.get("thread");
  const attachment = form.get("attachment");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_CHATGPT_TEXT ||
      (threadId !== null && !isHistoryId(threadId)) || typeof attachment === "string") {
    throw new ChatGptInputError("Enter a message and choose a valid chat.");
  }
  return { prompt: prompt.trim(), threadId, attachment: attachment?.size ? attachment : null };
}

export async function handleChatGptWorkspace(request: Request) {
  const url = new URL(request.url);
  const dedicated = isDedicatedChatGPTProxyRequest(request);
  const base = dedicated ? "" : CHATGPT_PROXY_BASE;
  const path = url.pathname.slice(base.length) || "/";
  const ticket = url.searchParams.get("ticket");
  if (request.method === "GET" && ticket &&
      (dedicated ? path === "/__trst/enter" : url.pathname === CHATGPT_PROXY_BASE)) {
    return exchangeLaunchTicket(request, ticket, true);
  }

  const sending = path === "/__trst/message" && request.method === "POST";
  if (sending && request.headers.get("origin") !== url.origin) {
    return workspaceResponse("Open ChatGPT from your TopRated dashboard.", 403);
  }

  // Buffer the bounded form before authentication awaits. No provider call is possible until
  // the writer session, entitlement, and any requested thread ownership have been checked.
  let input: Awaited<ReturnType<typeof readMessage>> | undefined;
  if (sending) {
    try {
      input = await readMessage(request);
    } catch (error) {
      const notice = error instanceof ChatGptInputError ? error.message : "This message could not be read.";
      return workspaceResponse(workspacePage(base, { notice }), 400);
    }
  }

  const session = await requireProxySession(request);
  if (!session) return workspaceResponse("Open ChatGPT from your TopRated dashboard.", 401);
  const userId = String(session.user_id);
  const readOnly = Boolean(session.diagnostic_session_id);

  if (request.method === "GET") {
    if (path === "/") return workspaceResponse(workspacePage(base, { readOnly }), 200,
      dedicated ? { "Clear-Site-Data": '"storage"' } : undefined);
    if (path === "/__trst/history") {
      const threads = await savedHistoryItems(userId);
      return workspaceResponse(workspacePage(base, { readOnly, title: "Saved chats", threads }));
    }
    if (/^\/__trst\/history\/[0-9a-f-]{36}\/attachments\/[0-9a-f]{64}$/i.test(path)) {
      const response = await historyRoute(request, path, base, userId, String(session.id),
        (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } }));
      if (response) return response;
    }
    const id = path.match(/^\/__trst\/history\/([^/]+)$/)?.[1];
    if (isHistoryId(id)) {
      const thread = await savedThread(userId, id);
      if (!thread) return workspaceResponse("Chat not found.", 404);
      const rows = attachmentStorageEnabled() ? await attachmentRows(userId, id) : [];
      const attachments = rows.filter(file => file.status === "ready")
        .map(file => ({ id: file.id, name: file.ref.name }));
      return workspaceResponse(workspacePage(base, {
        id, title: thread.title, readOnly, messages: transcript(thread), attachments,
      }));
    }
  }

  if (!input) return workspaceResponse("Page not found.", 404);
  if (readOnly) return workspaceResponse("Diagnostic sessions are view only.", 403);

  const thread = input.threadId ? await savedThread(userId, input.threadId) : null;
  if (input.threadId && !thread) return workspaceResponse("Chat not found.", 404);
  const messages = transcript(thread);
  const page = { id: input.threadId ?? undefined, title: thread?.title, messages, prompt: input.prompt };
  const key = chatGptApiCredential();
  if (!key) {
    return workspaceResponse(workspacePage(base, { ...page, notice: "ChatGPT is temporarily unavailable. Contact Admin." }), 503);
  }

  let answer: string;
  try {
    answer = await requestChatGptReply(messages, input.prompt, input.attachment, key);
  } catch (error) {
    const invalid = error instanceof ChatGptInputError;
    return workspaceResponse(workspacePage(base, {
      ...page, notice: invalid ? error.message : "ChatGPT could not answer. Please try again.",
    }), invalid ? 400 : 502);
  }

  const saved = await savePrivateChatTurn(userId, thread, input.prompt, answer).catch(() => null);
  if (!saved) {
    return workspaceResponse(workspacePage(base, {
      ...page, response: answer, notice: "This reply could not be saved. Copy it before leaving this page.",
    }), 503);
  }
  return workspaceResponse(null, 303, { Location: `${base}/__trst/history/${saved}` });
}
