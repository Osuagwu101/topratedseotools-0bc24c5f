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
    const { encryptWriteHumanSession, verifyWriteHumanSession } = await import("./writehuman-session.server");
    const encrypted = encryptWriteHumanSession(data.session);
    const verified = await verifyWriteHumanSession(data.session);
    if (!verified.ok) throw new Error(`Session not saved. ${verified.message}`);
    const { error } = await vault.from("tool_authorized_sessions").upsert({
      tool_slug: toolSlug,
      encrypted_payload: encrypted,
      session_format: "writehuman_session_json_v1",
      status: "stored",
      updated_by: context.userId,
      updated_at: new Date().toISOString(),
      rotated_at: new Date().toISOString(),
    }, { onConflict: "tool_slug" });
    if (error) throw new Error("Could not save the WriteHuman session.");
    return { ok: true, message: "WriteHuman login verified and saved." };
  });

export const verifyStoredWriteHumanSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const vault = await getVault(context);
    const { data, error } = await vault.from("tool_authorized_sessions").select("encrypted_payload, status")
      .eq("tool_slug", toolSlug).maybeSingle();
    if (error) throw new Error("Could not read the saved WriteHuman session.");
    if (data?.status !== "stored" || !data.encrypted_payload) return { ok: false, message: "No WriteHuman session is saved." };
    const { decryptWriteHumanSession, verifyWriteHumanSession } = await import("./writehuman-session.server");
    let plain: string;
    try {
      plain = decryptWriteHumanSession(data.encrypted_payload);
    } catch {
      return { ok: false, message: "The saved session could not be read. Save a fresh session." };
    }
    const result = await verifyWriteHumanSession(plain);
    return result.ok ? { ok: true, message: "WriteHuman login is valid." } : { ok: false, message: result.message };
  });

export const removeWriteHumanSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const vault = await getVault(context);
    const { error } = await vault.from("tool_authorized_sessions").delete().eq("tool_slug", toolSlug);
    if (error) throw new Error("Could not remove the saved WriteHuman session.");
    return { ok: true };
  });
