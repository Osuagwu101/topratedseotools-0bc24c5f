import { chatGptStrictBrowserPrivacy } from "./chatgpt-privacy-policy";

export function chatgptProxyBootstrapResponse(
  proxyBase = "/api/chatgpt-proxy",
) {
  const proxyBaseJson = JSON.stringify(proxyBase);
  const pilotJson = JSON.stringify(process.env.CHATGPT_BROWSER_PILOT === "1");
  const strictJson = JSON.stringify(chatGptStrictBrowserPrivacy());
  const assetHosts = JSON.stringify(
    Array.from(
      new Set(
        ["cdn.oaistatic.com", "persistent.oaistatic.com", ...String(process.env.CHATGPT_ASSET_HOSTS ?? "")
          .split(",")]
          .map((value) => value.trim().toLowerCase())
          .filter(
            (host) =>
              host &&
              ((host.endsWith(".chatgpt.com") && host !== "chatgpt.com") ||
                host === "oaistatic.com" ||
                host.endsWith(".oaistatic.com")),
          ),
      ),
    ),
  );
  const script = String.raw`(() => {
  const PROXY = ${proxyBaseJson};
  const STRICT = ${strictJson};
  const PILOT = ${pilotJson};
  const MAIN = "https://chatgpt.com";
  const ASSET_HOSTS = new Set(${assetHosts});

  function mapUrl(value) {
    if (!value) return value;
    try {
      const raw = value instanceof Request
        ? value.url
        : value instanceof URL
          ? value.href
          : String(value);
      const u = new URL(raw, window.location.href);
      if (u.protocol === "data:" || u.protocol === "blob:") return raw;

      if (u.origin === window.location.origin && u.pathname.startsWith(PROXY)) {
        return raw;
      }
      if (u.origin === MAIN) {
        return PROXY + u.pathname + u.search + u.hash;
      }
      if (ASSET_HOSTS.has(u.hostname)) {
        return PROXY + "/__host/" + u.hostname + u.pathname + u.search + u.hash;
      }
      if (u.origin === window.location.origin && u.pathname.startsWith("/")) {
        return PROXY + u.pathname + u.search + u.hash;
      }
      return STRICT ? null : raw;
    } catch {
      return STRICT ? null : value;
    }
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (input instanceof Request) {
      const mapped = mapUrl(input);
      if (mapped === null) return Promise.reject(new TypeError("External connection blocked by OneClick privacy."));
      if (mapped !== input.url) input = new Request(mapped, input);
    } else {
      input = mapUrl(input);
      if (input === null) return Promise.reject(new TypeError("External connection blocked by OneClick privacy."));
    }
    // A mapped provider asset can request credentials:omit. The private pilot
    // endpoint still requires its own app cookie; it is never sent upstream.
    if (PILOT) {
      const mappedUrl = new URL(input instanceof Request ? input.url : input, location.href);
      if (mappedUrl.origin === location.origin) init = { ...init, credentials: "same-origin" };
    }
    return nativeFetch(input, init);
  };

  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    const mapped = mapUrl(url);
    if (mapped === null) throw new DOMException("External connection blocked by OneClick privacy.", "SecurityError");
    return nativeOpen.call(this, method, mapped, ...rest);
  };

  if (STRICT) {
    const beacon = navigator.sendBeacon?.bind(navigator);
    if (beacon) navigator.sendBeacon = (url, data) => {
      const mapped = mapUrl(url);
      return mapped === null ? false : beacon(mapped, data);
    };
    for (const name of ["EventSource", "Worker", "SharedWorker"]) {
      const Native = window[name];
      if (!Native) continue;
      const Scoped = function(url, ...args) {
        const mapped = mapUrl(url);
        if (mapped === null) throw new DOMException("External connection blocked by OneClick privacy.", "SecurityError");
        return Reflect.construct(Native, [mapped, ...args]);
      };
      Object.setPrototypeOf(Scoped, Native);
      Scoped.prototype = Native.prototype;
      window[name] = Scoped;
    }
    // No transparent WebSocket relay is installed by the HTTP proxy. Fail
    // explicitly rather than leaking a direct connection or pretending it opened.
    const NativeSocket = window.WebSocket;
    if (NativeSocket) {
      const ScopedSocket = function(url, ...args) {
        const u = new URL(String(url), location.href);
        if (u.origin !== location.origin.replace(/^http/, "ws"))
          throw new DOMException("Realtime transport requires a private relay.", "SecurityError");
        return Reflect.construct(NativeSocket, [url, ...args]);
      };
      Object.setPrototypeOf(ScopedSocket, NativeSocket);
      ScopedSocket.prototype = NativeSocket.prototype;
      window.WebSocket = ScopedSocket;
    }
    // An already installed service worker has its own networking context.
    // Strict mode cannot certify that context; do not silently reuse it.
    if (navigator.serviceWorker) {
      navigator.serviceWorker.register = () => Promise.reject(
        new DOMException("Service workers require a privacy-reviewed transport.", "SecurityError")
      );
    }
  }

  document.addEventListener("click", (event) => {
    const anchor = event.target && event.target.closest
      ? event.target.closest("a[href]")
      : null;
    if (!anchor) return;
    const raw = anchor.getAttribute("href") || "";
    if (!raw || raw.startsWith("#")) return;
    const mapped = mapUrl(raw);
    if (mapped === null) { event.preventDefault(); return; }
    if (mapped && mapped !== raw) anchor.setAttribute("href", mapped);
  }, true);

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form || !form.getAttribute) return;
    const action = form.getAttribute("action");
    if (!action) return;
    const mapped = mapUrl(action);
    if (mapped === null) { event.preventDefault(); return; }
    if (mapped && mapped !== action) form.setAttribute("action", mapped);
  }, true);

  const nativePush = history.pushState.bind(history);
  const nativeReplace = history.replaceState.bind(history);
  history.pushState = (state, title, url) =>
    nativePush(state, title, url == null ? url : mapUrl(url));
  history.replaceState = (state, title, url) =>
    nativeReplace(state, title, url == null ? url : mapUrl(url));

  const observer = new MutationObserver(() => {
    for (const a of document.querySelectorAll("a[href]")) {
      const raw = a.getAttribute("href") || "";
      if (!raw || raw.startsWith("#")) continue;
      const mapped = mapUrl(raw);
      if (mapped && mapped !== raw) a.setAttribute("href", mapped);
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();`;

  return new Response(script, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}

