import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { quillBotProxyPublicOrigin } from "@/lib/quillbot-app-launch.server";

async function giveawayDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // Giveaway tables are service-only and are not in the generated client schema.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return supabaseAdmin as any;
}

export const getQuillBotGiveaway = createServerFn({ method: "GET" }).handler(async () => {
  const db = await giveawayDb();
  const { data, error } = await db.from("quillbot_giveaway").select("starts_at,claimed_count").eq("id", true).maybeSingle();
  const now = Date.now();
  const starts = data?.starts_at ? Date.parse(data.starts_at) : NaN;
  const ends = starts + 24 * 60 * 60 * 1000;
  const remaining = error || !data ? 0 : Math.max(0, 10 - Number(data.claimed_count));
  return { open: remaining > 0 && starts <= now && now < ends, remaining, endsAt: Number.isFinite(ends) ? ends : null };
});

export const getMyQuillBotGiveaway = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await giveawayDb();
    const { data, error } = await db.from("quillbot_giveaway_claims")
      .select("expires_at, tool_access_grants(status)")
      .eq("user_id", context.userId).maybeSingle();
    if (error) throw new Error("Could not load your giveaway claim.");
    return {
      claimed: !!data,
      expiresAt: data?.tool_access_grants?.status === "active" ? String(data.expires_at) : null,
    };
  });

export const claimQuillBotGiveaway = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (!quillBotProxyPublicOrigin()) throw new Error("QuillBot is temporarily unavailable.");
    const db = await giveawayDb();
    const { data, error } = await db.rpc("claim_quillbot_giveaway", { p_user_id: context.userId }).single();
    if (error || !data) throw new Error("Could not confirm your claim. Please try again.");
    return { result: String(data.result), expiresAt: data.access_expires_at ? String(data.access_expires_at) : null };
  });
