import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  adminCloseChatGptSignIn,
  adminGetChatGptBrowserStatus,
  adminOpenChatGptSignIn,
  type ChatGptBrowserLogin,
} from "@/lib/chatgpt-signin.functions";

const LABEL: Record<ChatGptBrowserLogin, string> = {
  signed_in: "Signed in",
  signed_out: "Signed out. Sign in now.",
  different_account: "Signed in to a different ChatGPT account",
  unavailable: "Could not check the browser",
};

export function ChatGptSignInCard() {
  const key = ["admin-chatgpt-browser-login"];
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data, error } = useQuery({ queryKey: key, queryFn: () => adminGetChatGptBrowserStatus(), retry: false, refetchInterval: 30000 });

  async function run(job: () => Promise<void>) {
    setBusy(true);
    try {
      await job();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Please retry.");
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
    }
  }
  const open = () => {
    // Open the tab during the click so pop-up blockers allow it.
    const tab = window.open("about:blank", "_blank");
    void run(async () => {
      try {
        const { url } = await adminOpenChatGptSignIn();
        if (!tab) throw new Error("Allow pop-ups for this site, then try again.");
        tab.opener = null;
        tab.location.href = url;
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  };
  const done = () => void run(async () => {
    let result = await adminCloseChatGptSignIn({ data: { accept_new_account: false } });
    if (!result.closed) {
      if (!window.confirm("This is a different ChatGPT account. Customers will not see the previous account's chats. Keep the new account?")) {
        toast.message("Window left open. Sign in to the previous ChatGPT account, then click Done.");
        return;
      }
      result = await adminCloseChatGptSignIn({ data: { accept_new_account: true } });
    }
    if (result.login === "signed_in") toast.success("Account 1 is signed in. The window is closed.");
    else toast.error(`Window closed. ${LABEL[result.login]}.`);
  });

  // Other admins are refused by the server; show them nothing.
  if (error instanceof Error && error.message.startsWith("Only a Super Admin")) return null;

  return <div className="rounded-2xl border bg-card p-5">
    <h4 className="font-semibold">Account 1 browser sign-in</h4>
    <p role="status" className="my-2 text-sm">{error ? (error instanceof Error ? error.message : "Unavailable") : data ? LABEL[data.login] : "Checking…"}</p>
    <p className="text-sm text-muted-foreground">Opens the server's ChatGPT browser in a private tab for 15 minutes. Sign in there, then come back and click Done. Customers may be interrupted while you sign in.</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className="rounded border px-3 py-2 text-sm" disabled={busy || !!error} onClick={open}>Sign in to Account 1</button>
      <button type="button" className="rounded border px-3 py-2 text-sm" disabled={busy || !data?.open} onClick={done}>Done, close window</button>
    </div>
  </div>;
}
