import assert from "node:assert/strict";
import { mock } from "bun:test";
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
}
const persistent = storage(),
  tab = storage();
const location = { hostname: "topratedseotools.com", pathname: "/admin/customers/customer" };
(globalThis as any).window = { location, sessionStorage: tab };
const clients: any[] = [];
mock.module("../src/integrations/supabase/previewAuthStorage", () => ({
  brokeredPreviewStorage: () => persistent,
}));
mock.module("@supabase/supabase-js", () => ({
  createClient: (_: any, __: any, options: any) => {
    const calls: any[] = [];
    const client = {
      options,
      calls,
      auth: {
        getSession: () => options.auth.storageKey ?? "customer",
        signOut: async (v: any) => {
          calls.push(v);
          return { error: null };
        },
        updateUser: async () => ({ data: { user: { id: "changed" } }, error: null }),
      },
    };
    clients.push(client);
    return client;
  },
}));
const { supabase, customerDiagnostic, CUSTOMER_DIAGNOSTIC_KEY } =
  await import("../src/integrations/supabase/client");
assert.equal(supabase.auth.getSession(), "trst-admin-auth-v1");
location.pathname = "/dashboard";
assert.equal(supabase.auth.getSession(), "customer");
tab.setItem(
  CUSTOMER_DIAGNOSTIC_KEY,
  JSON.stringify({
    id: "diagnostic",
    customerId: "writer",
    email: "writer@example.com",
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
  }),
);
assert.equal(customerDiagnostic()?.customerId, "writer");
assert.equal(supabase.auth.getSession(), "trst-customer-diagnostic-auth-v1");
const support = clients[2];
assert.equal(support.options.auth.storage, tab);
assert.equal(support.options.auth.autoRefreshToken, false);
assert.equal(support.options.auth.detectSessionInUrl, false);
await supabase.auth.signOut({ scope: "global" });
assert.deepEqual(support.calls, [{ scope: "local" }]);
assert.match(
  (await supabase.auth.updateUser({ password: "should-not-change" })).error!.message,
  /cannot be changed/,
);
location.pathname = "/admin/customers/customer";
assert.equal(supabase.auth.getSession(), "trst-admin-auth-v1");
assert.equal(clients.length, 3);
tab.removeItem(CUSTOMER_DIAGNOSTIC_KEY);
location.pathname = "/dashboard";
assert.equal(supabase.auth.getSession(), "customer");
console.log(
  "diagnostic storage: Admin/customer isolation, tab-only auth, local logout and credential protection passed",
);
