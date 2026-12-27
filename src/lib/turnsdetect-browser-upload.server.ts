const origin = "https://turnsdetect.com";
const chunkSize = 512 * 1024;

type Upload = { filename: string; mimeType: string; bytes: Uint8Array; fields: Record<string, string> };
type UploadResponse = { status: number; id?: string; reply?: string };

export class TurnsDetectAcceptanceUnknown extends Error {
  constructor() {
    super("TurnsDetect acceptance is unconfirmed. Contact Admin before resubmitting.");
  }
}

function browserPort() {
  const port = Number(process.env.TURNSDETECT_BROWSER_CDP_PORT);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : undefined;
}

export function turnsDetectUploadBrowserConfigured() {
  return browserPort() !== undefined;
}

async function browserEndpoint() {
  const port = browserPort();
  if (!port) throw new Error("The TurnsDetect upload browser is not configured.");
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("The TurnsDetect upload browser is unavailable.");
  const { webSocketDebuggerUrl } = await response.json();
  const match = typeof webSocketDebuggerUrl === "string"
    ? webSocketDebuggerUrl.match(/\/devtools\/browser\/[a-f0-9-]+$/i)
    : null;
  if (!match) throw new Error("The TurnsDetect upload browser is unavailable.");
  return `ws://127.0.0.1:${port}${match[0]}`;
}

export async function assertTurnsDetectUploadBrowser() {
  await browserEndpoint();
}

async function withBrowser<T>(operation: (send: Send) => Promise<T>) {
  const endpoint = await browserEndpoint();
  return new Promise<T>((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    let id = 0;
    let finished = false;
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    const timer = setTimeout(() => finish(new Error("The TurnsDetect upload browser timed out.")), 190_000);

    function finish(error?: Error, value?: T) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const reply of pending.values()) reply.reject(error ?? new Error("Browser connection closed."));
      pending.clear();
      socket.close();
      if (error) reject(error);
      else resolve(value as T);
    }

    const send: Send = <R>(method: string, params?: Record<string, unknown>, sessionId?: string) =>
      new Promise<R>((accept, fail) => {
        if (socket.readyState !== WebSocket.OPEN) {
          fail(new Error("The TurnsDetect upload browser is unavailable."));
          return;
        }
        const commandId = ++id;
        pending.set(commandId, { resolve: (value) => accept(value as R), reject: fail });
        socket.send(JSON.stringify({ id: commandId, method, params, sessionId }));
      });

    socket.addEventListener("open", () => {
      void operation(send).then((value) => finish(undefined, value), (error: Error) => finish(error));
    });
    socket.addEventListener("message", (event) => {
      try {
        const reply = JSON.parse(String(event.data));
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        if (reply.error) request.reject(new Error("TurnsDetect browser command failed."));
        else request.resolve(reply.result);
      } catch {
        finish(new Error("Invalid response from the TurnsDetect upload browser."));
      }
    });
    const lost = () => finish(new Error("The TurnsDetect upload browser disconnected."));
    socket.addEventListener("error", lost, { once: true });
    socket.addEventListener("close", lost, { once: true });
  });
}

type Send = <T>(method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<T>;

export async function uploadInTurnsDetectBrowser(token: string, upload: Upload): Promise<UploadResponse> {
  let requestStarted = false;
  const startedAt = Date.now();
  const log = (step: string, extra: Record<string, unknown> = {}) =>
    console.warn(JSON.stringify({ component: "turnsdetect-upload", step, file: upload.filename, size: upload.bytes.length, ms: Date.now() - startedAt, ...extra }));
  try {
    return await withBrowser(async (send) => {
      const { browserContextId } = await send<{ browserContextId: string }>("Target.createBrowserContext", {
        disposeOnDetach: true,
      });
      try {
        const { targetId } = await send<{ targetId: string }>("Target.createTarget", {
          url: "about:blank", browserContextId,
        });
        const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
        const cookie = await send<{ success: boolean }>("Network.setCookie", {
          name: "vt_session", value: token, url: origin + "/", httpOnly: true, secure: true,
        }, sessionId);
        if (!cookie.success) throw new Error("The TurnsDetect session could not be loaded in the browser.");
        const navigation = await send<{ frameId: string; errorText?: string }>("Page.navigate", {
          url: origin + "/#/dashboard",
        }, sessionId);
        if (navigation.errorText) throw new Error("The TurnsDetect dashboard could not be opened.");

        async function evaluate<T>(expression: string, contextId?: number) {
          const reply = await send<{ result: { value?: T }; exceptionDetails?: object }>("Runtime.evaluate", {
            expression, contextId, awaitPromise: true, returnByValue: true,
          }, sessionId);
          if (reply.exceptionDetails || reply.result.value === undefined) {
            throw new Error("The TurnsDetect upload browser could not complete the request.");
          }
          return reply.result.value;
        }

        let loaded = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          loaded = await evaluate<boolean>(`location.origin === ${JSON.stringify(origin)} && document.readyState !== "loading"`)
            .catch(() => false);
          if (loaded) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (!loaded) throw new Error("The TurnsDetect dashboard did not load.");

        const { executionContextId } = await send<{ executionContextId: number }>("Page.createIsolatedWorld", {
          frameId: navigation.frameId, worldName: "toprated-upload",
        }, sessionId);
        const evaluateUpload = <T>(expression: string) => evaluate<T>(expression, executionContextId);
        await evaluateUpload("globalThis.uploadParts = []; true");
        for (let offset = 0; offset < upload.bytes.length; offset += chunkSize) {
          const chunk = Buffer.from(upload.bytes.subarray(offset, offset + chunkSize)).toString("base64");
          await evaluateUpload(`globalThis.uploadParts.push(Uint8Array.from(atob(${JSON.stringify(chunk)}), byte => byte.charCodeAt(0)))`);
        }
        const metadata = JSON.stringify({ filename: upload.filename, mimeType: upload.mimeType, fields: upload.fields });
        requestStarted = true;
        log("sending");
        const sent = await evaluateUpload<UploadResponse>(`(async () => {
          if (location.origin !== ${JSON.stringify(origin)}) throw new Error("Unexpected upload origin");
          const { filename, mimeType, fields } = ${metadata};
          const form = new FormData();
          form.append("file", new Blob(globalThis.uploadParts, { type: mimeType }), filename);
          delete globalThis.uploadParts;
          for (const [name, value] of Object.entries(fields)) form.set(name, value);
          const response = await fetch("/jobs", {
            method: "POST", body: form, credentials: "same-origin", redirect: "error",
            signal: AbortSignal.timeout(170_000),
          });
          const text = await response.text().catch(() => "");
          let data = null;
          try { data = response.ok ? JSON.parse(text) : null; } catch {}
          return { status: response.status, id: data?.id ?? data?.summary?.id, reply: text.slice(0, 600) };
        })()`);
        log("replied", { status: sent.status, id: sent.id, reply: sent.reply });
        return sent;
      } finally {
        await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      }
    });
  } catch (error) {
    log(requestStarted ? "failed-after-sending" : "failed-before-sending", { error: String((error as Error)?.message ?? error) });
    if (requestStarted) throw new TurnsDetectAcceptanceUnknown();
    throw error;
  }
}
