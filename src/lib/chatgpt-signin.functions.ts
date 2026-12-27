import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// The sign-in gate runs on this server only; see scripts/chatgpt-signin.
const GATE = "http://127.0.0.1:6190/control/";
const SECRET_FILE = "/etc/trst-chatgpt-signin/secret";

export type ChatGptBrowserLogin = "signed_in" | "signed_out" | "different_account" | "unavailable";

async function gate(context: any, action: "status" | "open" | "close", extra: Record<string, unknown> = {}) {
  const { data: allowed } = await context.supabase.rpc("is_super_admin", { _user_id: context.userId });
  if (!allowed) throw new Error("Only a Super Admin can use the ChatGPT sign-in window.");
  let response: Response;
  try {
    const { readFile } = await import("node:fs/promises");
    const secret = (await readFile(SECRET_FILE, "utf8")).trim();
    response = await fetch(GATE + action, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-trst-signin-secret": secret },
      body: JSON.stringify({ admin_id: context.userId, ...extra }),
      signal: AbortSignal.timeout(45000),
    });
  } catch {
    throw new Error("The sign-in window service is not available on the server.");
  }
  if (response.status === 409) throw new Error("Another Super Admin has the sign-in window open. Try again in 15 minutes.");
  if (!response.ok) throw new Error("The sign-in window could not complete that. Please retry.");
  return (await response.json()) as any;
}

async function log(context: any, action: string, details: string) {
  const { logAdminActivity } = await import("@/lib/admin-audit.server");
  await logAdminActivity(context, { action, area: "tools", target_type: "chatgpt_provider_account", target_id: "account_1", details });
}

export const adminGetChatGptBrowserStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const r = await gate(context, "status");
    return { login: r.login as ChatGptBrowserLogin, open: !!r.open };
  });

export const adminOpenChatGptSignIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const r = await gate(context, "open");
    await log(context, "chatgpt.signin_window_open", "Account 1 sign-in window opened.");
    return { url: String(r.url) };
  });

export const adminCloseChatGptSignIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(input => z.object({ accept_new_account: z.boolean().default(false) }).parse(input ?? {}))
  .handler(async ({ data, context }) => {
    const r = await gate(context, "close", { accept_new_account: data.accept_new_account });
    if (r.closed) await log(context, "chatgpt.signin_window_close", `Account 1 sign-in window closed: ${r.login}.`);
    return { login: r.login as ChatGptBrowserLogin, closed: !!r.closed };
  });
