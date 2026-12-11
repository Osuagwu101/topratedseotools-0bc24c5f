const DASHBOARD = "https://turnsdetect.com/#/dashboard";
const LOGIN = "https://turnsdetect.com/#/login";

type TurnsDetectSessionStatus =
  | { status: "not_configured" | "unreachable" | "sign_in_required" | "dashboard_unavailable" }
  | { status: "connected"; aiPlagCredits: number };

const readDashboard = `(() => {
  if (location.href !== ${JSON.stringify(DASHBOARD)}) return null;
  const main = document.querySelector("main");
  const match = main?.innerText.match(/AI\\s*\\+\\s*PLAG\\s+credits\\s+([\\d,]+)/i);
  return match ? Number(match[1].replaceAll(",", "")) : null;
})()`;

function evaluateDashboard(endpoint: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const timer = setTimeout(() => finish(new Error("Browser timed out")), 4000);

    function finish(error: Error | null, value?: unknown) {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(value);
    }

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: readDashboard, returnByValue: true },
      }));
    });
    socket.addEventListener("error", () => finish(new Error("Browser unavailable")));
    socket.addEventListener("message", (event) => {
      try {
        const reply = JSON.parse(String(event.data));
        if (reply.id !== 1) return;
        if (reply.error || reply.result?.exceptionDetails) {
          finish(new Error("Could not read browser dashboard"));
          return;
        }
        finish(null, reply.result?.result?.value);
      } catch {
        finish(new Error("Unexpected browser response"));
      }
    });
  });
}

export async function testTurnsDetectBrowserSession(): Promise<TurnsDetectSessionStatus> {
  const port = process.env.TURNSDETECT_BROWSER_CDP_PORT?.trim();
  if (!port) return { status: "not_configured" };
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    return { status: "unreachable" };
  }

  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(4000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) return { status: "unreachable" };
    const pages: { type?: string; url?: string; id?: string }[] = await response.json();
    const page = pages.find((target) => target.type === "page" && target.url === DASHBOARD);
    if (!page) {
      return { status: pages.some((target) => target.type === "page" && target.url === LOGIN)
        ? "sign_in_required"
        : "dashboard_unavailable" };
    }
    if (!page.id || !/^[a-f0-9]{32}$/i.test(page.id)) return { status: "dashboard_unavailable" };
    const credits = await evaluateDashboard(`ws://127.0.0.1:${port}/devtools/page/${page.id}`);
    return typeof credits === "number" && Number.isSafeInteger(credits) && credits >= 0
      ? { status: "connected", aiPlagCredits: credits }
      : { status: "dashboard_unavailable" };
  } catch {
    return { status: "unreachable" };
  }
}
