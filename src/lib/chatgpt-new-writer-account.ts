/**
 * Picks the ChatGPT account for a writer who has none yet. The database default
 * is Account 1, so without this every new customer lands there even when its
 * saved login has stopped working (reference GPT-01).
 */
import type { ChatGptProviderAccount } from "./chatgpt-account-policy";

const PREFERENCE: ChatGptProviderAccount[] = ["account_2", "account_3", "account_1"];

export interface ChatGptAccountState {
  account_key: string;
  status: string | null;
  verified_at: string | null;
  /** Diagnostic of the newest writer request on this account's current login. */
  lastError: string | null;
}

export function chooseChatGptAccountForNewWriter(
  accounts: ChatGptAccountState[],
): ChatGptProviderAccount | null {
  return PREFERENCE.find((key) => accounts.some((a) =>
    a.account_key === key &&
    a.status === "stored" &&
    (key === "account_1" || !!a.verified_at) &&
    a.lastError !== "upstream_401",
  )) ?? null;
}

/** Returns null when nothing can be decided; the database default then applies. */
export async function newWriterChatGptAccount(db: any): Promise<ChatGptProviderAccount | null> {
  try {
    const { data, error } = await db
      .from("chatgpt_provider_accounts")
      .select("account_key,status,verified_at,updated_at");
    if (error || !data) return null;
    const accounts = await Promise.all((data as any[]).map(async (account) => {
      // Only requests made since the login was last saved or renewed count.
      const latest = await db
        .from("chatgpt_proxy_sessions")
        .select("last_error_code")
        .eq("provider_account_key", account.account_key)
        .gt("diagnostic_updated_at", account.updated_at)
        .order("diagnostic_updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return { ...account, lastError: latest.data?.last_error_code ?? null };
    }));
    return chooseChatGptAccountForNewWriter(accounts);
  } catch {
    return null;
  }
}
