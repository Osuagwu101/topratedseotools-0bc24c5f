import { useState } from "react";
import { LogIn } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { adminStartCustomerDiagnostic } from "@/lib/customer-diagnostics.functions";
import { CUSTOMER_DIAGNOSTIC_KEY, diagnosticSupabase } from "@/integrations/supabase/client";

export function CustomerDiagnosticButton({ userId }: { userId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const result = await adminStartCustomerDiagnostic({ data: { userId } });
          const { error } = await diagnosticSupabase().auth.setSession({
            access_token: result.access_token,
            refresh_token: result.refresh_token,
          });
          if (error) throw new Error("Could not open diagnostic login.");
          window.sessionStorage.setItem(
            CUSTOMER_DIAGNOSTIC_KEY,
            JSON.stringify({
              id: result.id,
              customerId: result.customerId,
              email: result.email,
              expiresAt: result.expiresAt,
            }),
          );
          window.location.assign("/dashboard");
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Could not open customer account.");
          setBusy(false);
        }
      }}
    >
      <LogIn className="mr-1 h-3.5 w-3.5" />
      {busy ? "Opening customer…" : "Log in as customer"}
    </Button>
  );
}
