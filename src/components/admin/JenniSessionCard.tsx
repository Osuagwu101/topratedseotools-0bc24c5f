import { startJenniAdminPreview } from "@/lib/jenni-proxy.functions";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  getJenniSessionStatus,
  removeJenniSession,
  saveJenniSession,
  verifyStoredJenniSession,
} from "@/lib/jenni-session.functions";

const queryKey = ["admin-jenni-session-status"];

export function JenniSessionCard() {
  const launchPreview = useServerFn(startJenniAdminPreview);
  const [previewError, setPreviewError] = useState("");
  const [session, setSession] = useState("");
  const [saveError, setSaveError] = useState("");
  const getStatus = useServerFn(getJenniSessionStatus);
  const saveSession = useServerFn(saveJenniSession);
  const removeSession = useServerFn(removeJenniSession);
  const verifySession = useServerFn(verifyStoredJenniSession);
  const [verifyMessage, setVerifyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey, queryFn: () => getStatus(), retry: false });
  const save = useMutation({
    mutationFn: (value: string) => saveSession({ data: { session: value } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    gcTime: 0,
  });
  const remove = useMutation({
    mutationFn: () => removeSession(),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const verify = useMutation({
    mutationFn: () => verifySession(),
    onSuccess: (result) => setVerifyMessage({ ok: result.ok, text: result.message }),
    onError: (e) => setVerifyMessage({ ok: false, text: e instanceof Error ? e.message : "Could not verify." }),
  });
  // Check the saved login with Jenni whenever this card opens, so an expired login is obvious.
  const stored = !!status.data?.stored;
  useEffect(() => {
    if (stored) verify.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, status.data?.updatedAt]);
  const loginBroken = verifyMessage?.ok === false;
  const busy = save.isPending || remove.isPending || verify.isPending;
  const error = saveError || remove.error?.message;

  return (
    <section className="rounded-2xl border bg-card p-5 shadow-card">
      <h3 className="font-semibold">Jenni AI connection</h3>
      <p className="mt-2 text-sm text-muted-foreground">
        Save the signed-in Jenni browser session here. TopRated verifies the login with Jenni?s authentication service and encrypts it on the server. Do not paste the session into chat.
      </p>
      <p className="mt-3 text-sm text-muted-foreground">Writer launch stays off until the real-session document-isolation test is complete. Supported exports contain auth-token / refresh-token cookies, or a Firebase currentUser with stsTokenManager. A cookie export containing only analytics or __session is insufficient.</p>
      {loginBroken && stored && (
        <p role="alert" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          Warning: Jenni is not accepting the saved login, so writers cannot use Jenni. Sign in to Jenni
          in a private window, then paste a fresh session below. {verifyMessage?.text}
        </p>
      )}
      {status.isPending && <p role="status" className="mt-3 text-sm">Loading session status…</p>}
      {status.isError && <p role="alert" className="mt-3 text-sm text-destructive">{status.error.message}</p>}
      {status.data && (
        <form className="mt-4 space-y-3" autoComplete="off" onSubmit={async (event) => {
          event.preventDefault();
          remove.reset();
          setSaveError("");
          try {
            const saved = await save.mutateAsync(session);
            setSession("");
            setVerifyMessage({ ok: true, text: saved.message });
          } catch (error) {
            setSaveError(error instanceof Error ? error.message : "Could not save the session.");
          } finally {
            save.reset();
          }
        }}>
          <p role="status" className="text-sm">
            {status.data.stored ? "Session stored (checked with Jenni when saved)" : "No session stored"}
          </p>
          <label htmlFor="jenni-session" className="block text-sm font-medium">Jenni session JSON (cookies or Firebase currentUser)</label>
          <textarea id="jenni-session" value={session} onChange={(event) => setSession(event.target.value)}
            rows={6} maxLength={131072} spellCheck={false} autoComplete="off" disabled={busy}
            className="w-full rounded-md border bg-background p-3 font-mono text-sm" />
          {verifyMessage && <p role={verifyMessage.ok ? "status" : "alert"} className={verifyMessage.ok ? "text-sm" : "text-sm text-destructive"}>{verifyMessage.text}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {previewError && <p role="alert" className="text-sm text-destructive">{previewError}</p>}
          {status.data.stored && <button type="button" className="rounded-md border px-4 py-2 text-sm" disabled={busy} onClick={async()=>{const page=window.open("about:blank","_blank");setPreviewError("");try{const result=await launchPreview();const u=new URL(result.launch_url);if(u.origin!==result.proxy_origin||u.protocol!=="https:"||u.pathname!=="/__trst/enter")throw new Error("Invalid Jenni launch URL.");if(page){page.opener=null;page.location.href=u.toString();}else window.location.href=u.toString();}catch(error){page?.close();setPreviewError(error instanceof Error?error.message:"Could not open the Jenni test.");}}}>Open Admin connection test</button>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !session.trim()}
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">
              {save.isPending ? "Saving…" : "Save session"}
            </button>
            {status.data.stored && (
              <button type="button" disabled={busy} className="rounded-md border px-4 py-2 text-sm disabled:opacity-50"
                onClick={() => { setVerifyMessage(null); verify.mutate(); }}>
                {verify.isPending ? "Checking…" : "Verify connection"}
              </button>
            )}
            {status.data.stored && (
              <button type="button" disabled={busy} className="rounded-md border px-4 py-2 text-sm disabled:opacity-50"
                onClick={() => {
                  if (window.confirm("Remove the stored Jenni session?")) remove.mutate();
                }}>
                {remove.isPending ? "Removing…" : "Remove session"}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
