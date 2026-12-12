/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const userInput = z.object({ userId: z.string().uuid() });

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // The new billing tables and functions are not yet included in generated types.
  return supabaseAdmin as any;
}

async function assertAdmin(context: { supabase: any; userId: string }) {
  const { data, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId, _role: "admin",
  });
  if (error || !data) throw new Error("Administrator access required.");
}

async function readAccount(userId: string) {
  const db = await adminClient();
  const { data, error } = await db.from("turnitin_similarity_accounts")
    .select("enabled, available_credits").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Could not load Similarity Only access.");
  return { enabled: data?.enabled === true, availableCredits: Number(data?.available_credits ?? 0) };
}

export const getMyTurnitinSimilarityAccount = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const account = await readAccount(context.userId);
    return account.enabled ? account : { enabled: false, availableCredits: 0 };
  });

export const adminGetTurnitinSimilarityAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => userInput.parse(input))
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    return readAccount(data.userId);
  });

const changeInput = z.discriminatedUnion("action", [
  userInput.extend({ action: z.literal("access"), enabled: z.boolean() }),
  userInput.extend({
    action: z.literal("grant"),
    quantity: z.number().int().min(1).max(10_000),
    reason: z.string().trim().min(3).max(500),
    operationId: z.string().uuid(),
  }),
]);

export const adminChangeTurnitinSimilarityAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => changeInput.parse(input))
  .handler(async ({ context, data }) => {
    await assertAdmin(context);
    const db = await adminClient();
    const { error } = await db.rpc("turnitin_admin_similarity_account", {
      _user_id: data.userId,
      _admin_id: context.userId,
      _enabled: data.action === "access" ? data.enabled : null,
      _quantity: data.action === "grant" ? data.quantity : null,
      _reason: data.action === "grant" ? data.reason : null,
      _operation_id: data.action === "grant" ? data.operationId : null,
    });
    if (error?.message === "TURNITIN_SIMILARITY_ACCESS_REQUIRED") {
      throw new Error("Enable Similarity Only for this customer before granting credits.");
    }
    if (error) throw new Error("Could not save the customer's Similarity Only account.");
    return { ok: true };
  });
