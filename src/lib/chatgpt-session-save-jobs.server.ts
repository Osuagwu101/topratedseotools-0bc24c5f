import { createHash, randomUUID } from "node:crypto";
import type { ChatGptProviderAccount } from "./chatgpt-account-policy";
import { chatGptSessionSaveMessage } from "./chatgpt-session-save-message";

export type ChatGptSessionSaveStatus = {
  id: string;
  account_key: ChatGptProviderAccount;
  status: "pending" | "succeeded" | "failed";
  message: string;
};
type SaveJob = ChatGptSessionSaveStatus & { userId: string; fingerprint: string; finishedAt?: number };
const jobs = new Map<string, SaveJob>();
const active = new Map<ChatGptProviderAccount, string>();
const retentionMs = 10 * 60_000;
function prune() {
  for (const [id, job] of jobs) if (job.finishedAt && job.finishedAt + retentionMs < Date.now()) jobs.delete(id);
}
function publicStatus(job: SaveJob): ChatGptSessionSaveStatus {
  return { id: job.id, account_key: job.account_key, status: job.status, message: job.message };
}
export function assertChatGptSessionSaveIdle(account: ChatGptProviderAccount) {
  if (active.has(account)) throw Error("A session save is already running for this account. Wait for it to finish.");
}
export function pendingChatGptSessionSave(userId: string) {
  for (const id of active.values()) {
    const job = jobs.get(id);
    if (job?.userId === userId) return publicStatus(job);
  }
  return null;
}
export function chatGptSessionSaveStatus(userId: string, id: string) {
  prune();
  const job = jobs.get(id);
  if (!job || job.userId !== userId) throw Error("This save status is no longer available. Refresh account status and verify the connection before retrying.");
  return publicStatus(job);
}
/** A VPS task survives the HTTP request. Only hashes and status are retained here. */
export function startChatGptSessionSave(
  userId: string,
  account: ChatGptProviderAccount,
  canonicalSession: string,
  save: (progress: (message: string) => void) => Promise<void>,
) {
  prune();
  const fingerprint = createHash("sha256").update(canonicalSession).digest("hex");
  const running = jobs.get(active.get(account) ?? "");
  if (running) {
    if (running.userId === userId && running.fingerprint === fingerprint) return publicStatus(running);
    throw Error("A session save is already running for this account. Wait for it to finish before submitting another session.");
  }
  const job: SaveJob = { id: randomUUID(), account_key: account, userId, fingerprint, status: "pending", message: "Checking the pasted ChatGPT session…" };
  jobs.set(job.id, job);
  active.set(account, job.id);
  void Promise.resolve().then(async () => {
    try {
      await save(message => { job.message = message; });
      job.status = "succeeded";
      job.message = "Account session saved securely";
    } catch (error) {
      job.status = "failed";
      job.message = chatGptSessionSaveMessage(error);
    } finally {
      job.finishedAt = Date.now();
      if (active.get(account) === job.id) active.delete(account);
    }
  });
  return publicStatus(job);
}
