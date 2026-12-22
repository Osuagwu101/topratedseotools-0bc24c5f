/** Experimental process configuration. Production has this disabled by default. */
export function chatGptPilotEnabled() {
  return process.env.CHATGPT_BROWSER_PILOT === "1";
}

export function assertChatGptPilotConfiguration() {
  if (!chatGptPilotEnabled()) return;
  const origin = new URL(process.env.CHATGPT_PROXY_PUBLIC_ORIGIN || "");
  if (origin.protocol !== "https:" || origin.hostname !== "chatgpt-pilot.topratedseotools.com" ||
      origin.port || origin.username || origin.password) {
    throw Error("The browser pilot requires its dedicated test hostname.");
  }
  if (process.env.CHATGPT_PILOT_RELAY_URL !== "http://127.0.0.1:6139/request" ||
      (process.env.CHATGPT_PILOT_RELAY_KEY?.length ?? 0) < 32 ||
      process.env.CHATGPT_STRICT_BROWSER_PRIVACY !== "1" ||
      !process.env.CHATGPT_PILOT_USER_IDS?.trim()) {
    throw Error("The browser pilot is missing its isolated relay or access configuration.");
  }
}

export function assertChatGptPilotAccess(userId: string, account: string) {
  if (!chatGptPilotEnabled()) return;
  assertChatGptPilotConfiguration();
  const allowed = new Set(process.env.CHATGPT_PILOT_USER_IDS!.split(",").map(id => id.trim()).filter(Boolean));
  if (account !== "account_1" || !allowed.has(userId)) {
    throw Error("This account has no access to the isolated browser pilot.");
  }
}

const protocol = new Set([
  "accept", "content-type", "range", "if-none-match", "if-modified-since",
  "oai-client-version", "oai-client-build-number", "oai-client-type", "chatgpt-project-id",
  "openai-sentinel-chat-requirements-token", "openai-sentinel-chat-requirements-prepare-token",
  "openai-sentinel-proof-token", "openai-sentinel-turnstile-token", "openai-sentinel-arkose-token",
]);

/** First-party requests use the pilot browser's own login. Assets retain their fixed-host path. */
export async function fetchChatGptPilot(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (!chatGptPilotEnabled()) return fetch(input, init);
  assertChatGptPilotConfiguration();
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.origin !== "https://chatgpt.com") return fetch(input, init);
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  // Public versioned bundles do not need the provider's logged-in browser. Keeping
  // their cold-start burst off the browser prevents it from starving API traffic.
  if (["GET", "HEAD"].includes(method) && url.pathname.startsWith("/cdn/assets/") &&
      /\/(?:[A-Za-z0-9_-]+\.)?[a-f0-9]{8,64}\.(?:m?js|css)$/.test(url.pathname)) {
    const clean = new Headers();
    const source = new Headers(init?.headers);
    for (const name of ["accept", "range", "if-none-match", "if-modified-since"]) {
      const value = source.get(name); if (value) clean.set(name, value);
    }
    url.search = ""; url.hash = "";
    return fetch(url, { method, headers: clean, signal: init?.signal,
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
  }
  const headers: Record<string,string> = {};
  for (const [name,value] of new Headers(init?.headers)) {
    if (protocol.has(name)) headers[name] = value;
  }
  const body = init?.body;
  let bodyBase64: string | undefined;
  if (body instanceof ArrayBuffer) bodyBase64 = Buffer.from(body).toString("base64");
  else if (ArrayBuffer.isView(body)) bodyBase64 = Buffer.from(body.buffer,body.byteOffset,body.byteLength).toString("base64");
  else if (body != null && typeof body !== "string") throw Error("Unsupported pilot body.");
  return fetch("http://127.0.0.1:6139/request", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.CHATGPT_PILOT_RELAY_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      account: "account_1", path: url.pathname + url.search,
      method: init?.method || "GET", headers,
      body: typeof body === "string" ? body : undefined, bodyBase64,
    }),
    signal: init?.signal, redirect: "error",
  });
}
