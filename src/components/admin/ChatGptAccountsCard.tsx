import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import {
  adminListChatGptAccounts,
  adminSaveChatGptSession,
  adminGetChatGptSessionSaveStatus,
  adminRevokeChatGptSession,
  adminVerifyChatGptAccount,
} from "@/lib/chatgpt-session.functions";
import { chatGptSessionSaveMessage } from "@/lib/chatgpt-session-save-message";
import { ChatGptSignInCard } from "@/components/admin/ChatGptSignInCard";

type Account = "account_1" | "account_2" | "account_3";
export function ChatGptAccountsCard() {
  const key = ["admin-chatgpt-provider-accounts"];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => adminListChatGptAccounts() });
  const qc = useQueryClient();
  const [sessions, setSessions] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [operation, setOperation] = useState<{ id: string; account_key: Account } | null>(null);
  const reported = useRef(new Set<string>());
  // A page reload discovers the server's running task without keeping session JSON in browser storage.
  const activeOperation = operation ?? (data?.pending_save && !reported.current.has(data.pending_save.id) ? data.pending_save : null);
  const saveStatus = useQuery({
    queryKey: ["admin-chatgpt-session-save", activeOperation?.id],
    queryFn: () => adminGetChatGptSessionSaveStatus({ data: { operation_id: activeOperation!.id } }),
    enabled: !!activeOperation,
    retry: false,
    refetchInterval: query => query.state.data?.status === "pending" || !query.state.data ? 2000 : false,
  });
  const busy = actionBusy || !!activeOperation;
  // Check each saved login once when the page opens, so a login ChatGPT has ended is shown at the top.
  const [health, setHealth] = useState<Record<string, { ok: boolean; message: string }>>({});
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current || !data?.can_manage) return;
    const stored = data.accounts.filter(a => a.configured).map(a => a.account_key as Account);
    if (!stored.length) return;
    checked.current = true;
    void (async () => {
      for (const account_key of stored) {
        try {
          const r = await adminVerifyChatGptAccount({ data: { account_key } });
          setHealth(h => ({ ...h, [account_key]: { ok: r.ok, message: r.message } }));
        } catch {
          setHealth(h => ({ ...h, [account_key]: { ok: false, message: "Could not check this account." } }));
        }
      }
      await qc.invalidateQueries({ queryKey: key });
    })();
  }, [data, qc]);
  const failing = Object.entries(health).filter(([, v]) => !v.ok);
  async function refreshAccounts() {
    await qc.invalidateQueries({ queryKey: key });
    await qc.invalidateQueries({ queryKey: ["admin-chatgpt-authorized-session"] });
  }
  useEffect(() => {
    const result = saveStatus.data;
    if (!result || result.status === "pending" || reported.current.has(result.id)) return;
    reported.current.add(result.id);
    if (result.status === "succeeded") {
      setSessions(current => ({ ...current, [result.account_key]: "" }));
      toast.success(result.message);
    } else toast.error(result.message);
    setOperation(null);
    void refreshAccounts();
  }, [saveStatus.data, qc]);
  useEffect(() => {
    if (!activeOperation || !saveStatus.error) return;
    const message = chatGptSessionSaveMessage(saveStatus.error);
    // A deployment may retire the process that owned this task. Do not infer a successful save.
    if (!message.includes("save status is no longer available")) return;
    reported.current.add(activeOperation.id);
    setOperation(null);
    toast.error(message);
    void refreshAccounts();
  }, [saveStatus.error, activeOperation?.id, qc]);

  async function action(account_key: Account, kind: "save" | "verify" | "revoke") {
    if (busy) return;
    setActionBusy(true);
    try {
      if (kind === "save") {
        const result = await adminSaveChatGptSession({ data: { account_key, session_data: sessions[account_key] ?? "" } });
        setOperation({ id: result.id, account_key: result.account_key });
      } else if (kind === "revoke") {
        await adminRevokeChatGptSession({ data: { account_key } });
        toast.success("Account session revoked");
        await refreshAccounts();
      } else {
        const result = await adminVerifyChatGptAccount({ data: { account_key, ...(sessions[account_key]?.trim() ? { session_data: sessions[account_key] } : {}) } });
        toast[result.ok ? "success" : "error"](result.message);
        if (!sessions[account_key]?.trim()) setHealth(h => ({ ...h, [account_key]: { ok: result.ok, message: result.message } }));
        await refreshAccounts();
      }
    } catch (error) {
      toast.error(chatGptSessionSaveMessage(error));
      void refreshAccounts();
    } finally { setActionBusy(false); }
  }
  return <div className="space-y-4">
    <h3 className="font-semibold">ChatGPT proxy accounts</h3>
    {data?.can_manage ? <ChatGptSignInCard /> : null}
    {failing.length ? <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      Warning: ChatGPT is not accepting the saved login for {failing.map(([k]) => k.replace("account_", "Account ")).join(", ")}. Writers on {failing.length > 1 ? "those accounts" : "that account"} cannot use ChatGPT until you paste a fresh session and click Save / replace.
    </div> : null}
    <p className="text-sm text-muted-foreground">Save each account's authorised session separately. Verify Account 2 and Account 3 before assigning writers. Refreshing or revoking one account affects its own launches. Sessions are encrypted and never displayed after saving.</p>
    {error ? <p role="alert">Could not load ChatGPT accounts.</p> : <div className="grid gap-4 lg:grid-cols-3">{data?.accounts.map(a => {
      const account = a.account_key as Account;
      const saving = activeOperation?.account_key === account;
      return <div key={account} className="rounded-2xl border bg-card p-5">
        <h4 className="font-semibold">{account === "account_1" ? "Account 1" : account === "account_2" ? "Account 2" : "Account 3"}</h4>
        <p className="my-2 text-sm">{a.status.replaceAll("_", " ")}{a.verified_at ? " · verified" : ""}</p>
        <label className="text-xs" htmlFor={account + "-session"}>Authorised ChatGPT session JSON</label>
        <textarea id={account + "-session"} rows={8} autoComplete="off" spellCheck={false} data-1p-ignore="true" disabled={!data.can_manage || busy} className="mt-2 w-full rounded border bg-background p-3 font-mono text-xs" value={sessions[account] ?? ""} onChange={e => setSessions(s => ({ ...s, [account]: e.target.value }))} placeholder={'{"version":2,"cookies":[...]}'} />
        {saving ? <p role="status" className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="h-4 w-4 animate-spin" />{saveStatus.isError ? "Reconnecting to save status. The backup may still be running…" : saveStatus.data?.message ?? "Backing up chats and files…"}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="rounded border px-3 py-2 text-sm" disabled={!data.can_manage || busy || !sessions[account]?.trim()} onClick={() => action(account, "save")}>{saving ? "Saving…" : "Save / replace"}</button>
          <button className="rounded border px-3 py-2 text-sm" disabled={!data.can_manage || busy || (!a.configured && !sessions[account]?.trim())} onClick={() => action(account, "verify")}>{sessions[account]?.trim() ? "Check pasted session" : "Verify connection"}</button>
          <button className="rounded border px-3 py-2 text-sm" disabled={!data.can_manage || busy || !a.configured} onClick={() => action(account, "revoke")}>Revoke</button>
        </div>
      </div>;
    })}</div>}
  </div>;
}
