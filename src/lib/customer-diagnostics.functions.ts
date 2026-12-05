import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const adminStartCustomerDiagnostic = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ userId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin: admin } = await import("@/integrations/supabase/client.server");
    const { DIAGNOSTIC_MINUTES } = await import("./customer-diagnostics.server");
    const { data: isAdmin, error: roleError } = await admin.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (roleError || !isAdmin || context.diagnosticSession)
      throw new Error("Only Admin can log in as a customer.");
    const { data: targetAdmin, error: targetRoleError } = await admin.rpc("has_role", {
      _user_id: data.userId,
      _role: "admin",
    });
    const { data: adminAccount, error: adminAccountError } = await (admin as any)
      .from("admin_accounts")
      .select("user_id")
      .eq("user_id", data.userId)
      .maybeSingle();
    if (
      targetRoleError ||
      adminAccountError ||
      targetAdmin ||
      adminAccount ||
      data.userId === context.userId
    ) {
      throw new Error("Administrator accounts cannot be impersonated.");
    }
    const { data: profile, error: profileError } = await (admin as any)
      .from("profiles")
      .select("email, account_status")
      .eq("id", data.userId)
      .maybeSingle();
    const { data: authUser, error: userError } = await admin.auth.admin.getUserById(data.userId);
    if (
      profileError ||
      userError ||
      !profile?.email ||
      !authUser.user ||
      authUser.user.email !== profile.email
    )
      throw new Error("Customer account not found.");
    if (
      profile.account_status === "suspended" ||
      !authUser.user.email_confirmed_at ||
      authUser.user.user_metadata?.must_change_password
    ) {
      throw new Error(
        "The customer must have an active, confirmed account with password setup completed.",
      );
    }
    // generateLink does not send an email or change the customer's password.
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: profile.email,
    });
    if (linkError || link.user.id !== data.userId || !link.properties?.hashed_token)
      throw new Error("Could not create diagnostic login.");
    const { createClient } = await import("@supabase/supabase-js");
    const auth = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: login, error: loginError } = await auth.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.properties.hashed_token,
    });
    if (loginError || !login.session || login.user?.id !== data.userId)
      throw new Error("Could not open diagnostic login.");
    const token = login.session.access_token;
    try {
      const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
      const expiresAt = new Date(
        Math.min(Date.now() + DIAGNOSTIC_MINUTES * 60_000, claims.exp * 1000),
      ).toISOString();
      const { data: diagnostic, error } = await (admin as any)
        .from("customer_diagnostic_sessions")
        .insert({
          admin_id: context.userId,
          customer_id: data.userId,
          auth_session_id: claims.session_id,
          expires_at: expiresAt,
        })
        .select("id")
        .single();
      if (error || !diagnostic) throw new Error("Could not record diagnostic session.");
      const { error: auditError } = await admin.from("customer_admin_audit").insert({
        customer_id: data.userId,
        admin_id: context.userId,
        action: "customer_diagnostic_started",
        details: { diagnostic_session_id: diagnostic.id, expires_at: expiresAt },
      });
      if (auditError) {
        await (admin as any)
          .from("customer_diagnostic_sessions")
          .update({ ended_at: new Date().toISOString() })
          .eq("id", diagnostic.id);
        throw new Error("Could not record diagnostic audit.");
      }
      return {
        id: diagnostic.id,
        customerId: data.userId,
        email: profile.email,
        expiresAt,
        access_token: token,
        refresh_token: login.session.refresh_token,
      };
    } catch (error) {
      await admin.auth.admin.signOut(token, "local");
      throw error;
    }
  });

export const endCustomerDiagnostic = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (!context.diagnosticSession) throw new Error("No diagnostic session is active.");
    const { supabaseAdmin: admin } = await import("@/integrations/supabase/client.server");
    const row = context.diagnosticSession;
    const { error } = await (admin as any)
      .from("customer_diagnostic_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("id", row.id)
      .is("ended_at", null);
    if (error) throw new Error("Could not end diagnostic session. Try again.");
    await (admin as any)
      .from("chatgpt_proxy_sessions")
      .update({ status: "revoked" })
      .eq("diagnostic_session_id", row.id);
    await admin
      .from("customer_admin_audit")
      .insert({
        customer_id: row.customer_id,
        admin_id: row.admin_id,
        action: "customer_diagnostic_ended",
        details: { diagnostic_session_id: row.id },
      });
    const token = getRequest().headers.get("authorization")?.slice(7);
    if (token) await admin.auth.admin.signOut(token, "local");
    return { ok: true };
  });
