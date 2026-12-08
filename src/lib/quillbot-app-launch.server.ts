import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { createQuillBotLaunchService } from "@/lib/quillbot-launch.server";
import { quillBotRepository } from "@/lib/quillbot-repository.server";

const TOOL_SLUG = "quillbot";
export const QUILLBOT_WORKSPACE_ORIGIN = "https://quillbot.topratedseotools.com";

export function quillBotWorkspaceAccess() {
  const repo = quillBotRepository(supabaseAdmin);
  repo.enabled = async () => {
    const { data, error } = await supabaseAdmin
      .from("tool_settings")
      .select("enabled, one_click_auth_enabled")
      .eq("tool_slug", TOOL_SLUG)
      .maybeSingle();
    if (error) throw new Error("QuillBot access settings are temporarily unavailable.");
    return !!data && data.enabled !== false && data.one_click_auth_enabled === true;
  };
  return createQuillBotLaunchService(repo, Date.now, { workspace: true });
}

export async function createQuillBotWorkspaceLaunch(userId: string) {
  const { token, expiresAt } = await quillBotWorkspaceAccess().create(userId);
  const usage = await supabaseAdmin.from("tool_usage").insert({ tool_slug: TOOL_SLUG, user_id: userId });
  if (usage.error) console.error("Could not record QuillBot workspace launch.");
  return {
    launchUrl: `${QUILLBOT_WORKSPACE_ORIGIN}/__trst/quillbot-workspace?ticket=${token}`,
    proxyPublicOrigin: QUILLBOT_WORKSPACE_ORIGIN,
    handoffExpiresAt: expiresAt,
  };
}
