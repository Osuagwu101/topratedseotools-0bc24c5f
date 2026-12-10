/**
 * Called by the QuillBot server when QuillBot itself ends the shared login
 * (its account check answers 720 after a token renewal). The caller must present
 * the service-role key; the alert is sent only if the database already records
 * the sign-out, at most once until Admin saves a fresh login.
 */
import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "crypto";

const ALERT_KEY = "quillbot_signed_out:account_1";

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const Route = createFileRoute("/api/public/hooks/quillbot-signed-out")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
        const provided = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        if (!key || !provided || !safeEqual(provided, key)) return reply(401, { ok: false });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as any;
        const { data: account } = await db.from("quillbot_provider_accounts").select("status").eq("account_key", "account_1").maybeSingle();
        if (account?.status !== "signed_out_by_quillbot") return reply(200, { ok: true, sent: 0, reason: "not_signed_out" });
        const { data: open } = await db.from("admin_alert_log").select("id").eq("alert_key", ALERT_KEY).is("resolved_at", null).maybeSingle();
        if (open) return reply(200, { ok: true, sent: 0, reason: "already_alerted" });
        const { data: settings } = await db.from("site_settings").select("alert_emails_enabled, alert_email_recipients").eq("id", true).maybeSingle();
        const recipients: string[] = settings?.alert_emails_enabled ? (settings.alert_email_recipients ?? []) : [];
        const title = "QuillBot signed out the shared login";
        const siteUrl = (process.env.APP_URL ?? process.env.SITE_URL ?? "https://topratedseotools.com").replace(/\/$/, "");
        const { queueEmail } = await import("@/lib/email/queue");
        for (const recipient of recipients) {
          await queueEmail(db, {
            eventKey: `admin_alert:${ALERT_KEY}:${new Date().toISOString().slice(0, 13)}:${recipient}`,
            templateKey: "admin_alert",
            recipient,
            payload: {
              subject: `Access Alert: ${title}`,
              title,
              body: "QuillBot ended the session for Account 1 after renewing its sign-in, so writers cannot open QuillBot OneClick. Save a fresh QuillBot login in Admin → Tools → QuillBot.",
              level: "critical",
              tool_slug: "quillbot",
              account_label: "Account 1",
              account_line: " (Account 1)",
              affected_customers: null,
              admin_link: `${siteUrl}/admin/tools/quillbot`,
              raised_at: new Date().toISOString(),
            },
          }).catch(() => undefined);
        }
        await db.from("admin_alert_log").insert({ alert_key: ALERT_KEY, alert_type: "quillbot_signed_out", subject: `Access Alert: ${title}`, recipient: recipients[0] ?? "admin-page-only" });
        return reply(200, { ok: true, sent: recipients.length });
      },
    },
  },
});
