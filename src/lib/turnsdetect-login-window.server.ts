import { z } from "zod";

const loginUrl = "https://turnsdetect.com/#/login";
const dashboardUrl = "https://turnsdetect.com/#/dashboard";

export const turnsDetectLoginAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("frame") }),
  z.object({ kind: z.literal("click"), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u) }),
  z.object({
    kind: z.literal("key"),
    key: z.enum(["Tab", "ShiftTab", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "Home", "End"]),
  }),
]);

type Action = z.infer<typeof turnsDetectLoginAction>;
type Frame = { status: "signed_in" | "unavailable" } | { status: "login"; image: string };
type Send = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;

function controlPage(endpoint: string, operation: (send: Send) => Promise<Frame>): Promise<Frame> {
  return new Promise((resolve) => {
    const socket = new WebSocket(endpoint);
    let nextId = 0;
    let finished = false;
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: () => void }>();
    const timer = setTimeout(() => finish({ status: "unavailable" }), 5000);

    function finish(frame: Frame) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const request of pending.values()) request.reject();
      pending.clear();
      socket.close();
      resolve(frame);
    }

    const send: Send = <T>(method: string, params?: Record<string, unknown>) =>
      new Promise<T>((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve: (value) => resolve(value as T), reject: () => reject(new Error("Browser command failed")) });
        socket.send(JSON.stringify({ id, method, params }));
      });

    socket.addEventListener("message", (event) => {
      try {
        const reply = JSON.parse(String(event.data));
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        if (reply.error) request.reject();
        else request.resolve(reply.result);
      } catch {
        finish({ status: "unavailable" });
      }
    });
    socket.addEventListener("open", () => {
      void operation(send).then(finish, () => finish({ status: "unavailable" }));
    });
    socket.addEventListener("close", () => finish({ status: "unavailable" }));
    socket.addEventListener("error", () => finish({ status: "unavailable" }));
  });
}

const keyCodes = { Tab: 9, Enter: 13, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35 };

async function readLocation(send: Send) {
  const reply = await send<{ result: { value?: string } }>("Runtime.evaluate", {
    expression: "location.href",
    returnByValue: true,
  });
  return reply.result.value;
}

export async function useTurnsDetectLoginWindow(action: Action): Promise<Frame> {
  const configured = process.env.TURNSDETECT_BROWSER_CDP_PORT?.trim() ?? "";
  const port = Number(configured);
  if (!/^\d{1,5}$/.test(configured) || port < 1024 || port > 65535) return { status: "unavailable" };

  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return { status: "unavailable" };
    const targets: { type?: string; id?: string; url?: string }[] = await response.json();
    const target = targets.find(({ type, url }) => type === "page" && (url === loginUrl || url === dashboardUrl));
    if (!target?.id || !/^[a-f0-9]{32}$/i.test(target.id)) return { status: "unavailable" };

    return await controlPage(`ws://127.0.0.1:${port}/devtools/page/${target.id}`, async (send) => {
      const location = await readLocation(send);
      if (location === dashboardUrl) return { status: "signed_in" };
      if (location !== loginUrl) return { status: "unavailable" };

      switch (action.kind) {
        case "click": {
          const { cssVisualViewport } = await send<{ cssVisualViewport: { clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics");
          const x = action.x * (cssVisualViewport.clientWidth - 1);
          const y = action.y * (cssVisualViewport.clientHeight - 1);
          for (const type of ["mousePressed", "mouseReleased"]) {
            await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
          }
          break;
        }
        case "text":
          await send("Input.insertText", { text: action.text });
          break;
        case "key": {
          const key = action.key === "ShiftTab" ? "Tab" : action.key;
          const modifiers = action.key === "ShiftTab" ? 8 : 0;
          const params = { key, code: key, modifiers, windowsVirtualKeyCode: keyCodes[key] };
          await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
          await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
          break;
        }
      }

      const current = await readLocation(send);
      if (current === dashboardUrl) return { status: "signed_in" };
      if (current !== loginUrl) return { status: "unavailable" };
      const shot = await send<{ data: string }>("Page.captureScreenshot", {
        format: "jpeg", quality: 65, captureBeyondViewport: false,
      });
      return { status: "login", image: shot.data };
    });
  } catch {
    return { status: "unavailable" };
  }
}
