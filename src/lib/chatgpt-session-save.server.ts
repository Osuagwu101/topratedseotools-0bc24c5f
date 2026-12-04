import type { ChatGptProviderAccount } from "./chatgpt-account-policy";
import { backupChatGptSessionChange } from "./chatgpt-history-backup.server";

/** No vault write or launch revocation occurs until the full backup succeeds. */
export async function saveChatGptAccountSession(
  admin: any,
  account: ChatGptProviderAccount,
  encrypted: string,
  updatedBy: string,
  progress: (message: string) => void,
) {
  const { data: old, error } = await admin.from("chatgpt_provider_accounts")
    .select("status,encrypted_payload").eq("account_key", account).maybeSingle();
  if (error) throw Error("Could not check the existing ChatGPT account.");
  if (process.env.CHATGPT_DURABLE_HISTORY === "1" && old?.status === "stored" && old.encrypted_payload) {
    const result = await backupChatGptSessionChange(account, old.encrypted_payload, encrypted, progress);
    if (result.failed) throw Error("Account unchanged: some chats or files could not be backed up. Paste a fresh session from the same ChatGPT account and retry. Saved history has been kept.");
  }
  progress("Saving the refreshed session…");
  const payload = { encrypted_payload: encrypted, status: "stored", updated_by: updatedBy, updated_at: new Date().toISOString() };
  let result;
  if (account === "account_1" && !old?.encrypted_payload) {
    result = await admin.from("tool_authorized_sessions").upsert({ ...payload, tool_slug: "chatgpt", session_format: "chatgpt_session_state_json_v2" }, { onConflict: "tool_slug" }).select("tool_slug").maybeSingle();
  } else {
    // An older timed-out request or a cookie rotation must not be overwritten.
    let query = account === "account_1"
      ? admin.from("tool_authorized_sessions").update(payload).eq("tool_slug", "chatgpt")
      : admin.from("chatgpt_provider_accounts").update({ ...payload, verified_at: null }).eq("account_key", account);
    query = old?.encrypted_payload ? query.eq("encrypted_payload", old.encrypted_payload) : query.is("encrypted_payload", null);
    if (old?.status) query = query.eq("status", old.status);
    result = await query.select(account === "account_1" ? "tool_slug" : "account_key").maybeSingle();
  }
  if (result.error) throw Error("Could not save ChatGPT account.");
  if (!result.data) throw Error("The account session changed while its backup was running. Refresh account status and verify the connection before retrying.");
  progress("Updating account access…");
  const revoked = await admin.from("chatgpt_proxy_sessions").update({ status: "revoked" }).eq("provider_account_key", account).in("status", ["issued", "active"]);
  if (revoked.error) throw Error("Session saved; retry to revoke old launches.");
  const enabled = await admin.from("tool_settings").update({ one_click_auth_enabled: true }).eq("tool_slug", "chatgpt");
  if (enabled.error) throw Error("Session saved; could not enable account access. Refresh account status before retrying.");
}
