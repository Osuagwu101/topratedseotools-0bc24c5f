import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { supabaseAdmin } from "@/integrations/supabase/client.server";

const toolSlug = "writehuman";
type AdminContext = { supabase: typeof supabaseAdmin; userId: string };

async function getVault(context: AdminContext) {
  const { data, error } = await context.supabase.rpc("is_super_admin", { _user_id: context.userId });
  if (error || data !== true) throw new Error("Super Admin access required.");
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}

export const getWriteHumanSessionStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const vault = await getVault(context);
    const { data, error } = await vault.from("tool_authorized_sessions").select("status, updated_at")
      .eq("tool_slug", toolSlug).maybeSingle();
    if (error) throw new Error("Could not read WriteHuman session status.");
    return { stored: data?.status === "stored", updatedAt: data?.updated_at ?? null };
  });

export const saveWriteHumanSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ session: z.string().trim().min(2).max(65536) }).parse(input))
  .handler(async ({ data, context }) => {
    const vault = await getVault(context);
    const { encryptWriteHumanSession } = await import("./writehuman-session.server");
    const { error } = await vault.from("tool_authorized_sessions").upsert({
      tool_slug: toolSlug,
      encrypted_payload: encryptWriteHumanSession(data.session),
      session_format: "writehuman_session_json_v1",
      status: "stored",
      updated_by: context.userId,
      updated_at: new Date().toISOString(),
    }, { onConflict: "tool_slug" });
    if (error) throw new Error("Could not save the WriteHuman session.");
    return { ok: true };
  });

export const removeWriteHumanSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const vault = await getVault(context);
    const { error } = await vault.from("tool_authorized_sessions").delete().eq("tool_slug", toolSlug);
    if (error) throw new Error("Could not remove the saved WriteHuman session.");
    return { ok: true };
  });
