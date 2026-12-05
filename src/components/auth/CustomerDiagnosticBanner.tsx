import { useEffect, useState } from "react";
import {
  CUSTOMER_DIAGNOSTIC_KEY,
  customerDiagnostic,
  diagnosticSupabase,
} from "@/integrations/supabase/client";
import { endCustomerDiagnostic } from "@/lib/customer-diagnostics.functions";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function CustomerDiagnosticBanner() {
  const [session, setSession] = useState<ReturnType<typeof customerDiagnostic>>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!/^\/admin(?:\/|$)/.test(window.location.pathname)) setSession(customerDiagnostic());
  }, []);
  async function finish() {
    if (!session || busy) return;
    setBusy(true);
    try {
      await endCustomerDiagnostic();
    } catch {
      const { data } = await diagnosticSupabase().auth.getSession();
      if (data.session && Date.parse(session.expiresAt) > Date.now()) {
        toast.error("Could not end the diagnostic session. Please try again.");
        setBusy(false);
        return;
      }
    }
    try {
      await diagnosticSupabase().auth.signOut({ scope: "local" });
    } catch {
      /* Clear only the diagnostic session below. */
    }
    window.sessionStorage.removeItem(CUSTOMER_DIAGNOSTIC_KEY);
    window.sessionStorage.removeItem("trst-customer-diagnostic-auth-v1");
    window.location.assign(`/admin/customers/${encodeURIComponent(session.customerId)}`);
  }
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(
      () => {
        void finish();
      },
      Math.max(0, Date.parse(session.expiresAt) - Date.now() - 1000),
    );
    return () => window.clearTimeout(timer);
  }, [session]);
  if (!session) return null;
  return (
    <aside
      role="status"
      className="sticky top-0 z-[100] flex flex-wrap items-center justify-between gap-2 border-b border-amber-500 bg-amber-100 px-4 py-3 text-sm text-amber-950"
    >
      <div>
        <strong>Diagnosing {session.email}</strong>
        <div className="text-xs">
          Ends after 15 minutes. ChatGPT is view-only. Other account actions affect this customer.
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => {
          void finish();
        }}
      >
        {busy ? "Returning…" : "Return to Admin"}
      </Button>
    </aside>
  );
}
