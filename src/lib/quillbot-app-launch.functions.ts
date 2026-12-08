/* Authenticated entrypoint for the QuillBot OneClick workspace launch. */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { createQuillBotWorkspaceLaunch } from "@/lib/quillbot-app-launch.server";

export const startQuillBotWorkspaceLaunch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const launch = await createQuillBotWorkspaceLaunch(context.userId);
    return {
      ok: true,
      launch_url: launch.launchUrl,
      expires_at: launch.handoffExpiresAt,
      proxy_origin: launch.proxyPublicOrigin,
      provider: "quillbot_workspace" as const,
    };
  });
