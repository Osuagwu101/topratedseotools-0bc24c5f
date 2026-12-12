import { CustomerDiagnosticButton } from "@/components/admin/CustomerDiagnosticButton";
import {WritingWorkspaceControlsCard} from "@/components/admin/WritingWorkspaceControlsCard";
import {OneClickDeviceControlsCard} from "@/components/admin/OneClickDeviceControlsCard";
import {GrammarlyControlsCard} from "@/components/admin/GrammarlyControlsCard";
/**
 * Admin — single customer page. Shows details, assigned tools, active vs
 * expired subscriptions, online vs offline payments, admin notes, and audit
 * log. Admin can assign a new tool (offline payment), edit notes, or cancel
 * admin-assigned subscriptions without deleting payment history.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {ClaudeControlsCard} from "@/components/admin/ClaudeControlsCard";
import { ChatGptProjectGrantsCard } from "@/components/admin/ChatGptProjectGrantsCard";
import { AdminShell } from "@/components/admin/AdminShell";
import { AssignToolDialog } from "@/components/admin/AssignToolDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  adminCancelAssignedOrder,
  adminGetCustomerDetail,
  adminResetCustomerPassword,
  adminUpdateCustomerMeta,
} from "@/lib/customer-admin.functions";
import {
  adminChangeTurnitinSimilarityAccount,
  adminGetTurnitinSimilarityAccount,
  type SimilarityValidity,
} from "@/lib/turnitin-similarity.functions";
import { adminGetCustomerCommunicationHistory } from "@/lib/customer-communication.functions";
import {
  adminGetStealthWriterControls,
  adminResetStealthWriterDevices,
  adminUpdateStealthWriterControls,
} from "@/lib/stealthwriter-controls.functions";
import {
  adminGetChatGptControls,
  adminResetChatGptDevices,
  adminUpdateChatGptControls,
} from "@/lib/chatgpt-controls.functions";
import {
  adminGetTurnitinCreditControls,
  adminGrantTurnitinCredits,
} from "@/lib/turnitin-admin-credits.functions";
import {
  adminGetCustomerPostpaidCharges,
  adminGetCustomerTurnitinHistory,
  adminGetTurnitinPostpaidControls,
  adminSetTurnitinPostpaidStatus,
  adminUpdateTurnitinPostpaidRate,
} from "@/lib/turnitin-postpaid.functions";
import {
  adminGetTurnitinPostpaidLedger,
  adminRecordTurnitinPostpaidSettlement,
} from "@/lib/turnitin-postpaid-settlements.functions";
import { adminSetPostpaidBillingSettings } from "@/lib/turnitin-postpaid-billing.functions";
import { requireAdminOrRedirect } from "@/lib/admin-gate";
import {
  Wallet,
  XCircle,
  ShieldCheck,
  KeyRound,
  Mail,
  Coins,
  CalendarClock,
  PlusCircle,
  BadgeDollarSign,
  ReceiptText,
} from "lucide-react";
import { Link } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/customers/$userId")({
  ssr: false,
  head: () => ({ meta: [{ title: "Customer — Admin" }, { name: "robots", content: "noindex" }] }),
  beforeLoad: async () => { await requireAdminOrRedirect(); },
  component: CustomerPage,
});

function money(n: number) { return "₦" + Math.round(n).toLocaleString(); }

function CustomerPage() {
  const { userId } = Route.useParams();
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["admin-customer", userId],
    queryFn: () => adminGetCustomerDetail({ data: { userId } }),
  });

  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [primed, setPrimed] = useState(false);
  if (data && !primed) {
    setPhone(data.meta?.phone ?? "");
    setNotes(data.meta?.adminNotes ?? "");
    setPrimed(true);
  }

  const saveMeta = useMutation({
    mutationFn: () => adminUpdateCustomerMeta({ data: { userId, phone, notes } }),
    onSuccess: () => { toast.success("Customer details saved"); refetch(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancel = useMutation({
    mutationFn: (orderId: string) =>
      adminCancelAssignedOrder({ data: { orderId, reason: "Cancelled by admin" } }),
    onSuccess: () => {
      toast.success("Subscription cancelled");
      qc.invalidateQueries({ queryKey: ["admin-customer", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AdminShell>
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        {isLoading ? (
          <div className="rounded-2xl border bg-card p-10 text-center text-sm text-muted-foreground">
            Loading customer…
          </div>
        ) : error || !data ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            {(error as Error | null)?.message ?? "Customer not found"}
          </div>
        ) : (
          <>
            <header className="mb-6 flex flex-wrap items-center gap-3">
              <div className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-primary text-primary-foreground shadow-glow">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h1 className="truncate text-xl font-semibold">{data.profile.fullName ?? data.profile.email ?? "Customer"}</h1>
                <p className="text-xs text-muted-foreground">
                  {data.profile.email} · Registered {new Date(data.profile.registeredAt).toLocaleDateString()}
                </p>
              </div>
              <CustomerDiagnosticButton userId={userId} />
              <ResetPasswordButton userId={userId} />
              <AssignToolDialog userId={userId} onDone={() => refetch()} />
            </header>

            {/* Totals */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Total paid" value={money(data.totals.totalPaid)} />
              <StatCard label="Online (Paystack)" value={money(data.totals.onlinePaid)} />
              <StatCard label="Offline (manual)" value={money(data.totals.offlinePaid)} />
              <StatCard
                label="Active / expired"
                value={`${data.totals.activeSubscriptions} / ${data.totals.expiredSubscriptions}`}
              />
            </div>

            {/* Meta */}
            <div className="mt-6 rounded-2xl border bg-card p-4">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Customer details</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>Phone</Label>
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <div>
                  <Label>Last payment</Label>
                  <Input readOnly value={data.totals.lastPaymentAt ? new Date(data.totals.lastPaymentAt).toLocaleString() : "—"} />
                </div>
                <div className="sm:col-span-2">
                  <Label>Admin notes</Label>
                  <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </div>
              <div className="mt-3">
                <Button size="sm" onClick={() => saveMeta.mutate()} disabled={saveMeta.isPending}>
                  {saveMeta.isPending ? "Saving…" : "Save details"}
                </Button>
              </div>
            </div>

            <TurnitinPostpaidCard key={userId} userId={userId} />
            <CustomerTurnitinHistory key={`history-${userId}`} userId={userId} />
            <TurnitinCreditsCard userId={userId} />
            <TurnitinSimilarityCard key={userId} userId={userId} />
            <StealthWriterControlsCard userId={userId} />
            <ChatGptControlsCard userId={userId} />
            <ClaudeControlsCard userId={userId} />
            <GrammarlyControlsCard userId={userId} />
            <OneClickDeviceControlsCard userId={userId} />
            <WritingWorkspaceControlsCard userId={userId} />

            {/* Subscriptions */}
            <div className="mt-6 overflow-hidden rounded-2xl border bg-card">
              <div className="border-b p-3 text-sm font-semibold">Assigned tools & subscriptions</div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Tool</th>
                      <th className="px-3 py-2">Access</th>
                      <th className="px-3 py-2">Period</th>
                      <th className="px-3 py-2">Origin</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Expires</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.orders.map((o) => (
                      <tr key={o.id}>
                        <td className="px-3 py-2 font-medium">{o.toolSlug}</td>
                        <td className="px-3 py-2">{o.accessType ?? "—"}</td>
                        <td className="px-3 py-2">{o.billingPeriod ?? "—"}</td>
                        <td className="px-3 py-2">
                          <span className={o.origin === "offline"
                            ? "rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-warning"
                            : "rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-primary"}>
                            {o.origin}
                          </span>
                        </td>
                        <td className="px-3 py-2">{o.status}{o.fulfilmentStatus === "pending" ? " · fulfil pending" : ""}</td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          {o.expiresAt ? new Date(o.expiresAt).toLocaleDateString() : "—"}
                        </td>
                        <td className="px-3 py-2 text-right">{o.amount != null ? money(o.amount) : "—"}</td>
                        <td className="px-3 py-2 text-right">
                          {o.origin === "offline" && o.status === "approved" && (
                            <Button
                              size="sm" variant="ghost"
                              onClick={() => {
                                if (confirm("Cancel this admin-assigned subscription? Payment history will be kept.")) cancel.mutate(o.id);
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5 mr-1" /> Cancel
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {data.orders.length === 0 && (
                      <tr><td colSpan={8} className="px-3 py-6 text-center text-xs text-muted-foreground">No subscriptions yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Payments */}
            <div className="mt-6 overflow-hidden rounded-2xl border bg-card">
              <div className="flex items-center justify-between border-b p-3">
                <div className="text-sm font-semibold flex items-center gap-1.5"><Wallet className="h-4 w-4" /> Payment history</div>
                <div className="text-[11px] text-muted-foreground">Records are kept — corrections do not delete history.</div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Paid at</th>
                      <th className="px-3 py-2">Tool</th>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2">Method</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Reference</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {data.payments.map((p) => (
                      <tr key={p.id}>
                        <td className="px-3 py-2 text-xs">{p.paidAt ? new Date(p.paidAt).toLocaleString() : "—"}</td>
                        <td className="px-3 py-2">{p.toolSlug}</td>
                        <td className="px-3 py-2">
                          <span className={p.source === "offline"
                            ? "rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-warning"
                            : "rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-primary"}>
                            {p.source}
                          </span>
                        </td>
                        <td className="px-3 py-2">{p.paymentMethod ?? "—"}</td>
                        <td className="px-3 py-2">{p.paymentType}</td>
                        <td className="px-3 py-2">{p.status}</td>
                        <td className="px-3 py-2 text-xs">{p.referenceNote ?? "—"}</td>
                        <td className="px-3 py-2 text-right">{money(p.amount)}</td>
                      </tr>
                    ))}
                    {data.payments.length === 0 && (
                      <tr><td colSpan={8} className="px-3 py-6 text-center text-xs text-muted-foreground">No payments recorded.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Audit */}
            <div className="mt-6 rounded-2xl border bg-card p-4">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Admin audit log</h2>
              <ul className="mt-2 space-y-1.5 text-xs">
                {data.audit.map((a) => (
                  <li key={a.id} className="flex items-start gap-2">
                    <span className="text-muted-foreground min-w-32">{new Date(a.at).toLocaleString()}</span>
                    <span className="font-medium">{a.action}</span>
                    {a.details && <span className="text-muted-foreground truncate">{a.details}</span>}
                  </li>
                ))}
                {data.audit.length === 0 && <li className="text-xs text-muted-foreground">No admin activity yet.</li>}
              </ul>
            </div>

            {/* Communication history */}
            <CommunicationHistoryCard userId={userId} />
          </>
        )}
      </section>
    </AdminShell>
  );
}

function TurnitinPostpaidCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-turnitin-postpaid", userId],
    queryFn: () => adminGetTurnitinPostpaidControls({ data: { userId } }),
  });

  const ledger = useQuery({
    queryKey: ["admin-turnitin-postpaid-ledger", userId],
    queryFn: () => adminGetTurnitinPostpaidLedger({ data: { userId } }),
    enabled: data?.account.billingMode === "postpaid",
  });

  const [fileThreshold, setFileThreshold] = useState("");
  const [thresholdReason, setThresholdReason] = useState("");
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerPage, setLedgerPage] = useState(0);
  const [ledgerSize, setLedgerSize] = useState<10 | 25 | 50>(10);
  const ledgerHistory = useQuery({ queryKey: ["admin-customer-postpaid-charges", userId, ledgerPage, ledgerSize],
    queryFn: () => adminGetCustomerPostpaidCharges({ data: { userId, page: ledgerPage, pageSize: ledgerSize } }), enabled: ledgerOpen });
  const ledgerPages = Math.max(1, Math.ceil((ledgerHistory.data?.total ?? 0) / ledgerSize));
  useEffect(() => { if (ledgerHistory.data && ledgerPage >= ledgerPages) setLedgerPage(ledgerPages - 1); }, [ledgerHistory.data, ledgerPage, ledgerPages]);
  const [enableRate, setEnableRate] = useState(2300);
  const [statusReason, setStatusReason] = useState("");
  const [rateInput, setRateInput] = useState(2300);
  const [rateReason, setRateReason] = useState("");
  const [settlementAmount, setSettlementAmount] = useState(0);
  const [settlementMethod, setSettlementMethod] = useState<
    "bank_transfer" | "whatsapp" | "offline" | "other"
  >("bank_transfer");
  const [settlementNote, setSettlementNote] = useState("");

  useEffect(() => {
    if (!data) return;
    const current = data.account.postpaidRateNgn ?? 2300;
    setEnableRate(current);
    setRateInput(current);
  }, [data?.account.postpaidRateNgn, data?.account.billingMode]);

  useEffect(() => {
    const outstanding =
      ledger.data?.summary.outstandingNgn ?? data?.summary.outstandingNgn ?? 0;
    setSettlementAmount((current) => {
      if (outstanding <= 0) return 0;
      if (current <= 0 || current > outstanding) return outstanding;
      return current;
    });
  }, [ledger.data?.summary.outstandingNgn, data?.summary.outstandingNgn]);

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["admin-turnitin-postpaid", userId] }),
      qc.invalidateQueries({
        queryKey: ["admin-turnitin-postpaid-ledger", userId],
      }),
      qc.invalidateQueries({ queryKey: ["admin-customer-postpaid-charges", userId] }),
      qc.invalidateQueries({ queryKey: ["admin-customer", userId] }),
    ]);
  };

  const saveThreshold = async (reason: string) => {
    const threshold = Number(fileThreshold);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100000)
      throw new Error("Enter an allowed threshold from 1 to 100,000 files.");
    await adminSetPostpaidBillingSettings({ data: { userId, billingPeriod: "monthly", triggerMode: "files",
      fileThreshold: threshold, restrictionEnabled: true, dueDays: data?.billingSettings.dueDays ?? null,
      reminderEnabled: data?.billingSettings.reminderEnabled ?? true,
      reminderIntervalDays: data?.billingSettings.reminderIntervalDays ?? 3, reason } });
  };
  useEffect(() => {
    setFileThreshold(data?.billingSettings.fileThreshold == null ? "" : String(data.billingSettings.fileThreshold));
  }, [data?.billingSettings.fileThreshold]);
  const updateThreshold = useMutation({ mutationFn: () => saveThreshold(thresholdReason.trim()),
    onSuccess: async () => { toast.success("Postpaid threshold updated"); setThresholdReason(""); await refresh(); },
    onError: (e: Error) => toast.error(e.message) });
  const validThreshold = Number.isInteger(Number(fileThreshold)) && Number(fileThreshold) >= 1 && Number(fileThreshold) <= 100000;

  const changeStatus = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (enabled) await saveThreshold(statusReason.trim());
      return adminSetTurnitinPostpaidStatus({
        data: {
          userId,
          enabled,
          fileThreshold: enabled ? Number(fileThreshold) : undefined,
          rateNgn: enabled ? enableRate : null,
          reason: statusReason.trim(),
        },
      });
    },
    onSuccess: async (result) => {
      toast.success(
        result.billingMode === "postpaid"
          ? "Postpaid account enabled"
          : "Customer returned to Prepaid",
      );
      setStatusReason("");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateRate = useMutation({
    mutationFn: () =>
      adminUpdateTurnitinPostpaidRate({
        data: {
          userId,
          rateNgn: rateInput,
          reason: rateReason.trim(),
        },
      }),
    onSuccess: async (result) => {
      toast.success(`Postpaid rate updated to ${money(result.rateNgn)} per check`);
      setRateReason("");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const recordSettlement = useMutation({
    mutationFn: () =>
      adminRecordTurnitinPostpaidSettlement({
        data: {
          userId,
          amountNgn: settlementAmount,
          method: settlementMethod,
          note: settlementNote.trim(),
        },
      }),
    onSuccess: async (result) => {
      toast.success(`${money(result.amountNgn)} Postpaid settlement recorded`);
      setSettlementNote("");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const outstanding =
    ledger.data?.summary.outstandingNgn ?? data?.summary.outstandingNgn ?? 0;

  return (
    <div className="mt-6 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            <BadgeDollarSign className="h-4 w-4" />
            Turnitin billing account
          </h2>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
            Prepaid customers use credits. Postpaid customers can check with zero
            credits and each accepted check is charged at the agreed rate active
            at the time Originality Reports accepts that document.
          </p>
        </div>
        {data ? (
          <span
            className={
              data.account.billingMode === "postpaid"
                ? "rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase text-emerald-700"
                : "rounded-full bg-muted px-2.5 py-1 text-[10px] font-semibold uppercase text-muted-foreground"
            }
          >
            {data.account.billingMode}
          </span>
        ) : null}
      </div>

      {isLoading ? (
        <div className="mt-4 text-xs text-muted-foreground">
          Loading Turnitin billing account…
        </div>
      ) : error || !data ? (
        <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          {(error as Error | null)?.message ?? "Could not load Turnitin billing account."}
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="Billing mode"
              value={data.account.billingMode === "postpaid" ? "Postpaid" : "Prepaid"}
            />
            <StatCard
              label="Agreed rate"
              value={
                data.account.postpaidRateNgn == null
                  ? "—"
                  : `${money(data.account.postpaidRateNgn)} / check`
              }
            />
            <StatCard
              label="Unpaid checks"
              value={String(
                ledger.data?.summary.unpaidChecks ?? data.summary.unpaidChecks,
              )}
            />
            <StatCard label="Outstanding" value={money(outstanding)} />
            <StatCard
              label="Paid"
              value={money(ledger.data?.summary.paidNgn ?? 0)}
            />
          </div>

          {data.account.billingMode === "prepaid" ? (
            <div className="mt-4 rounded-xl border bg-muted/20 p-4">
              <div className="flex items-center gap-2">
                <ReceiptText className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Enable Postpaid account</h3>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Existing prepaid credits are kept untouched. While Postpaid is active,
                new checks do not consume those credits.
              </p>

              {data.caller.isSuperAdmin ? (
                <>
                  <div className="mt-4 grid gap-3 md:grid-cols-[180px_1fr]">
                    <div>
                      <Label>Agreed amount per check</Label>
                      <Input
                        type="number"
                        min={1}
                        max={10000000}
                        value={enableRate}
                        onChange={(e) =>
                          setEnableRate(
                            Math.max(1, Math.floor(Number(e.target.value) || 1)),
                          )
                        }
                      />
                    </div>
                    <div>
                      <Label>Reason / agreement note</Label>
                      <Textarea
                        rows={2}
                        maxLength={1000}
                        value={statusReason}
                        onChange={(e) => setStatusReason(e.target.value)}
                        placeholder="Example: VIP client agreed at ₦2,000 per completed check"
                      />
                    </div>
                  </div>
                  <div className="mt-3">
                    <Label htmlFor="enable-postpaid-threshold">Allowed threshold (files)</Label>
                    <Input id="enable-postpaid-threshold" type="number" min={1} max={100000} step={1}
                      value={fileThreshold} onChange={(e) => setFileThreshold(e.target.value)} placeholder="Enter allowed number of checks" />
                    <p className="mt-1 text-xs text-muted-foreground">Required before enabling Postpaid. Checks pause automatically when this threshold is reached.</p>
                  </div>
                  <Button
                    size="sm"
                    className="mt-3"
                    onClick={() => changeStatus.mutate(true)}
                    disabled={
                      changeStatus.isPending ||
                      statusReason.trim().length < 5 ||
                      !validThreshold ||
                      enableRate < 1
                    }
                  >
                    Enable Postpaid
                  </Button>
                </>
              ) : (
                <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-800">
                  Only a Super Admin can convert a customer to Postpaid.
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="mt-4 rounded-xl border bg-muted/20 p-4">
                <h3 className="text-sm font-semibold">Postpaid threshold settings</h3>
                <p className="mt-1 text-xs text-muted-foreground">Current policy: {data.billingSettings.triggerMode === "monthly" ? "Monthly" : `${data.billingSettings.fileThreshold} files${data.billingSettings.triggerMode === "hybrid" ? " or monthly" : ""}`}. Saving a file threshold applies automatic restrictions to this customer.</p>
                <Label htmlFor="postpaid-threshold">Allowed threshold (files)</Label>
                <Input id="postpaid-threshold" type="number" min={1} max={100000} step={1}
                  value={fileThreshold} onChange={(e) => setFileThreshold(e.target.value)} />
                <Label htmlFor="threshold-reason">Reason for changing threshold</Label>
                <Input id="threshold-reason" value={thresholdReason} maxLength={300} onChange={(e) => setThresholdReason(e.target.value)} />
                <Button className="mt-3" size="sm" disabled={updateThreshold.isPending || !validThreshold || thresholdReason.trim().length < 5}
                  onClick={() => updateThreshold.mutate()}>{updateThreshold.isPending ? "Saving…" : "Set customer threshold"}</Button>
              </div>
              <div className="mt-4 rounded-xl border bg-muted/20 p-4">
                <h3 className="text-sm font-semibold">Update agreed rate</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Changing the rate affects only checks accepted after the change.
                  Existing charges keep their original rate permanently.
                </p>
                <div className="mt-4 grid gap-3 md:grid-cols-[180px_1fr]">
                  <div>
                    <Label>New amount per check</Label>
                    <Input
                      type="number"
                      min={1}
                      max={10000000}
                      value={rateInput}
                      onChange={(e) =>
                        setRateInput(
                          Math.max(1, Math.floor(Number(e.target.value) || 1)),
                        )
                      }
                    />
                  </div>
                  <div>
                    <Label>Reason for rate change</Label>
                    <Textarea
                      rows={2}
                      maxLength={1000}
                      value={rateReason}
                      onChange={(e) => setRateReason(e.target.value)}
                      placeholder="Example: New price agreed with customer effective today"
                    />
                  </div>
                </div>
                <Button
                  size="sm"
                  className="mt-3"
                  onClick={() => updateRate.mutate()}
                  disabled={
                    updateRate.isPending ||
                    rateReason.trim().length < 3 ||
                    rateInput < 1 ||
                    rateInput === data.account.postpaidRateNgn
                  }
                >
                  {updateRate.isPending ? "Updating…" : "Update Postpaid rate"}
                </Button>
              </div>

              <div className="mt-4 rounded-xl border bg-muted/20 p-4">
                <h3 className="text-sm font-semibold">Record settlement</h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Record money received by bank transfer, WhatsApp/offline arrangement,
                  or another agreed method. The amount is allocated to the oldest unpaid
                  Turnitin checks first and the history is never deleted.
                </p>

                {outstanding > 0 ? (
                  <>
                    <div className="mt-4 grid gap-3 md:grid-cols-[170px_180px_1fr]">
                      <div>
                        <Label>Amount received</Label>
                        <Input
                          type="number"
                          min={1}
                          max={outstanding}
                          value={settlementAmount}
                          onChange={(e) =>
                            setSettlementAmount(
                              Math.max(
                                1,
                                Math.min(
                                  outstanding,
                                  Math.floor(Number(e.target.value) || 1),
                                ),
                              ),
                            )
                          }
                        />
                      </div>
                      <div>
                        <Label>Settlement method</Label>
                        <select
                          value={settlementMethod}
                          onChange={(e) =>
                            setSettlementMethod(
                              e.target.value as
                                | "bank_transfer"
                                | "whatsapp"
                                | "offline"
                                | "other",
                            )
                          }
                          className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                        >
                          <option value="bank_transfer">Bank transfer</option>
                          <option value="whatsapp">WhatsApp settlement</option>
                          <option value="offline">Offline settlement</option>
                          <option value="other">Other</option>
                        </select>
                      </div>
                      <div>
                        <Label>Settlement note</Label>
                        <Textarea
                          rows={2}
                          maxLength={1000}
                          value={settlementNote}
                          onChange={(e) => setSettlementNote(e.target.value)}
                          placeholder="Example: Transfer received and confirmed by Admin"
                        />
                      </div>
                    </div>
                    <Button
                      size="sm"
                      className="mt-3"
                      onClick={() => recordSettlement.mutate()}
                      disabled={
                        recordSettlement.isPending ||
                        settlementAmount < 1 ||
                        settlementNote.trim().length < 3
                      }
                    >
                      {recordSettlement.isPending
                        ? "Recording…"
                        : `Record ${money(settlementAmount)} settlement`}
                    </Button>
                  </>
                ) : (
                  <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700">
                    This Postpaid account currently has no outstanding balance.
                  </div>
                )}
              </div>

              <details className="mt-4 overflow-hidden rounded-xl border" onToggle={(e) => setLedgerOpen(e.currentTarget.open)}>
                <summary className="cursor-pointer px-3 py-3 text-sm font-semibold">Postpaid check ledger</summary>
                <div className="flex items-center justify-between gap-3 border-b px-3 py-2">
                  <div className="text-xs font-semibold">Postpaid check ledger</div>
                  <div className="text-[11px] text-muted-foreground">
                    Oldest charges are settled first
                  </div>
                </div>
                {ledgerHistory.isLoading && <p className="p-3 text-sm">Loading ledger…</p>}
                {ledgerHistory.isError && <div role="alert" className="p-3 text-sm">Could not load ledger. <Button size="sm" variant="outline" onClick={() => void ledgerHistory.refetch()}>Retry</Button></div>}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-sm">
                    <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">Document</th>
                        <th className="px-3 py-2">Charged</th>
                        <th className="px-3 py-2">Rate</th>
                        <th className="px-3 py-2">Amount</th>
                        <th className="px-3 py-2">Paid</th>
                        <th className="px-3 py-2">Remaining</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {(ledgerHistory.data?.rows ?? []).map((row) => (
                        <tr key={row.id}>
                          <td className="max-w-[260px] truncate px-3 py-2 font-medium">
                            {row.documentName}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {new Date(row.chargedAt).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-xs">{money(row.rateNgn)}</td>
                          <td className="px-3 py-2 text-xs">{money(row.amountNgn)}</td>
                          <td className="px-3 py-2 text-xs">{money(row.paidAmountNgn)}</td>
                          <td className="px-3 py-2 text-xs font-semibold">
                            {money(Math.max(0, row.amountNgn - row.paidAmountNgn))}
                          </td>
                          <td className="px-3 py-2 text-xs capitalize">
                            {row.status.replaceAll("_", " ")}
                          </td>
                        </tr>
                      ))}
                      {!ledgerHistory.isLoading && !ledgerHistory.isError && (ledgerHistory.data?.rows ?? []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-3 py-6 text-center text-xs text-muted-foreground"
                          >
                            No Postpaid charges yet.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              <div className="flex flex-wrap items-center gap-3 border-t p-3 text-xs">
                  <label>Rows per page <select aria-label="Ledger rows per page" value={ledgerSize} onChange={(e) => { setLedgerSize(Number(e.target.value) as 10 | 25 | 50); setLedgerPage(0); }} className="rounded border bg-background p-1">
                    {[10,25,50].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
                  <Button size="sm" variant="outline" disabled={ledgerPage === 0 || ledgerHistory.isFetching} onClick={() => setLedgerPage((p) => p - 1)}>Previous</Button>
                  <span>Page {ledgerPage + 1} of {ledgerPages}</span>
                  <Button size="sm" variant="outline" disabled={!ledgerHistory.data || ledgerPage + 1 >= ledgerPages || ledgerHistory.isFetching} onClick={() => setLedgerPage((p) => p + 1)}>Next</Button>
                </div>
              </details>

              <div className="mt-4 overflow-hidden rounded-xl border">
                <div className="border-b px-3 py-2 text-xs font-semibold">
                  Settlement history
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-sm">
                    <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">When</th>
                        <th className="px-3 py-2">Method</th>
                        <th className="px-3 py-2">Amount</th>
                        <th className="px-3 py-2">Allocated</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Reference / note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {(ledger.data?.settlements ?? []).map((row: {
                        id: string;
                        confirmedAt: string | null;
                        createdAt: string;
                        method: string;
                        amountNgn: number;
                        allocatedAmountNgn: number;
                        status: string;
                        reference: string | null;
                        note: string | null;
                      }) => (
                        <tr key={row.id}>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {new Date(row.confirmedAt || row.createdAt).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-xs capitalize">
                            {row.method.replaceAll("_", " ")}
                          </td>
                          <td className="px-3 py-2 text-xs font-semibold">
                            {money(row.amountNgn)}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {money(row.allocatedAmountNgn)}
                          </td>
                          <td className="px-3 py-2 text-xs capitalize">{row.status}</td>
                          <td className="max-w-[320px] truncate px-3 py-2 text-xs text-muted-foreground">
                            {row.reference || row.note || "—"}
                          </td>
                        </tr>
                      ))}
                      {(ledger.data?.settlements ?? []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-3 py-6 text-center text-xs text-muted-foreground"
                          >
                            No Postpaid settlements yet.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </div>

              {data.caller.isSuperAdmin ? (
                <div className="mt-4 rounded-xl border border-destructive/20 p-4">
                  <h3 className="text-sm font-semibold">Return to Prepaid</h3>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    This is blocked while the customer has active Postpaid checks or
                    an outstanding balance. Historical charges, settlements and rate
                    history are never erased.
                  </p>
                  <Textarea
                    rows={2}
                    maxLength={1000}
                    value={statusReason}
                    onChange={(e) => setStatusReason(e.target.value)}
                    placeholder="Reason for disabling Postpaid"
                    className="mt-3"
                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    className="mt-3"
                    onClick={() => changeStatus.mutate(false)}
                    disabled={
                      changeStatus.isPending || statusReason.trim().length < 3
                    }
                  >
                    Return customer to Prepaid
                  </Button>
                </div>
              ) : null}

              <div className="mt-4 overflow-hidden rounded-xl border">
                <div className="border-b px-3 py-2 text-xs font-semibold">
                  Rate history
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-sm">
                    <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">Effective</th>
                        <th className="px-3 py-2">Previous</th>
                        <th className="px-3 py-2">New rate</th>
                        <th className="px-3 py-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {data.rateHistory.map((row) => (
                        <tr key={row.id}>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {new Date(row.effectiveAt).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {row.previousRateNgn == null
                              ? "—"
                              : money(row.previousRateNgn)}
                          </td>
                          <td className="px-3 py-2 text-xs font-semibold">
                            {money(row.newRateNgn)}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {row.reason}
                          </td>
                        </tr>
                      ))}
                      {data.rateHistory.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-3 py-6 text-center text-xs text-muted-foreground"
                          >
                            No Postpaid rate history yet.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function TurnitinSimilarityCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const queryKey = ["admin-turnitin-similarity", userId];
  const account = useQuery({
    queryKey,
    queryFn: () => adminGetTurnitinSimilarityAccount({ data: { userId } }),
  });
  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState("");
  const [operationId, setOperationId] = useState<string | null>(null);
  const [periodChoice, setPeriodChoice] = useState<"keep" | SimilarityValidity["period"]>("keep");
  const [customExpiry, setCustomExpiry] = useState("");
  const hasCurrentExpiry = !!account.data?.expiresAt && !account.data.expired;
  const period = periodChoice === "keep" && !hasCurrentExpiry ? "weekly" : periodChoice;
  const customDate = new Date(customExpiry);
  const invalidExpiry = period === "custom" && !(customDate.getTime() > Date.now());
  const validity: SimilarityValidity | undefined =
    period === "keep" || invalidExpiry ? undefined :
      period === "custom" ? { period, expiresAt: customDate.toISOString() } : { period };
  const save = useMutation({
    mutationFn: (change: { action: "access"; enabled: boolean; validity?: SimilarityValidity } |
      { action: "expiry"; validity: SimilarityValidity } |
      { action: "grant"; quantity: number; reason: string; operationId: string; validity?: SimilarityValidity }) =>
      adminChangeTurnitinSimilarityAccount({ data: { userId, ...change } }),
    onSuccess: async (_, change) => {
      if (change.action === "grant") {
        setQuantity(1);
        setReason("");
        setOperationId(null);
      }
      await qc.invalidateQueries({ queryKey });
      setPeriodChoice("keep");
      toast.success(change.action === "grant" ? "Similarity Only credits added" :
        change.action === "expiry" ? "Similarity Only expiry updated" : "Similarity Only access updated");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className="mt-6 rounded-2xl border bg-card p-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Turnitin Similarity Only
      </h2>
      {account.isPending ? (
        <p className="mt-3 text-sm text-muted-foreground">Loading Similarity Only settings…</p>
      ) : account.isError ? (
        <Button className="mt-3" size="sm" variant="outline" onClick={() => void account.refetch()}>
          Retry loading Similarity Only
        </Button>
      ) : (
        <>
          <div className="mt-3 grid items-end gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="similarity-validity">Credit expiry</Label>
              <select
                id="similarity-validity"
                value={period}
                disabled={save.isPending}
                onChange={(event) => {
                  setOperationId(null);
                  setPeriodChoice(event.target.value as typeof periodChoice);
                }}
                className="mt-1 block h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {hasCurrentExpiry && <option value="keep">Keep current expiry</option>}
                <option value="weekly">Weekly (7 days)</option>
                <option value="monthly">Monthly (1 calendar month)</option>
                <option value="custom">Custom date and time</option>
              </select>
            </div>
            {period === "custom" && (
              <div>
                <Label htmlFor="similarity-custom-expiry">Expiry date and time (local)</Label>
                <Input id="similarity-custom-expiry" type="datetime-local" value={customExpiry}
                  disabled={save.isPending} onChange={(event) => {
                    setOperationId(null);
                    setCustomExpiry(event.target.value);
                  }} />
              </div>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            The expiry applies to the entire Similarity Only balance. Weekly and monthly periods start when you save.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm">
              {account.data.enabled ? "Enabled for this customer" : "Hidden for this customer"}
              {" · "}{account.data.availableCredits} available credits
              {account.data.expiresAt && (
                <>{" · "}{account.data.expired ? "Expired " : "Expires "}{new Date(account.data.expiresAt).toLocaleString()}</>
              )}
            </span>
            <Button size="sm" variant="outline"
              disabled={save.isPending || (!account.data.enabled && invalidExpiry)}
              onClick={() => save.mutate({
                action: "access", enabled: !account.data.enabled,
                validity: account.data.enabled ? undefined : validity,
              })}>
              {account.data.enabled ? "Disable access" : "Enable access"}
            </Button>
            {account.data.enabled && (
              <Button size="sm" variant="outline" disabled={save.isPending || !validity}
                onClick={() => { if (validity) save.mutate({ action: "expiry", validity }); }}>
                Save expiry
              </Button>
            )}
          </div>
          {account.data.enabled && (
            <form className="mt-4 grid items-end gap-3 sm:grid-cols-[8rem_1fr_auto]"
              onSubmit={(event) => {
                event.preventDefault();
                if (save.isPending || invalidExpiry) return;
                const id = operationId ?? crypto.randomUUID();
                setOperationId(id);
                save.mutate({ action: "grant", quantity, reason: reason.trim(), operationId: id, validity });
              }}>
              <div>
                <Label htmlFor="similarity-credit-quantity">Credits to add</Label>
                <Input id="similarity-credit-quantity" required type="number" min={1} max={10000}
                  value={quantity || ""} disabled={save.isPending} onChange={(event) => {
                    setOperationId(null);
                    setQuantity(Number(event.target.value));
                  }} />
              </div>
              <div>
                <Label htmlFor="similarity-credit-reason">Reason for grant</Label>
                <Input id="similarity-credit-reason" required minLength={3} maxLength={500}
                  value={reason} disabled={save.isPending} onChange={(event) => {
                    setOperationId(null);
                    setReason(event.target.value);
                  }} />
              </div>
              <Button size="sm" disabled={save.isPending || invalidExpiry || !Number.isInteger(quantity) ||
                quantity < 1 || quantity > 10000 || reason.trim().length < 3}>
                Add credits
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function defaultTurnitinExpiryLocal() {
  const target = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const local = new Date(
    target.getTime() - target.getTimezoneOffset() * 60_000,
  );
  return local.toISOString().slice(0, 16);
}

function TurnitinCreditsCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-turnitin-credits", userId],
    queryFn: () => adminGetTurnitinCreditControls({ data: { userId } }),
  });

  const [quantity, setQuantity] = useState(1);
  const [expiresAt, setExpiresAt] = useState(defaultTurnitinExpiryLocal);
  const [reason, setReason] = useState("");

  const grant = useMutation({
    mutationFn: async () => {
      const expiry = new Date(expiresAt);
      if (!Number.isFinite(expiry.getTime())) {
        throw new Error("Choose a valid expiry date and time.");
      }
      if (reason.trim().length < 3) {
        throw new Error("Add a short reason for this credit grant.");
      }

      return adminGrantTurnitinCredits({
        data: {
          userId,
          quantity,
          expiresAt: expiry.toISOString(),
          reason: reason.trim(),
        },
      });
    },
    onSuccess: async (result) => {
      toast.success(
        `${result.quantity} Turnitin credit${result.quantity === 1 ? "" : "s"} granted`,
      );
      setQuantity(1);
      setExpiresAt(defaultTurnitinExpiryLocal());
      setReason("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["admin-turnitin-credits", userId] }),
        qc.invalidateQueries({ queryKey: ["admin-customer", userId] }),
      ]);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="mt-6 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            <Coins className="h-4 w-4" />
            Turnitin prepaid credits
          </h2>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
            Grant Turnitin check credits directly to this customer. Manual grants use the
            isolated Turnitin credit ledger and do not create a subscription, payment, or
            normal tool order.
          </p>
        </div>
        <span className="rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-semibold uppercase text-primary">
          Admin grant
        </span>
      </div>

      {isLoading ? (
        <div className="mt-4 text-xs text-muted-foreground">
          Loading Turnitin credits…
        </div>
      ) : error || !data ? (
        <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          {(error as Error | null)?.message ?? "Could not load Turnitin credits."}
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Available credits"
              value={String(data.summary.availableCredits)}
            />
            <StatCard
              label="Reserved"
              value={String(data.summary.reservedCredits)}
            />
            <StatCard
              label="Consumed"
              value={String(data.summary.consumedCredits)}
            />
            <StatCard
              label="Next expiry"
              value={
                data.summary.nextExpiryAt
                  ? new Date(data.summary.nextExpiryAt).toLocaleDateString()
                  : "—"
              }
            />
          </div>

          <div className="mt-4 rounded-xl border bg-muted/20 p-4">
            <div className="flex items-center gap-2">
              <PlusCircle className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold">Grant credits manually</h3>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-[140px_1fr]">
              <div>
                <Label>Number of credits</Label>
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  value={quantity}
                  onChange={(e) =>
                    setQuantity(
                      Math.max(
                        1,
                        Math.min(10000, Math.floor(Number(e.target.value) || 1)),
                      ),
                    )
                  }
                />
              </div>
              <div>
                <Label>Credit expiry</Label>
                <div className="relative">
                  <CalendarClock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    type="datetime-local"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Defaults to seven days from now. Admin may choose a different future expiry.
                </p>
              </div>
              <div className="md:col-span-2">
                <Label>Reason / note</Label>
                <Textarea
                  rows={2}
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Example: Complimentary 5 checks for customer support resolution"
                />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Required. This note is permanently recorded with the grant.
                </p>
              </div>
            </div>

            <Button
              size="sm"
              className="mt-3"
              onClick={() => grant.mutate()}
              disabled={grant.isPending || reason.trim().length < 3}
            >
              <PlusCircle className="mr-1 h-3.5 w-3.5" />
              {grant.isPending
                ? "Granting…"
                : `Grant ${quantity} credit${quantity === 1 ? "" : "s"}`}
            </Button>
          </div>

          <div className="mt-4 overflow-hidden rounded-xl border">
            <div className="flex items-center justify-between gap-3 border-b px-3 py-2">
              <div className="text-xs font-semibold">Manual grant history</div>
              <div className="text-[11px] text-muted-foreground">
                {data.summary.adminGrantCount} recorded
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Granted</th>
                    <th className="px-3 py-2">Credits</th>
                    <th className="px-3 py-2">Expires</th>
                    <th className="px-3 py-2">Granted by</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.grants.map((g) => (
                    <tr key={g.id}>
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {new Date(g.createdAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-semibold">{g.quantity}</td>
                      <td className="px-3 py-2 text-xs">
                        {new Date(g.expiresAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {g.grantedByLabel ?? g.grantedBy ?? "Former Admin"}
                      </td>
                      <td className="max-w-[340px] px-3 py-2 text-xs text-muted-foreground">
                        {g.reason}
                      </td>
                    </tr>
                  ))}
                  {data.grants.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-6 text-center text-xs text-muted-foreground"
                      >
                        No manual Turnitin credit grants yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function StealthWriterControlsCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-stealthwriter-controls", userId],
    queryFn: () => adminGetStealthWriterControls({ data: { userId } }),
  });

  const [draft, setDraft] = useState<null | {
    provider_account_key: "account_1" | "account_2";
    status: "active" | "suspended";
    device_limit: number;
    humanizer_enabled: boolean;
    humanizer_daily_limit: number;
    ai_detector_enabled: boolean;
    ai_detector_daily_limit: number;
  }>(null);

  useEffect(() => {
    if (!data?.controls) return;
    setDraft({
      provider_account_key:
        data.controls.provider_account_key === "account_2" ? "account_2" : "account_1",
      status: data.controls.status,
      device_limit: data.controls.device_limit,
      humanizer_enabled: data.controls.humanizer_enabled,
      humanizer_daily_limit: data.controls.humanizer_daily_limit,
      ai_detector_enabled: data.controls.ai_detector_enabled,
      ai_detector_daily_limit: data.controls.ai_detector_daily_limit,
    });
  }, [data]);

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) return;
      return adminUpdateStealthWriterControls({
        data: { userId, ...draft },
      });
    },
    onSuccess: () => {
      toast.success("StealthWriter controls saved");
      qc.invalidateQueries({ queryKey: ["admin-stealthwriter-controls", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resetDevices = useMutation({
    mutationFn: () => adminResetStealthWriterDevices({ data: { userId } }),
    onSuccess: () => {
      toast.success("StealthWriter devices cleared and access reactivated");
      qc.invalidateQueries({ queryKey: ["admin-stealthwriter-controls", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="mt-6 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            StealthWriter AWS controls
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            One StealthWriter purchase enables both Humanizer and AI Detector. Their access paths and daily counters are enforced separately; counters reset at midnight Nigeria time.
          </p>
        </div>
        {data?.controls && (
          <span className={
            "rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase " +
            (data.controls.status === "active"
              ? "bg-success/15 text-success"
              : "bg-destructive/15 text-destructive")
          }>
            {data.controls.status}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="mt-4 text-xs text-muted-foreground">Loading StealthWriter controls…</div>
      ) : error || !draft ? (
        <div className="mt-4 text-xs text-destructive">
          {(error as Error | null)?.message ?? "Could not load StealthWriter controls."}
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={draft.humanizer_enabled}
                  onChange={(e) => setDraft({ ...draft, humanizer_enabled: e.target.checked })}
                />
                Humanizer access
              </label>
              <div className="mt-3">
                <Label>Humanizer daily limit</Label>
                <Input
                  type="number"
                  min={0}
                  max={10000}
                  value={draft.humanizer_daily_limit}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      humanizer_daily_limit: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
            </div>

            <div className="rounded-xl border p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={draft.ai_detector_enabled}
                  onChange={(e) => setDraft({ ...draft, ai_detector_enabled: e.target.checked })}
                />
                AI Detector access
              </label>
              <div className="mt-3">
                <Label>AI Detector daily limit</Label>
                <Input
                  type="number"
                  min={0}
                  max={10000}
                  value={draft.ai_detector_daily_limit}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      ai_detector_daily_limit: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
            </div>
          </div>

          <div className="mt-4 rounded-xl border p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <Label>Proxy account assignment</Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  Choose which authorised StealthWriter provider account this customer
                  uses for live proxy requests.
                </p>
              </div>
              <span className="rounded-full bg-muted px-2 py-1 text-[10px] font-semibold uppercase text-muted-foreground">
                Live routing
              </span>
            </div>
            <select
              value={draft.provider_account_key}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  provider_account_key:
                    e.target.value === "account_2" ? "account_2" : "account_1",
                })
              }
              className="mt-3 h-10 w-full rounded-md border bg-background px-3 text-sm sm:max-w-sm"
            >
              {(data?.provider_accounts ?? []).map((account) => (
                <option
                  key={account.account_key}
                  value={account.account_key}
                  disabled={!account.configured}
                >
                  {account.display_name} — {account.configured ? "Configured" : "Not configured"}
                </option>
              ))}
            </select>
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
              Changing this assignment revokes the customer&apos;s issued and active proxy
              sessions. Their next StealthWriter launch will use the newly selected account.
            </p>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Allowed devices</Label>
              <Input
                type="number"
                min={1}
                max={10}
                value={draft.device_limit}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    device_limit: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                  })
                }
              />
            </div>
            <div>
              <Label>Access status</Label>
              <select
                value={draft.status}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    status: e.target.value === "suspended" ? "suspended" : "active",
                  })
                }
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>

          <div className="mt-4 rounded-xl bg-muted/30 p-3 text-xs text-muted-foreground">
            Registered devices: <strong>{data?.devices.length ?? 0}</strong>
            {data?.controls.suspended_reason ? (
              <> · Suspension reason: <strong>{data.controls.suspended_reason}</strong></>
            ) : null}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => save.mutate()}
              disabled={save.isPending}
            >
              {save.isPending ? "Saving…" : "Save StealthWriter controls"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!confirm("Clear this customer's registered StealthWriter devices and reactivate access?")) return;
                resetDevices.mutate();
              }}
              disabled={resetDevices.isPending}
            >
              {resetDevices.isPending ? "Resetting…" : "Reset devices & reactivate"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function ChatGptControlsCard({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-chatgpt-controls", userId],
    queryFn: () => adminGetChatGptControls({ data: { userId } }),
  });

  const [draft, setDraft] = useState<null | {
    status: "active" | "suspended";
    device_limit: number;
    provider_account_key:"account_1"|"account_2"|"account_3";
  }>(null);

  useEffect(() => {
    if (!data?.controls) return;
    setDraft({
      status: data.controls.status,
      device_limit: data.controls.device_limit,
      provider_account_key:data.controls.provider_account_key,
    });
  }, [data]);

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) return;
      return adminUpdateChatGptControls({ data: { userId, ...draft } });
    },
    onSuccess: () => {
      toast.success("ChatGPT controls saved");
      qc.invalidateQueries({ queryKey: ["admin-chatgpt-controls", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resetDevices = useMutation({
    mutationFn: () => adminResetChatGptDevices({ data: { userId } }),
    onSuccess: () => {
      toast.success("ChatGPT devices cleared and access reactivated");
      qc.invalidateQueries({ queryKey: ["admin-chatgpt-controls", userId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="mt-6 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            ChatGPT proxy controls
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Device limits and ChatGPT-only suspension are enforced server-side.
          </p>
        </div>
        {data?.controls && (
          <span className={
            "rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase " +
            (data.controls.status === "active"
              ? "bg-success/15 text-success"
              : "bg-destructive/15 text-destructive")
          }>
            {data.controls.status}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="mt-4 text-xs text-muted-foreground">Loading ChatGPT controls…</div>
      ) : error || !draft ? (
        <div className="mt-4 text-xs text-destructive">
          {(error as Error | null)?.message ?? "Could not load ChatGPT controls."}
        </div>
      ) : (
        <>
          <div className="mt-4"><Label htmlFor="chatgpt-provider-account">ChatGPT proxy account</Label><select id="chatgpt-provider-account" className="ml-3 rounded border bg-background p-2" value={draft.provider_account_key} onChange={e=>setDraft({...draft,provider_account_key:e.target.value as "account_1"|"account_2"|"account_3"})}><option value="account_1">Account 1</option><option value="account_2">Account 2</option><option value="account_3">Account 3</option></select><p className="text-xs text-muted-foreground">Account changes revoke existing launches. Open ChatGPT again from the dashboard.</p></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Allowed devices</Label>
              <Input
                type="number"
                min={1}
                max={10}
                value={draft.device_limit}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    device_limit: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                  })
                }
              />
            </div>
            <div>
              <Label>Access status</Label>
              <select
                value={draft.status}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    status: e.target.value === "suspended" ? "suspended" : "active",
                  })
                }
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>

          <div className="mt-4 rounded-xl bg-muted/30 p-3 text-xs text-muted-foreground">
            Registered devices: <strong>{data?.devices.length ?? 0}</strong>
            {data?.controls.suspended_reason ? (
              <> · Suspension reason: <strong>{data.controls.suspended_reason}</strong></>
            ) : null}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => save.mutate()}
              disabled={save.isPending}
            >
              {save.isPending ? "Saving…" : "Save ChatGPT controls"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!confirm("Clear this customer's registered ChatGPT devices and reactivate ChatGPT access?")) return;
                resetDevices.mutate();
              }}
              disabled={resetDevices.isPending}
            >
              {resetDevices.isPending ? "Resetting…" : "Reset devices & reactivate"}
            </Button>
          </div>
        </>
      )}
      {data?.controls && <ChatGptProjectGrantsCard userId={userId} defaultAccount={data.controls.provider_account_key} />}
    </div>
  );
}

function CommunicationHistoryCard({ userId }: { userId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["customer-comm-history", userId],
    queryFn: () => adminGetCustomerCommunicationHistory({ data: { userId, limit: 50 } }),
  });
  const rows = data?.messages ?? [];
  return (
    <div className="mt-6 overflow-hidden rounded-2xl border bg-card">
      <div className="flex items-center justify-between border-b p-3">
        <div className="text-sm font-semibold flex items-center gap-1.5">
          <Mail className="h-4 w-4" /> Communication history
        </div>
        <Link
          to="/admin/settings/communications"
          className="text-xs text-primary hover:underline"
        >
          Open Communication Centre →
        </Link>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2">When</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Subject</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="px-3 py-2 text-xs">{new Date(m.createdAt).toLocaleString()}</td>
                <td className="px-3 py-2 text-xs">{m.templateKey}</td>
                <td className="px-3 py-2 truncate max-w-[280px]">{m.subject ?? "—"}</td>
                <td className="px-3 py-2">
                  <span
                    className={
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase " +
                      (m.status === "sent"
                        ? "bg-success/15 text-success"
                        : m.status === "failed"
                          ? "bg-destructive/15 text-destructive"
                          : m.status === "cancelled"
                            ? "bg-muted text-muted-foreground"
                            : "bg-warning/15 text-warning")
                    }
                  >
                    {m.status}
                  </span>
                </td>
              </tr>
            ))}
            {rows.length === 0 && !isLoading && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-xs text-muted-foreground">
                  No emails sent to this customer yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}



function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-card p-3 shadow-card">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold leading-tight">{value}</div>
    </div>
  );
}

function randomPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += chars[b % chars.length];
  return out + "!";
}

function ResetPasswordButton({ userId }: { userId: string }) {
  const [issued, setIssued] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: (pw: string) =>
      adminResetCustomerPassword({ data: { userId, temporaryPassword: pw } }),
    onSuccess: (_r, pw) => {
      setIssued(pw);
      toast.success("Temporary password issued");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (issued) {
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="rounded-md border bg-amber-500/10 px-2 py-1 font-mono text-xs">{issued}</div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { navigator.clipboard.writeText(issued); toast.success("Copied"); }}>
            Copy
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setIssued(null)}>Hide</Button>
        </div>
        <p className="text-[10px] text-muted-foreground">Send securely — will not be shown again.</p>
      </div>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={mut.isPending}
      onClick={() => {
        if (!confirm("Issue a new temporary password? The customer must change it on next sign-in.")) return;
        mut.mutate(randomPassword());
      }}
    >
      <KeyRound className="h-3.5 w-3.5 mr-1" /> {mut.isPending ? "Resetting…" : "Reset password"}
    </Button>
  );
}


function CustomerTurnitinHistory({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<10 | 25 | 50>(10);
  const history = useQuery({ queryKey: ["admin-customer-turnitin-history", userId, page, pageSize],
    queryFn: () => adminGetCustomerTurnitinHistory({ data: { userId, page, pageSize } }), enabled: open });
  const pages = Math.max(1, Math.ceil((history.data?.total ?? 0) / pageSize));
  useEffect(() => { if (history.data && page >= pages) setPage(pages - 1); }, [history.data, page, pages]);
  return <details className="mt-6 rounded-2xl border bg-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer p-4 text-sm font-semibold">Turnitin checking history</summary>
    {open && <div className="space-y-3 border-t p-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label>Rows per page <select aria-label="Checking history rows per page" value={pageSize}
          onChange={(e) => { setPageSize(Number(e.target.value) as 10 | 25 | 50); setPage(0); }} className="rounded border bg-background p-2">
          {[10,25,50].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <Button size="sm" variant="outline" disabled={page === 0 || history.isFetching} onClick={() => setPage((p) => p - 1)}>Previous</Button>
        <span>Page {page + 1} of {pages} · {history.data?.total ?? 0} checks</span>
        <Button size="sm" variant="outline" disabled={!history.data || page + 1 >= pages || history.isFetching} onClick={() => setPage((p) => p + 1)}>Next</Button>
      </div>
      {history.isLoading ? <p className="text-sm">Loading checking history…</p> : history.isError ?
        <div role="alert"><p>Could not load checking history.</p><Button size="sm" variant="outline" onClick={() => void history.refetch()}>Retry</Button></div> :
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr>{["Document", "Checked", "Status", "Similarity", "AI"].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{history.data?.rows.map((row) => <tr className="border-t" key={row.id}>
            <td className="p-2">{row.display_name || row.original_filename}</td><td className="p-2">{new Date(row.created_at).toLocaleString()}</td>
            <td className="p-2">{row.status.replaceAll("_", " ")}</td><td className="p-2">{row.similarity_percentage == null ? "—" : `${row.similarity_percentage}%`}</td>
            <td className="p-2">{row.ai_percentage == null ? "—" : `${row.ai_percentage}%`}</td>
          </tr>)}</tbody>
        </table>{!history.data?.rows.length && <p className="p-3 text-sm text-muted-foreground">No Turnitin checks yet.</p>}</div>}
    </div>}
  </details>;
}
