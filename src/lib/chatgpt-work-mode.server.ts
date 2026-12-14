import { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function readChatGptWorkModeEnabled(): Promise<boolean> {
  const { data, error } = await (supabaseAdmin as any)
    .from("chatgpt_work_mode_setting").select("enabled").eq("id", true).single();
  if (error) throw new Error("Could not read the ChatGPT Work Mode setting.");
  return data.enabled;
}
