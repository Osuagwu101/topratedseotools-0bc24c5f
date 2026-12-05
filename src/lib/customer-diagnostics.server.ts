import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const DIAGNOSTIC_MINUTES = 15;
export type CustomerDiagnosticSession = {
  id: string;
  admin_id: string;
  customer_id: string;
  auth_session_id: string;
  expires_at: string;
  ended_at: string | null;
};

export async function assertDiagnosticActive(row: CustomerDiagnosticSession, userId: string) {
  if (row.customer_id !== userId || row.ended_at || Date.parse(row.expires_at) <= Date.now()) {
    throw new Error("Diagnostic session ended. Return to Admin and start again.");
  }
  const { data, error } = await supabaseAdmin.rpc("has_role", {
    _user_id: row.admin_id,
    _role: "admin",
  });
  const { data: admin, error: profileError } = await (supabaseAdmin as any)
    .from("profiles")
    .select("account_status")
    .eq("id", row.admin_id)
    .maybeSingle();
  if (error || !data || profileError || !admin || admin.account_status === "suspended") {
    throw new Error("Diagnostic administrator is no longer authorised.");
  }
  const { data: customer, error: customerError } = await (supabaseAdmin as any)
    .from("profiles")
    .select("account_status")
    .eq("id", userId)
    .maybeSingle();
  if (customerError || !customer || customer.account_status === "suspended")
    throw new Error("Customer account is not active.");
  return row;
}

// The session id comes from verified Supabase JWT claims, never a browser flag.
export async function diagnosticForAuthSession(authSessionId: unknown, userId: string) {
  if (typeof authSessionId !== "string") return null;
  const { data, error } = await (supabaseAdmin as any)
    .from("customer_diagnostic_sessions")
    .select("*")
    .eq("auth_session_id", authSessionId)
    .maybeSingle();
  if (error) throw new Error("Could not verify diagnostic session.");
  return data ? assertDiagnosticActive(data, userId) : null;
}

export async function diagnosticForProxy(id: string, userId: string) {
  const { data, error } = await (supabaseAdmin as any)
    .from("customer_diagnostic_sessions")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) throw new Error("Diagnostic session unavailable.");
  return assertDiagnosticActive(data, userId);
}
