import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { adminInteractWithTurnsDetectLogin } from "@/lib/turnitin-session.functions";

const browserKeys = ["Tab", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "Home", "End"] as const;

export function TurnsDetectSignInDialog({ onSignedIn }: { onSignedIn: () => void }) {
  const interact = useServerFn(adminInteractWithTurnsDetectLogin);
  type Action = Parameters<typeof interact>[0]["data"];
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState("");
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const queue = useRef(Promise.resolve());
  const active = useRef(false);
  const queued = useRef(0);
  const browser = useRef<HTMLDivElement>(null);

  function changeOpen(value: boolean) {
    generation.current++;
    active.current = value;
    setOpen(value);
    setImage("");
    setMessage(value ? "Opening the TurnsDetect browser…" : "");
  }

  function send(action: Action) {
    if (!active.current || queued.current >= 24) return;
    const current = generation.current;
    queued.current++;
    queue.current = queue.current.then(async () => {
      if (current !== generation.current) return;
      const result = await interact({ data: action });
      if (current !== generation.current) return;
      if (result.status === "signed_in") {
        changeOpen(false);
        onSignedIn();
      } else if (result.status === "login") {
        setMessage("");
        setImage(`data:image/jpeg;base64,${result.image}`);
      } else {
        setMessage("The TurnsDetect sign-in page is unavailable.");
        setImage("");
      }
    }).catch(() => {
      if (current === generation.current) {
        setMessage("Could not reach the private TurnsDetect browser.");
        setImage("");
      }
    }).finally(() => { queued.current--; });
  }

  useEffect(() => {
    if (!open) return;
    send({ kind: "frame" });
    const timer = window.setInterval(() => {
      if (!queued.current) send({ kind: "frame" });
    }, 1800);
    return () => window.clearInterval(timer);
    // The open state owns the polling lifetime. Mutable queue state lives in refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button type="button" className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted">
          Sign in to TurnsDetect
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Sign in to TurnsDetect</DialogTitle>
          <DialogDescription>
            Click a field in the private browser and type your credentials. The signed-in session stays on the server.
          </DialogDescription>
        </DialogHeader>
        {image && (
          <div
            ref={browser}
            tabIndex={0}
            aria-label="TurnsDetect remote login screen"
            className="overflow-hidden rounded-md border outline-offset-4"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
              const key = browserKeys.find((value) => value === event.key);
              if (key) {
                event.preventDefault();
                send({ kind: "key", key: key === "Tab" && event.shiftKey ? "ShiftTab" : key });
              } else if ([...event.key].length === 1) {
                event.preventDefault();
                send({ kind: "text", text: event.key });
              }
            }}
            onPaste={(event) => {
              event.preventDefault();
              const text = event.clipboardData.getData("text/plain");
              if (text.length > 0 && text.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(text)) {
                send({ kind: "text", text });
              }
            }}
          >
            <img
              src={image}
              alt="TurnsDetect sign-in page"
              draggable={false}
              className="block h-auto w-full cursor-pointer"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                browser.current?.focus();
                send({ kind: "click", x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
              }}
            />
          </div>
        )}
        <p role="status" className="text-sm text-muted-foreground">{message}</p>
      </DialogContent>
    </Dialog>
  );
}
