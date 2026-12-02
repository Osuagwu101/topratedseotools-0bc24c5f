import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  getWriteHumanSessionStatus,
  removeWriteHumanSession,
  saveWriteHumanSession,
  verifyStoredWriteHumanSession,
} from "@/lib/writehuman-session.functions";

const queryKey = ["admin-writehuman-session-status"];

export function ToolWorkspaceSetupCard() {
  const [session, setSession] = useState("");
  const [saveError, setSaveError] = useState("");
  const getStatus = useServerFn(getWriteHumanSessionStatus);
  const saveSession = useServerFn(saveWriteHumanSession);
  const removeSession = useServerFn(removeWriteHumanSession);
  const verifySession = useServerFn(verifyStoredWriteHumanSession);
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
  // Check the saved login with WriteHuman whenever this card opens, so an expired login is obvious.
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
      <h3 className="font-semibold">WriteHuman session storage</h3>
      <p className="mt-2 text-sm text-muted-foreground">
        Only a Super Admin can manage the saved session. TopRated encrypts the JSON on the server.
      </p>
      {loginBroken && stored && (
        <p role="alert" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          Warning: WriteHuman is not accepting the saved login, so writers cannot use WriteHuman. Sign in to WriteHuman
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
            {status.data.stored ? "Session stored (checked with WriteHuman when saved)" : "No session stored"}
          </p>
          <label htmlFor="writehuman-session" className="block text-sm font-medium">Session JSON</label>
          <textarea id="writehuman-session" value={session} onChange={(event) => setSession(event.target.value)}
            rows={5} maxLength={65536} spellCheck={false} autoComplete="off" disabled={busy}
            className="w-full rounded-md border bg-background p-3 font-mono text-sm" />
          {verifyMessage && <p role={verifyMessage.ok ? "status" : "alert"} className={verifyMessage.ok ? "text-sm" : "text-sm text-destructive"}>{verifyMessage.text}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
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
                  if (window.confirm("Remove the stored WriteHuman session?")) remove.mutate();
                }}>
                {remove.isPending ? "Removing…" : "Remove session"}
              </button>
            )}
          </div>
        </form>
      )}
      <Link to="/dashboard" search={{ workspace: "drafts" }}
        className="mt-4 inline-flex rounded-md border px-4 py-2 text-sm text-primary">
        Open private draft workspace
      </Link>
    </section>
  );
}
