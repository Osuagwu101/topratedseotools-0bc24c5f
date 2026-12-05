import assert from "node:assert/strict";
import { mock } from "bun:test";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  CUSTOMER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
let callerAdmin = true,
  targetAdmin = false,
  suspended = false,
  auditFails = false,
  tableFails = false;
let grants = 0,
  revoked = 0;
const rows: any[] = [],
  audits: any[] = [];
const token =
  "h." +
  Buffer.from(
    JSON.stringify({ session_id: "session", exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString("base64url") +
  ".s";
const admin: any = {
  rpc: async (_: string, p: any) => ({
    data: p._user_id === ADMIN ? callerAdmin : targetAdmin,
    error: null,
  }),
  from(table: string) {
    let value: any,
      filters: any = {};
    const result = () => {
      if (table === "profiles")
        return {
          data: {
            email: "customer@example.com",
            account_status: suspended ? "suspended" : "active",
          },
          error: null,
        };
      if (table === "admin_accounts") return { data: null, error: null };
      if (table === "customer_admin_audit") {
        if (!auditFails) audits.push(value);
        return { data: null, error: auditFails ? { message: "audit failed" } : null };
      }
      if (table === "customer_diagnostic_sessions") {
        if (tableFails) return { data: null, error: { message: "db failed" } };
        if (value?.admin_id) {
          const row = { id: "diagnostic" + rows.length, ended_at: null, ...value };
          rows.push(row);
          return { data: row, error: null };
        }
        const row = rows.find((r) => Object.entries(filters).every(([k, v]) => r[k] === v));
        if (row && value) Object.assign(row, value);
        return { data: row ?? null, error: null };
      }
      return { data: null, error: null };
    };
    const q: any = {
      select() {
        return q;
      },
      eq(k: string, v: any) {
        filters[k] = v;
        return q;
      },
      is(k: string, v: any) {
        filters[k] = v;
        return q;
      },
      insert(v: any) {
        value = v;
        return q;
      },
      update(v: any) {
        value = v;
        return q;
      },
      maybeSingle: async () => result(),
      single: async () => result(),
      then(fn: any) {
        return Promise.resolve(result()).then(fn);
      },
    };
    return q;
  },
  auth: {
    admin: {
      getUserById: async () => ({
        data: {
          user: {
            id: CUSTOMER,
            email: "customer@example.com",
            email_confirmed_at: "today",
            user_metadata: {},
          },
        },
        error: null,
      }),
      generateLink: async () => {
        grants++;
        return {
          data: { user: { id: CUSTOMER }, properties: { hashed_token: "opaque" } },
          error: null,
        };
      },
      signOut: async () => {
        revoked++;
        return { error: null };
      },
    },
  },
};
mock.module("../src/integrations/supabase/client.server", () => ({ supabaseAdmin: admin }));
mock.module("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: (fn: any) => fn };
    return b;
  },
}));
mock.module("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://example.com", { headers: { authorization: "Bearer " + token } }),
}));
mock.module("../src/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
mock.module("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      verifyOtp: async () => ({
        data: {
          session: { access_token: token, refresh_token: "refresh" },
          user: { id: CUSTOMER },
        },
        error: null,
      }),
    },
  }),
}));
const { adminStartCustomerDiagnostic: start, endCustomerDiagnostic: end } =
  await import("../src/lib/customer-diagnostics.functions");
const { diagnosticForAuthSession, assertDiagnosticActive } =
  await import("../src/lib/customer-diagnostics.server");
const invoke = () =>
  (start as any)({
    data: { userId: CUSTOMER },
    context: { userId: ADMIN, diagnosticSession: null },
  });
callerAdmin = false;
await assert.rejects(invoke, /Only Admin/);
assert.equal(grants, 0);
callerAdmin = true;
targetAdmin = true;
await assert.rejects(invoke, /cannot be impersonated/);
assert.equal(grants, 0);
targetAdmin = false;
suspended = true;
await assert.rejects(invoke, /active, confirmed/);
assert.equal(grants, 0);
suspended = false;
const session = await invoke();
assert.equal(session.customerId, CUSTOMER);
assert.equal(rows.length, 1);
assert.equal(audits[0].action, "customer_diagnostic_started");
assert.ok(Date.parse(session.expiresAt) <= Date.now() + 15 * 60_000);
assert.equal(JSON.stringify(audits).includes(token), false);
assert.equal(JSON.stringify(audits).includes("refresh"), false);
const row = rows[0];
assert.equal((await diagnosticForAuthSession("session", CUSTOMER))?.id, "diagnostic0");
await assert.rejects(
  () => assertDiagnosticActive({ ...row, customer_id: ADMIN }, CUSTOMER),
  /ended/,
);
await assert.rejects(
  () => assertDiagnosticActive({ ...row, expires_at: new Date(0).toISOString() }, CUSTOMER),
  /ended/,
);
await assert.rejects(
  () => assertDiagnosticActive({ ...row, ended_at: "today" }, CUSTOMER),
  /ended/,
);
callerAdmin = false;
await assert.rejects(() => assertDiagnosticActive(row, CUSTOMER), /no longer authorised/);
callerAdmin = true;
tableFails = true;
await assert.rejects(() => diagnosticForAuthSession("session", CUSTOMER), /Could not verify/);
tableFails = false;
auditFails = true;
await assert.rejects(invoke, /record diagnostic audit/);
assert.equal(revoked, 1);
auditFails = false;
await (end as any)({ context: { userId: CUSTOMER, diagnosticSession: row } });
assert.ok(row.ended_at);
assert.equal(revoked, 2);
await assert.rejects(() => diagnosticForAuthSession("session", CUSTOMER), /ended/);
console.log("customer diagnostic admin permission, isolation, audit, expiry, revocation: passed");
