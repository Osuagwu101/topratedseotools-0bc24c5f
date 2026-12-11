import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const segmentId = "1380984f-946d-4515-bf19-a32999f443be";

export const getOfferEmailPreference = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.auth.getUser();
    if (error) throw new Error("Could not verify your account.");
    if (!data.user?.email || !data.user.email_confirmed_at) return "unverified" as const;
    const { resendOfferEmailPreference } = await import("@/lib/email/resend");
    return resendOfferEmailPreference(data.user.email, segmentId);
  });

export const updateOfferEmailPreference = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.enum(["subscribe", "unsubscribe"]).parse(input))
  .handler(async ({ context, data: preference }) => {
    const { data, error } = await context.supabase.auth.getUser();
    if (error) throw new Error("Could not verify your account.");
    if (!data.user?.email || !data.user.email_confirmed_at) return "unverified" as const;
    const { resendOfferEmailPreference } = await import("@/lib/email/resend");
    return resendOfferEmailPreference(data.user.email, segmentId, preference);
  });
