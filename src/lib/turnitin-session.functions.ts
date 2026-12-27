/*
 * Admin-only Originality Reports authorised-session management for Turnitin.
 * Session values are never returned after storage.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { TURNITIN_PROVIDERS } from "@/lib/turnitin-check-type";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logAdminActivity } from "@/lib/admin-audit.server";
import { turnsDetectLoginAction } from "@/lib/turnsdetect-login-window.server";
import {
  encryptOriginalitySession,
  normaliseOriginalitySession,
  parseOriginalitySession,
} from "@/lib/turnitin-originality-session.server";
import {
  testStoredOriginalitySession,
  validateOriginalitySessionState,
} from "@/lib/turnitin-originality.server";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function assertSuperAdmin(ctx: { supabase: any; userId: string }) {
  const admin = await assertAdmin(ctx);
  const { data, error } = await ctx.supabase.rpc("is_super_admin", {
    _user_id: ctx.userId,
  });
  if (error) throw new Error(error.message);
  if (!data) {
    throw new Error(
      "Only a Super Admin can manage upstream Turnitin sessions.",
    );
  }
  return admin;
}

export const adminGetTurnitinOriginalitySessionStatus = createServerFn({
  method: "GET",
})
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const { data: row, error } = await admin
      .from("turnitin_originality_authorized_session")
      .select("id, status, session_format, updated_at")
      .eq("id", "primary")
      .maybeSingle();
    if (error) throw new Error(error.message);

    const { data: isSuper, error: superError } = await context.supabase.rpc(
      "is_super_admin",
      { _user_id: context.userId },
    );
    if (superError) throw new Error(superError.message);

    return {
      configured: row?.status === "stored",
      status: row?.status ?? "not_configured",
      session_format: row?.session_format ?? "originality_cookie_json",
      updated_at: row?.updated_at ?? null,
      can_manage: !!isSuper,
    };
  });

const saveInput = z.object({
  session_data: z.string().min(2).max(200000),
});

export const adminSaveTurnitinOriginalitySession = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => saveInput.parse(input))
  .handler(async ({ data, context }) => {
    const admin = await assertSuperAdmin(context);

    const normalised = normaliseOriginalitySession(data.session_data);
    const parsed = parseOriginalitySession(normalised);

    // Validate from the application server before storing. This proves the
    // direct no-browser-engine path can reach the authenticated dashboard.
    const validated = await validateOriginalitySessionState(parsed);
    const encrypted = encryptOriginalitySession(
      JSON.stringify(validated.sessionState),
    );
    const now = new Date().toISOString();

    const { error } = await admin
      .from("turnitin_originality_authorized_session")
      .upsert(
        {
          id: "primary",
          encrypted_payload: encrypted,
          session_format: "originality_cookie_json",
          status: "stored",
          updated_by: context.userId,
          updated_at: now,
        },
        { onConflict: "id" },
      );
    if (error) throw new Error(error.message);

    await logAdminActivity(context, {
      action: "turnitin.originality_session_replace",
      area: "tools",
      target_type: "tool_authorized_session",
      target_id: "turnitin",
      details:
        "Originality Reports authorised session validated and replaced; secret values were not logged.",
    });

    return {
      ok: true,
      status: "stored",
      updated_at: now,
      available_slots: validated.availableSlots,
    };
  });

export const adminTestTurnitinOriginalitySession = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const result = await testStoredOriginalitySession(admin);
    return {
      ok: true,
      available_slots: result.availableSlots,
    };
  });

export const adminRevokeTurnitinOriginalitySession = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertSuperAdmin(context);
    const now = new Date().toISOString();
    const { data: row, error } = await admin
      .from("turnitin_originality_authorized_session")
      .update({
        status: "revoked",
        updated_by: context.userId,
        updated_at: now,
      })
      .eq("id", "primary")
      .select("id")
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!row) throw new Error("No stored Originality Reports session was found.");

    await logAdminActivity(context, {
      action: "turnitin.originality_session_revoke",
      area: "tools",
      target_type: "tool_authorized_session",
      target_id: "turnitin",
      details:
        "Originality Reports authorised session revoked; secret values were not logged.",
    });

    return { ok: true, status: "revoked", updated_at: now };
  });

export const adminTestTurnsDetectSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { testTurnsDetectBrowserSession } = await import("@/lib/turnsdetect-browser-session.server");
    return testTurnsDetectBrowserSession();
  });

export const adminInteractWithTurnsDetectLogin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof turnsDetectLoginAction>) => turnsDetectLoginAction.parse(input))
  .handler(async ({ context, data }) => {
    await assertSuperAdmin(context);
    const { useTurnsDetectLoginWindow } = await import("@/lib/turnsdetect-login-window.server");
    return useTurnsDetectLoginWindow(data);
  });

const turnsDetectVault = "turnitin_turnsdetect_authorized_session";

export const adminGetTurnsDetectTokenStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const { data, error } = await admin.from(turnsDetectVault).select("updated_at").eq("id", "primary").maybeSingle();
    if (error) throw new Error("Could not load the TurnsDetect session status.");
    return { stored: !!data, updatedAt: data?.updated_at as string | undefined };
  });

export const adminSaveTurnsDetectToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { token: string }) => z.object({ token: z.string().min(16).max(4100) }).parse(input))
  .handler(async ({ context, data }) => {
    const admin = await assertSuperAdmin(context);
    const { normalizeTurnsDetectSession, verifyTurnsDetectSession, encryptTurnsDetectSession } =
      await import("@/lib/turnsdetect-token-session.server");
    const token = normalizeTurnsDetectSession(data.token);
    const result = await verifyTurnsDetectSession(token);
    const { error } = await admin.from(turnsDetectVault).upsert({
      id: "primary",
      encrypted_payload: encryptTurnsDetectSession(token),
      updated_at: new Date().toISOString(),
      updated_by: context.userId,
    }, { onConflict: "id" });
    if (error) throw new Error("Could not save the TurnsDetect session.");
    await logAdminActivity(context, {
      action: "turnitin.turnsdetect_session_replace", area: "tools",
      target_type: "tool_authorized_session", target_id: "turnitin",
      details: "TurnsDetect session verified and replaced.",
    });
    return result;
  });

export const adminTestTurnsDetectToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const { data, error } = await admin.from(turnsDetectVault).select("encrypted_payload").eq("id", "primary").maybeSingle();
    if (error) throw new Error("Could not load the TurnsDetect session.");
    if (!data) throw new Error("Save a TurnsDetect session first.");
    const { decryptTurnsDetectSession, verifyTurnsDetectSession } =
      await import("@/lib/turnsdetect-token-session.server");
    return verifyTurnsDetectSession(decryptTurnsDetectSession(data.encrypted_payload));
  });

export const adminRevokeTurnsDetectToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertSuperAdmin(context);
    const { error } = await admin.from(turnsDetectVault).delete().eq("id", "primary");
    if (error) throw new Error("Could not remove the saved TurnsDetect session.");
    await logAdminActivity(context, {
      action: "turnitin.turnsdetect_session_revoke", area: "tools",
      target_type: "tool_authorized_session", target_id: "turnitin",
      details: "Saved TurnsDetect session removed.",
    });
    return { ok: true };
  });

const turnitinProviderInput = z.object({ provider: z.enum(TURNITIN_PROVIDERS) });

export const adminGetTurnitinRouting = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const { data, error } = await admin.from("turnitin_routing_settings")
      .select("provider").eq("id", "primary").single();
    if (error) throw new Error("Could not load Turnitin routing.");
    const { turnsDetectReadyForCustomerChecks } = await import("@/lib/turnsdetect-jobs.server");
    const { turnsDetectApiConfigured } = await import("@/lib/turnsdetect-api.server");
    return {
      provider: turnitinProviderInput.parse(data).provider,
      turnsDetectReady: turnsDetectReadyForCustomerChecks(),
      turnsDetectApiConfigured: turnsDetectApiConfigured(),
    };
  });

export const adminGetTurnitinUpstreamBalances = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context);
    const { readTurnsDetectBalance } = await import("@/lib/turnsdetect-jobs.server");
    const { testTurnsDetectApiConnection, turnsDetectApiConfigured } = await import("@/lib/turnsdetect-api.server");
    const [originality, turnsDetect, turnsDetectApi] = await Promise.allSettled([
      testStoredOriginalitySession(admin),
      readTurnsDetectBalance(admin),
      turnsDetectApiConfigured() ? testTurnsDetectApiConnection() : null,
    ]);
    return {
      turnsDetectApi: turnsDetectApi.status === "fulfilled"
        ? turnsDetectApi.value
        : { error: turnsDetectApi.reason instanceof Error ? turnsDetectApi.reason.message : "Connection failed." },
      originalityChecks: originality.status === "fulfilled" ? originality.value.availableSlots : null,
      turnsDetectAiSimilarity: turnsDetect.status === "fulfilled" ? turnsDetect.value.aiPlagCredits : null,
      turnsDetectSimilarity: turnsDetect.status === "fulfilled" ? turnsDetect.value.similarityCredits : null,
    };
  });

export const adminSetTurnitinRouting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.input<typeof turnitinProviderInput>) => turnitinProviderInput.parse(input))
  .handler(async ({ context, data }) => {
    const admin = await assertSuperAdmin(context);
    if (data.provider === "turnsdetect_api") {
      const { testTurnsDetectApiConnection } = await import("@/lib/turnsdetect-api.server");
      await testTurnsDetectApiConnection();
    }
    if (data.provider === "turnsdetect") {
      const { checkTurnsDetectBalance, turnsDetectReadyForCustomerChecks } = await import("@/lib/turnsdetect-jobs.server");
      if (!turnsDetectReadyForCustomerChecks()) throw new Error("TurnsDetect customer routing is not ready.");
      const balance = await checkTurnsDetectBalance(admin);
      if (balance.aiPlagCredits <= 0 && (balance.similarityCredits ?? 0) <= 0) {
        throw new Error("The TurnsDetect account needs an upstream check credit.");
      }
    }
    const { error } = await admin.from("turnitin_routing_settings").upsert({
      id: "primary", provider: data.provider,
      updated_at: new Date().toISOString(), updated_by: context.userId,
    }, { onConflict: "id" });
    if (error) throw new Error("Could not save Turnitin routing.");
    await logAdminActivity(context, {
      action: "turnitin.routing_changed", area: "tools",
      target_type: "tool_authorized_session", target_id: "turnitin",
      details: `New checks will use ${data.provider}.`,
    });
    return data;
  });
