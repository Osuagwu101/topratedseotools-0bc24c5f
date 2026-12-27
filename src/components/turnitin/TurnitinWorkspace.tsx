import type { TurnitinProvider } from "@/lib/turnitin-check-type";
import { Popover, PopoverArrow, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Link } from "@tanstack/react-router";
import * as ProviderSelect from "@radix-ui/react-select";
import { TurnitinDownloadSlots, MAX_TURNITIN_BATCH_FILES } from "@/lib/turnitin-transfers";
import { downloadTurnitinFile } from "@/lib/turnitin-file-download";
import { trackPurchase } from "@/lib/marketing/track";
import { buildEventId } from "@/lib/marketing/config";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Coins,
  Download,
  Eye,
  FileCheck2,
  FileText,
  LoaderCircle,
  Search,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  UploadCloud,
  Trash2,
  SlidersHorizontal,
  ChevronDown,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import {
  getMyTurnitinReportDownload,
  getMyTurnitinOriginalDownload,
  getMyTurnitinWorkspace,
  getMyTurnitinHistoryPage,
  deleteMyTurnitinCheck,
  type TurnitinJobRow,
  type TurnitinJobStatus,
  type TurnitinReportRow,
} from "@/lib/turnitin.functions";
import {
  cancelTurnitinUpload,
  createTurnitinUploadIntent,
  getMyTurnitinUploadProvider,
  getMyTurnitinUpstreamBalances,
  submitTurnitinJob,
  syncMyTurnitinJobs,
} from "@/lib/turnitin-jobs.functions";
import { supabase } from "@/integrations/supabase/client";
import { getMyTurnitinPostpaidInvoiceOverview } from "@/lib/turnitin-postpaid-invoices.functions";
import { downloadTopRatedInvoice } from "@/lib/turnitin-postpaid-invoice-pdf";
import { getActiveGatewayInfo } from "@/lib/active-gateway.functions";
import { getMyTurnitinSimilarityAccount } from "@/lib/turnitin-similarity.functions";
import {
  isTurnsDetectSimilarityOnly,
  TURNSDETECT_SIMILARITY_VERSIONS,
  type TurnitinCheckType,
  type TurnsDetectSimilarityVersion,
} from "@/lib/turnitin-check-type";
import { shouldShowOriginalityAsteriskPercent } from "@/lib/turnitin-ai-score";
import { TurnitinReportSettingsButton } from "@/components/turnitin/TurnitinReportSettingsButton";
import { getMyTurnitinReportPreferences } from "@/lib/turnitin-report-preferences.functions";
import { DEFAULT_TURNSDETECT_UPLOAD_SETTINGS } from "@/lib/turnitin-report-preferences";
import {
  initializeTurnitinCreditPurchase,
  reconcileLatestTurnitinCreditPurchase,
  verifyTurnitinCreditPurchase,
} from "@/lib/turnitin-credit-payments.functions";
import {
  TURNITIN_CREDIT_MAX_QUANTITY,
  TURNITIN_CREDIT_UNIT_PRICE_NGN,
} from "@/lib/turnitin-pricing";
import { countDocumentWords, MAX_WORDS_FOR_AI, MAX_WORDS_PER_FILE } from "@/lib/turnitin-word-count";
import {
  getMyTurnitinPostpaidSettlements,
  initializeTurnitinPostpaidSettlement,
  reconcileLatestTurnitinPostpaidSettlement,
  verifyTurnitinPostpaidSettlement,
} from "@/lib/turnitin-postpaid-settlements.functions";

const UNIT_PRICE_NGN = TURNITIN_CREDIT_UNIT_PRICE_NGN;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = [".pdf", ".doc", ".docx"];
const CHECK_TYPES = [
  { value: "ai_similarity", label: "AI + Similarity", description: "AI writing and source matches" },
  { value: "similarity_only", label: "Similarity Only", description: "Source matches in a downloadable report" },
] as const;


function formatNaira(value: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

function cleanName(file: File) {
  return file.name.trim() || "Untitled document";
}

function mimeForFile(file: File): string {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) return "application/msword";
  return file.type || "application/octet-stream";
}

function validateFile(file: File): string | null {
  const lower = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return "Use a PDF, DOC or DOCX file.";
  }
  if (file.size <= 0) return "The selected file is empty.";
  if (file.size >= MAX_FILE_BYTES) return "The file must be below 100 MB.";
  return null;
}

const STATUS_LABEL: Record<TurnitinJobStatus, string> = {
  draft: "Draft",
  uploading: "Uploading",
  queued: "Queued",
  processing: "Processing",
  completed: "Completed",
  failed: "Failed",
};

const STATUS_STYLE: Record<TurnitinJobStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  uploading: "bg-blue-500/10 text-blue-700",
  queued: "bg-amber-500/10 text-amber-700",
  processing: "bg-turnitin-violet-soft text-turnitin-violet",
  completed: "bg-emerald-500/10 text-emerald-700",
  failed: "bg-red-500/10 text-red-700",
};

export type TurnitinWorkspaceView = "overview" | "submit" | "buy" | "history" | "all";

type Props = {
  isAuthenticated: boolean;
  accountId?: string | null;
  view?: TurnitinWorkspaceView;
  onOpenSubmit?: () => void;
  onSubmitSuccess?: () => void;
  compactSubmit?: boolean;
  submitButtonRef?: RefObject<HTMLButtonElement | null>;
  onSubmitStateChange?: (ready: boolean, pending: boolean, paymentRequired: boolean) => void;
};

const TURNITIN_VIEW_PATH: Record<Exclude<TurnitinWorkspaceView, "all">, string> = {
  overview: "/turnitin",
  submit: "/turnitin/submit",
  buy: "/turnitin/buy",
  history: "/turnitin/history",
};

export function TurnitinWorkspace({ isAuthenticated, accountId, view = "all", onOpenSubmit, onSubmitSuccess, compactSubmit = false, submitButtonRef, onSubmitStateChange }: Props) {
  const qc = useQueryClient();
  const [quantity, setQuantity] = useState(1);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const selectedFile = selectedFiles[0] ?? null;
  const [fileWords, setFileWords] = useState<Map<File, number | null>>(new Map());
  const [manualFileWords, setManualFileWords] = useState<Map<File, number>>(new Map());
  const [fileProgress, setFileProgress] = useState<Map<File, string>>(new Map());
  const submissionPending = useRef(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [wordCount, setWordCount] = useState<{ status: "idle" | "counting" | "done" | "unavailable"; words: number | null }>({ status: "idle", words: null });
  const wordCountPromise = useRef<Promise<Map<File, number | null>> | null>(null);
  const [checkType, setCheckType] = useState<TurnitinCheckType>("ai_similarity");
  const [similarityVersion, setSimilarityVersion] = useState<TurnsDetectSimilarityVersion>("new");
  const [overLimitConfirmOpen, setOverLimitConfirmOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<10 | 25 | 50>(10);
  const [statusFilter, setStatusFilter] = useState<"all" | "completed" | "processing" | "failed">("all");
  const [reportTitle, setReportTitle] = useState("");
  const [authorFirstName, setAuthorFirstName] = useState("Top Rated");
  const [authorLastName, setAuthorLastName] = useState("Writing Services");
  const [reportView, setReportView] = useState<"sources" | "match_groups">("sources");
  const [excludeBibliography, setExcludeBibliography] = useState(true);
  const [excludeQuotes, setExcludeQuotes] = useState(true);
  const [excludeCitations, setExcludeCitations] = useState(false);
  const [excludeSmallMatches, setExcludeSmallMatches] = useState(false);
  const [smallMatchMode, setSmallMatchMode] = useState<"words" | "percent">("words");
  const [smallMatchThreshold, setSmallMatchThreshold] = useState(8);
  const downloadSlots = useRef(new TurnitinDownloadSlots());
  const [downloadingReport, setDownloadingReport] = useState<ReadonlySet<string>>(new Set());
  const [downloadingOriginal, setDownloadingOriginal] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [retryingJob, setRetryingJob] = useState<string | null>(null);
  const [deletingJob, setDeletingJob] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TurnitinJobRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [buyingCredits, setBuyingCredits] = useState(false);
  const [settlingPostpaid, setSettlingPostpaid] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [reconcilingPayment, setReconcilingPayment] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [settingsProvider, setSettingsProvider] = useState<TurnitinProvider>();

  const workspace = useQuery({
    queryKey: ["turnitin-workspace"],
    queryFn: () => getMyTurnitinWorkspace(),
    enabled: isAuthenticated,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const jobs = query.state.data?.jobs ?? [];
      return jobs.some((job) =>
        ["uploading", "queued", "processing"].includes(job.status),
      )
        ? 10_000
        : false;
    },
  });

  const canConfigureUpload = isAuthenticated && (view === "submit" || view === "all");
  const uploadProvider = useQuery({
    queryKey: ["turnitin-upload-provider", accountId],
    queryFn: async ({ signal }) => {
      const response = await getMyTurnitinUploadProvider({
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (response?.mode !== "manual" && response?.mode !== "default") {
        throw new Error("Turnitin routing settings are unavailable.");
      }
      return response;
    },
    enabled: isAuthenticated,
    staleTime: 30_000,
    retry: false,
  });
  const [selectedProvider, setSelectedProvider] = useState<TurnitinProvider>();
  const requiresProviderChoice = uploadProvider.data?.mode === "manual";
  const upstreamBalances = useQuery({
    queryKey: ["turnitin-upstream-balances", accountId],
    queryFn: ({ signal }) => getMyTurnitinUpstreamBalances({ signal }),
    enabled: canConfigureUpload && requiresProviderChoice && !!accountId,
    refetchOnMount: "always",
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    gcTime: 0,
  });
  // Even a cached response must match the current authenticated account.
  const balanceData = accountId && upstreamBalances.data?.accountId === accountId && !upstreamBalances.isError
    ? upstreamBalances.data : undefined;
  const providerBalanceLabel = (value: number | null | undefined) => {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value.toLocaleString("en-NG") + " checks";
    return upstreamBalances.isFetching && !balanceData ? "Loading…" : "Unavailable";
  };
  const standardProvider = uploadProvider.data?.mode === "default" ? uploadProvider.data.provider : selectedProvider;
  const showSimilarityBalance = view === "all" || view === "overview";
  const similarityAccount = useQuery({
    queryKey: ["turnitin-similarity-account"],
    queryFn: getMyTurnitinSimilarityAccount,
    enabled: isAuthenticated && (showSimilarityBalance || canConfigureUpload),
    refetchOnMount: "always",
    refetchInterval: (query) => query.state.data?.expiresAt && !query.state.data.expired ? 30_000 : false,
  });
  const canSelectSimilarity = similarityAccount.data?.enabled === true && !similarityAccount.data.expired && !similarityAccount.isError;
  const similaritySelectionUnavailable = checkType === "similarity_only" && !canSelectSimilarity;
  const similarityOnlySelected = canSelectSimilarity && checkType === "similarity_only";
  const provider = similarityOnlySelected && standardProvider !== "turnsdetect_api" ? "turnsdetect" : standardProvider;
  const usesTurnsDetect = provider === "turnsdetect" || provider === "turnsdetect_api";
  const similarityCredits = similarityAccount.data?.availableCredits ?? 0;
  // A failed background refetch (weak mobile network, 8s timeout) keeps the last good data; do not lock the form because of it.
  const uploadSettingsReady = !!provider && settingsProvider === provider && (similarityOnlySelected || !uploadProvider.isError || !!uploadProvider.data);
  const reportPreferences = useQuery({
    queryKey: ["turnitin-report-preferences"],
    queryFn: ({ signal }) => getMyTurnitinReportPreferences({
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    }),
    retry: false,
    enabled: canConfigureUpload && provider === "originality_report",
    staleTime: 60_000,
  });
  useEffect(() => {
    if (!provider || settingsProvider === provider || submitting) return;
    const p = provider === "turnsdetect" ? DEFAULT_TURNSDETECT_UPLOAD_SETTINGS
      : provider === "turnsdetect_api" ? DEFAULT_TURNSDETECT_UPLOAD_SETTINGS : reportPreferences.data;
    if (!p) return;
    setReportView(p.reportView);
    setExcludeBibliography(p.excludeBibliography);
    setExcludeQuotes(p.excludeQuotes);
    setExcludeCitations(p.excludeCitations);
    setExcludeSmallMatches(p.excludeSmallMatches);
    setSmallMatchMode(p.smallMatchMode);
    setSmallMatchThreshold(p.smallMatchThreshold);
    setSettingsProvider(provider);
  }, [provider, reportPreferences.data, settingsProvider, submitting]);

  const postpaidInvoices = useQuery({
    queryKey: ["turnitin-postpaid-invoices"],
    queryFn: () => getMyTurnitinPostpaidInvoiceOverview(),
    enabled: isAuthenticated && workspace.data?.account.billing_mode === "postpaid",
    staleTime: 10_000,
    refetchInterval: 30_000,
  });

  const billingPolicy = postpaidInvoices.data?.policy;
  const isPostpaidForBilling = !similarityOnlySelected && workspace.data?.account.billing_mode === "postpaid";
  const billingUnverified = !!isPostpaidForBilling &&
    (postpaidInvoices.isPending || postpaidInvoices.isError || !billingPolicy);
  const billingPaymentRequired = !!isPostpaidForBilling && !!billingPolicy?.blocked;
  const billingPendingCapacity = !!isPostpaidForBilling && !!billingPolicy?.enforced &&
    !billingPolicy?.manual_override && !billingPaymentRequired &&
    (billingPolicy?.trigger_mode === "files" || billingPolicy?.trigger_mode === "hybrid") &&
    Number(billingPolicy?.charge_count ?? 0) + Number(billingPolicy?.pending_count ?? 0) >=
      Number(billingPolicy?.file_threshold ?? Number.MAX_SAFE_INTEGER);
  const cannotSubmitForBilling = billingUnverified || billingPaymentRequired || billingPendingCapacity;

  const overFileWordLimit = !usesTurnsDetect && wordCount.status === "done" && (wordCount.words ?? 0) > MAX_WORDS_PER_FILE;
  const uploadCredits = similarityOnlySelected ? similarityCredits : workspace.data?.summary.available_credits ?? 0;
  const canSubmitNow = uploadSettingsReady && !!selectedFile && !overFileWordLimit &&
    !similaritySelectionUnavailable && !!workspace.data?.foundationReady &&
    (isPostpaidForBilling || uploadCredits >= selectedFiles.length) && !cannotSubmitForBilling && !submitting;
  useEffect(() => {
    onSubmitStateChange?.(canSubmitNow, submitting, billingPaymentRequired);
  }, [canSubmitNow, submitting, billingPaymentRequired, onSubmitStateChange]);

  const postpaidSettlements = useQuery({
    queryKey: ["turnitin-postpaid-settlements"],
    queryFn: () => getMyTurnitinPostpaidSettlements(),
    enabled:
      isAuthenticated && workspace.data?.account.billing_mode === "postpaid",
    staleTime: 10_000,
  });

  const activeGateway = useQuery({
    queryKey: ["active-gateway"],
    queryFn: () => getActiveGatewayInfo(),
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    if (!isAuthenticated || typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    const callbackFromUrl =
      params.get("reference") ||
      params.get("trxref") ||
      params.get("tx_ref");
    const storedSettlementReference = window.sessionStorage.getItem(
      "turnitin-postpaid-settlement-reference",
    );
    const storedCreditReference = window.sessionStorage.getItem(
      "turnitin-credit-reference",
    );
    const callbackReference =
      callbackFromUrl || storedSettlementReference || storedCreditReference;

    if (!callbackReference) return;

    const isSettlementReference =
      callbackReference.startsWith("TRST-TP-") ||
      callbackReference === storedSettlementReference;

    let cancelled = false;
    setVerifyingPayment(true);
    setPaymentError(null);

    void (async () => {
      if (isSettlementReference) {
        const result = await verifyTurnitinPostpaidSettlement({
          data: { reference: callbackReference },
        });
        if (cancelled) return;

        if (result.status === "confirmed") {
          window.sessionStorage.removeItem(
            "turnitin-postpaid-settlement-reference",
          );
          setPaymentMessage(
            `Postpaid settlement of ${formatNaira(result.amountNgn)} confirmed successfully.`,
          );
          await Promise.all([
            qc.invalidateQueries({ queryKey: ["turnitin-workspace"] }),
            qc.invalidateQueries({
              queryKey: ["turnitin-postpaid-settlements"],
            }),
            qc.invalidateQueries({ queryKey: ["turnitin-postpaid-invoices"] }),
          ]);
        } else if (result.status === "pending") {
          setPaymentMessage(
            "Your Postpaid settlement is still being confirmed by the payment provider.",
          );
        } else {
          window.sessionStorage.removeItem(
            "turnitin-postpaid-settlement-reference",
          );
          setPaymentError(
            "The payment provider did not confirm this Postpaid settlement.",
          );
        }
      } else {
        const result = await verifyTurnitinCreditPurchase({
          data: { reference: callbackReference },
        });
        if (cancelled) return;

        if (result.status === "paid") {
          window.sessionStorage.removeItem("turnitin-credit-reference");
          // Browser half of the Purchase; same event id as the server event so Meta counts it once.
          if (!result.alreadyPaid && result.purchaseId) {
            trackPurchase({
              order_id: result.purchaseId,
              slug: "turnitin",
              name: "Turnitin Checks",
              amount: Number(result.amountNgn ?? 0),
              currency: "NGN",
              event_id: buildEventId("purchase", result.purchaseId),
            });
          }
          setPaymentMessage(
            `${result.quantity} Turnitin credit${result.quantity === 1 ? "" : "s"} added successfully.`,
          );
          await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
        } else if (result.status === "pending") {
          setPaymentMessage(
            "Your payment is still being confirmed. Your credits will appear after verification.",
          );
        } else {
          window.sessionStorage.removeItem("turnitin-credit-reference");
          setPaymentError(
            "The payment provider did not confirm this Turnitin credit purchase.",
          );
        }
      }

      if (params.toString()) {
        window.history.replaceState({}, "", window.location.pathname);
      }
    })()
      .catch((error) => {
        if (cancelled) return;
        setPaymentError(
          error instanceof Error
            ? error.message
            : "Could not verify this Turnitin payment.",
        );
      })
      .finally(() => {
        if (!cancelled) setVerifyingPayment(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, qc]);

  const buyCredits = async () => {
    if (!workspace.data?.foundationReady) {
      setPaymentError("The Turnitin credit system is not ready in this environment.");
      return;
    }

    setBuyingCredits(true);
    setPaymentError(null);
    setPaymentMessage(null);
    try {
      const checkout = await initializeTurnitinCreditPurchase({
        data: { quantity },
      });
      window.sessionStorage.setItem(
        "turnitin-credit-reference",
        checkout.reference,
      );
      window.location.href = checkout.authorization_url;
    } catch (error) {
      setPaymentError(
        error instanceof Error
          ? error.message
          : "Could not start the Turnitin credit payment.",
      );
      setBuyingCredits(false);
    }
  };

  const settlePostpaidBalance = async () => {
    const outstanding = workspace.data?.postpaid.outstanding_ngn ?? 0;
    if (outstanding <= 0) {
      setPaymentError("There is no outstanding Postpaid balance to settle.");
      return;
    }
    setSettlingPostpaid(true);
    setPaymentError(null);
    setPaymentMessage(null);
    try {
      const checkout = await initializeTurnitinPostpaidSettlement({
        data: { amountNgn: outstanding },
      });
      window.sessionStorage.setItem(
        "turnitin-postpaid-settlement-reference",
        checkout.reference,
      );
      window.location.href = checkout.authorization_url;
    } catch (error) {
      setPaymentError(
        error instanceof Error
          ? error.message
          : "Could not start the Postpaid settlement.",
      );
      setSettlingPostpaid(false);
    }
  };

  const reconcileLatestPostpaidPayment = async () => {
    setReconcilingPayment(true);
    setPaymentError(null);
    setPaymentMessage(null);
    try {
      const result = await reconcileLatestTurnitinPostpaidSettlement();
      if (result.status === "confirmed") {
        setPaymentMessage(
          `Postpaid settlement of ${formatNaira(result.amountNgn)} confirmed successfully.`,
        );
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["turnitin-workspace"] }),
          qc.invalidateQueries({
            queryKey: ["turnitin-postpaid-settlements"],
          }),
          qc.invalidateQueries({ queryKey: ["turnitin-postpaid-invoices"] }),
        ]);
      } else if (result.status === "pending") {
        setPaymentMessage(
          "The payment provider still reports this Postpaid settlement as pending.",
        );
      } else if (result.status === "failed") {
        setPaymentError(
          "The payment provider reports the latest Postpaid settlement as failed.",
        );
      } else {
        setPaymentError("No pending Postpaid settlement was found.");
      }
    } catch (error) {
      setPaymentError(
        error instanceof Error
          ? error.message
          : "Could not reconcile the latest Postpaid settlement.",
      );
    } finally {
      setReconcilingPayment(false);
    }
  };

  const reconcileLatestPayment = async () => {
    setReconcilingPayment(true);
    setPaymentError(null);
    setPaymentMessage(null);
    try {
      const result = await reconcileLatestTurnitinCreditPurchase();
      if (result.status === "paid") {
        setPaymentMessage(
          `${result.quantity} Turnitin credit${result.quantity === 1 ? "" : "s"} added successfully.`,
        );
        await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
      } else if (result.status === "pending") {
        setPaymentMessage(
          "Paystack still reports this payment as pending. Please wait a moment and retry.",
        );
      } else if (result.status === "failed") {
        setPaymentError(
          "Paystack reports the latest Turnitin credit payment as failed.",
        );
      } else {
        setPaymentError("No pending Turnitin credit payment was found.");
      }
    } catch (error) {
      setPaymentError(
        error instanceof Error
          ? error.message
          : "Could not reconcile the latest Turnitin credit payment.",
      );
    } finally {
      setReconcilingPayment(false);
    }
  };

  const jobs = workspace.data?.jobs ?? [];
  const hasActiveJobs = jobs.some((job) =>
    ["queued", "processing"].includes(job.status),
  );

  useQuery({
    queryKey: ["turnitin-upstream-sync", hasActiveJobs],
    queryFn: async () => {
      const result = await syncMyTurnitinJobs();
      await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
      return result;
    },
    enabled: isAuthenticated && hasActiveJobs,
    refetchInterval: hasActiveJobs ? 10_000 : false,
    staleTime: 0,
    retry: false,
  });

  const showHistory = view === "all" || view === "history" || view === "overview";
  const history = useQuery({
    queryKey: ["turnitin-workspace", "history", page, pageSize, search.trim(), statusFilter],
    queryFn: () => getMyTurnitinHistoryPage({
      data: { page, pageSize, search: search.trim(), status: statusFilter },
    }),
    enabled: isAuthenticated && showHistory && workspace.data?.foundationReady === true,
    staleTime: 10_000,
  });
  const visibleJobs = history.data?.jobs ?? [];
  const historyCount = history.data?.count ?? 0;
  const pageCount = Math.max(1, Math.ceil(historyCount / pageSize));
  useEffect(() => {
    if (history.data && page >= pageCount) setPage(pageCount - 1);
  }, [history.data, page, pageCount]);

  const onFiles = (files: File[]) => {
    if (submissionPending.current) return;
    if (cannotSubmitForBilling) {
      setFileError(billingPaymentRequired
        ? "Payment is required before another document can be selected."
        : "Please wait until your billing access is available.");
      return;
    }
    if (!files.length) return;
    if (files.length > MAX_TURNITIN_BATCH_FILES) {
      setFileError("Choose up to 5 files at once.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    for (const file of files) {
      const error = validateFile(file);
      if (error) {
        setFileError(`${file.name}: ${error}`);
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
    }
    setFileError(null);
    setSubmitError(null);
    setSubmitMessage(null);
    setSelectedFiles(files);
    setFileProgress(new Map());
    setReportTitle(files.length === 1 ? files[0].name : "");
    startWordCount(files);
  };

  // Count each document separately; limits apply per file, never to the batch total.
  const startWordCount = (files: File[]) => {
    setWordCount({ status: "counting", words: null });
    setFileWords(new Map());
    const pending = (async () => {
      const counts = new Map<File, number | null>();
      for (const file of files) {
        const result = await countDocumentWords(file).catch(() => null);
        counts.set(file, result?.words ?? null);
      }
      return counts;
    })();
    wordCountPromise.current = pending;
    void pending.then((counts) => {
      if (wordCountPromise.current !== pending) return;
      setFileWords(counts);
      const known = [...counts.values()].filter((words): words is number => words != null);
      setWordCount(known.length ? { status: "done", words: Math.max(...known) } : { status: "unavailable", words: null });
    });
  };

  const removeFile = () => {
    setSelectedFiles([]);
    setFileWords(new Map());
    setManualFileWords(new Map());
    setFileProgress(new Map());
    wordCountPromise.current = null;
    setWordCount({ status: "idle", words: null });
    setOverLimitConfirmOpen(false);
    setReportTitle("");
    setFileError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const downloadReport = async (report: TurnitinReportRow) => {
    setDownloadError(null);
    if (!downloadSlots.current.acquire(report.id, report.report_type)) {
      if (!downloadSlots.current.has(report.id)) setDownloadError(`Up to 5 ${report.report_type === "ai" ? "AI" : "Similarity"} reports can download at once. Wait for one to finish.`);
      return;
    }
    setDownloadingReport(downloadSlots.current.snapshot());
    try {
      const result = await getMyTurnitinReportDownload({
        data: { reportId: report.id },
      });

      await downloadTurnitinFile(result);
    } catch (error) {
      setDownloadError(
        error instanceof Error ? error.message : "Could not download this report.",
      );
    } finally {
      downloadSlots.current.release(report.id);
      setDownloadingReport(downloadSlots.current.snapshot());
    }
  };

  const downloadOriginal = async (jobId: string) => {
    setDownloadError(null);
    setDownloadingOriginal(jobId);
    try {
      const result = await getMyTurnitinOriginalDownload({ data: { jobId } });
      await downloadTurnitinFile(result);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "Could not download the original submission.");
    } finally {
      setDownloadingOriginal(null);
    }
  };

  const deleteCheck = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingJob(target.id);
    setDeleteError(null);
    try {
      await deleteMyTurnitinCheck({ data: { jobId: target.id } });
      setDeleteTarget(null);
      await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete this check.");
    } finally {
      setDeletingJob(null);
    }
  };

  const executeChecks = async (confirmedOverLimit = false) => {
    if (requiresProviderChoice && !provider) {
      setSubmitError("Select an upstream provider before submitting.");
      return;
    }
    if (!uploadSettingsReady || !provider) {
      setSubmitError("Report settings could not be loaded. Try again before submitting.");
      return;
    }
    if (similaritySelectionUnavailable) {
      setSubmitError("Similarity Only is unavailable. Review the check type before submitting.");
      return;
    }
    if (cannotSubmitForBilling) {
      setSubmitError(billingPaymentRequired
        ? "Payment required: your postpaid billing limit has been reached. Pay your outstanding balance to submit another file."
        : billingPendingCapacity
          ? "Your remaining file allowance is reserved by processing checks. Review your check history before submitting another file."
          : "Your billing access could not be verified. Retry the billing check before submitting.");
      return;
    }
    if (!selectedFile) {
      setSubmitError("Choose a PDF, DOC or DOCX file first.");
      return;
    }
    const validation = selectedFiles.map(validateFile).find(Boolean);
    if (validation) {
      setSubmitError(validation);
      return;
    }

    const summary = workspace.data?.summary;
    const isPostpaid = isPostpaidForBilling;
    if (!workspace.data?.foundationReady) {
      setSubmitError("The Turnitin workspace is not ready in this environment.");
      return;
    }
    if (!summary || (!isPostpaid && uploadCredits < selectedFiles.length)) {
      const creditLabel = similarityOnlySelected ? "Similarity Only" : "Turnitin check";
      setSubmitError(`You need ${selectedFiles.length} available ${creditLabel} credit${selectedFiles.length === 1 ? "" : "s"} for these files.`);
      return;
    }

    let counts = fileWords;
    if (!similarityOnlySelected && wordCount.status === "counting" && wordCountPromise.current) {
      const pendingCounts = wordCountPromise.current;
      counts = usesTurnsDetect ? await pendingCounts : await Promise.race([
        pendingCounts,
        new Promise<typeof fileWords>((resolve) => setTimeout(() => resolve(fileWords), 20_000)),
      ]);
    }
    const getWordCount = (file: File) => {
      const estimated = counts.get(file);
      return usesTurnsDetect && !estimated ? manualFileWords.get(file) ?? null : estimated ?? null;
    };
    if (usesTurnsDetect && !similarityOnlySelected && selectedFiles.some((file) => getWordCount(file) == null)) {
      setSubmitError("Enter the word count for each file where TopRated could not count the words.");
      return;
    }
    const largest = Math.max(0, ...selectedFiles.map((file) => getWordCount(file) ?? 0));
    if (!usesTurnsDetect && largest > MAX_WORDS_PER_FILE) {
      setSubmitError(
        `This document has about ${largest.toLocaleString()} words. Turnitin only checks files up to ${MAX_WORDS_PER_FILE.toLocaleString()} words, so please split it into smaller files.`,
      );
      return;
    }
    if (!similarityOnlySelected && !confirmedOverLimit && largest > MAX_WORDS_FOR_AI) {
      setOverLimitConfirmOpen(true);
      return;
    }
    setOverLimitConfirmOpen(false);

    setSubmitError(null);
    setSubmitMessage(null);
    let accepted = 0;
    const errors: string[] = [];
    const handled = new Set<File>();
    for (const selectedFile of selectedFiles) {
      setFileProgress((current) => new Map(current).set(selectedFile, "Submitting…"));
      let intent: Awaited<ReturnType<typeof createTurnitinUploadIntent>> | null = null;
      let sourceUploaded = false;

      try {
        intent = await createTurnitinUploadIntent({
          data: {
            expectedProvider: provider,
            checkType: similarityOnlySelected ? "similarity_only" : "ai_similarity",
            wordCount: getWordCount(selectedFile),
            confirmedOverLimit,
            filename: selectedFile.name,
            mimeType: mimeForFile(selectedFile),
            sizeBytes: selectedFile.size,
            options: {
              excludeBibliography,
              excludeQuotes,
              excludeCitations,
              excludeSmallMatches,
              smallMatchMode,
              smallMatchThreshold: excludeSmallMatches ? smallMatchThreshold : null,
              reportView,
              reportTitle: selectedFiles.length === 1 ? (reportTitle.trim() || selectedFile.name) : selectedFile.name,
              authorFirstName: authorFirstName.trim() || null,
              authorLastName: authorLastName.trim() || null,
              reportFormat: null,
              similarityVersion: similarityOnlySelected ? similarityVersion : undefined,
            },
          },
        });

        if (intent.uploadUrl) {
          const uploaded = await fetch(intent.uploadUrl, {
            method: "PUT",
            body: selectedFile,
            credentials: "omit",
            referrerPolicy: "no-referrer",
          });
          if (!uploaded.ok) throw new Error(`Private document upload failed (HTTP ${uploaded.status}).`);
        } else {
          const { error: uploadError } = await supabase.storage
            .from(intent.bucket)
            .uploadToSignedUrl(intent.path, intent.token, selectedFile, {
              contentType: mimeForFile(selectedFile),
            });
          if (uploadError) throw new Error(`Private document upload failed: ${uploadError.message}`);
        }
        sourceUploaded = true;

        await submitTurnitinJob({ data: { jobId: intent.jobId } });
        accepted++;
        handled.add(selectedFile);
        setFileProgress((current) => new Map(current).set(selectedFile, "Accepted"));
      } catch (error) {
        const raw = error instanceof Error ? error.message : "Could not submit this Turnitin check.";
        // A web-server timeout arrives as a whole HTML page; show plain words instead.
        const message = /<html|gateway time-?out/i.test(raw)
          ? "Still processing. Please do not upload this file again."
          : raw;
        errors.push(`${selectedFile.name}: ${message}`);
        setFileProgress((current) => new Map(current).set(selectedFile, "Failed — " + message));
        // Uploaded files must be retried using their existing history job, not a new reservation.
        if (sourceUploaded) handled.add(selectedFile);

        // Only cancel/release when the file never reached our private storage.
        // Once source upload succeeded, the server decides whether failure is
        // explicit (release) or ambiguous (keep reservation + same upload_token).
        if (intent && !sourceUploaded) {
          try {
            await cancelTurnitinUpload({
              data: {
                jobId: intent.jobId,
                reason: "Private source upload failed before upstream submission.",
              },
            });
          } catch {
            /* server-side cleanup is best effort */
          }
        }
      }
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["turnitin-workspace"] }),
      qc.invalidateQueries({ queryKey: ["turnitin-upload-provider"] }),
      qc.invalidateQueries({ queryKey: ["turnitin-upstream-balances", accountId] }),
      qc.invalidateQueries({ queryKey: ["turnitin-similarity-account"] }),
    ]);
    const remaining = selectedFiles.filter((file) => !handled.has(file));
    if (!errors.length) {
      removeFile();
    } else {
      setSelectedFiles(remaining);
      if (remaining.length) startWordCount(remaining);
      else { wordCountPromise.current = null; setWordCount({ status: "idle", words: null }); }
      setSubmitError(errors.join(" ") + " Review check history before retrying any uploaded document.");
    }
    if (requiresProviderChoice) setSelectedProvider(undefined);
    if (accepted) setSubmitMessage(`${accepted} document${accepted === 1 ? "" : "s"} accepted. Processing continues automatically; you can remain on this page.`);
    if (!errors.length) onSubmitSuccess?.();
  };

  const runCheck = async (confirmedOverLimit = false) => {
    if (submissionPending.current) return;
    submissionPending.current = true;
    setSubmitting(true);
    try {
      await executeChecks(confirmedOverLimit);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Could not submit these checks. Review check history before retrying.");
    } finally {
      submissionPending.current = false;
      setSubmitting(false);
    }
  };

  const retrySubmission = async (jobId: string) => {
    setRetryingJob(jobId);
    setSubmitError(null);
    try {
      await submitTurnitinJob({ data: { jobId } });
      setSubmitMessage("Submission retry accepted. Processing will continue automatically.");
      await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "Could not retry this Turnitin check.",
      );
      await qc.invalidateQueries({ queryKey: ["turnitin-workspace"] });
    } finally {
      setRetryingJob(null);
    }
  };

  if (!isAuthenticated) {
    const redirectTo =
      view === "all" ? "/turnitin" : TURNITIN_VIEW_PATH[view];

    return (
      <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
        <div className="grid gap-0 lg:grid-cols-[1.25fr_.75fr]">
          <div className="p-6 sm:p-8">
            <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
              <ShieldCheck className="h-4 w-4" />
              Self-service Turnitin workspace
            </div>
            <h2 className="mt-4 text-2xl font-bold">Check documents from your account</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              Pre-fund your account with any number of check credits, upload PDF, DOC or DOCX
              files, choose your similarity exclusions, and keep your reports in one searchable
              history.
            </p>
            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              <FeatureMini title="₦2,300" text="per document check" />
              <FeatureMini title="7 days" text="credit validity" />
              <FeatureMini title="1 credit" text="per uploaded document" />
            </div>
          </div>
          <div className="flex flex-col justify-center border-t bg-muted/20 p-6 sm:p-8 lg:border-l lg:border-t-0">
            <div className="text-sm font-semibold">Sign in to continue</div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Your credit balance, uploaded files and reports are private to your account.
            </p>
            <Link
              to="/login"
              search={{ redirect: redirectTo }}
              className="mt-5 inline-flex items-center justify-center rounded-lg bg-gradient-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-glow hover:opacity-90"
            >
              Sign in to Turnitin Checks
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const summary = workspace.data?.summary ?? {
    available_credits: 0,
    reserved_credits: 0,
    next_expiry_at: null,
  };
  const foundationReady = workspace.data?.foundationReady ?? true;
  const account = workspace.data?.account ?? {
    billing_mode: "prepaid" as const,
    postpaid_rate_ngn: null,
  };
  const postpaid = workspace.data?.postpaid ?? {
    total_charges: 0,
    unpaid_checks: 0,
    outstanding_ngn: 0,
    paid_ngn: 0,
  };
  const isPostpaid = account.billing_mode === "postpaid";
  const settlements = postpaidSettlements.data ?? [];

  return (
    <div className="space-y-6">
      {!foundationReady ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <div className="font-semibold">Turnitin workspace preview</div>
            <p className="mt-1 text-xs text-muted-foreground">
              The Phase 3 Turnitin database foundation has not been applied in this environment
              yet. The interface is safe to preview, but balances and history remain empty.
            </p>
          </div>
        </div>
      ) : null}

      {isPostpaid && postpaid.outstanding_ngn > 0 &&
        (view !== "submit" || billingPaymentRequired) ? (
        <section className="rounded-xl border bg-card p-4">
          <button
            type="button"
            onClick={() => void settlePostpaidBalance()}
            disabled={settlingPostpaid || verifyingPayment}
            aria-busy={settlingPostpaid}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
          >
            PAY NOW
          </button>
          <button
            type="button"
            onClick={() => void reconcileLatestPostpaidPayment()}
            disabled={reconcilingPayment || settlingPostpaid || verifyingPayment}
            className="ml-3 text-xs font-semibold text-primary underline disabled:opacity-50"
          >
            {reconcilingPayment ? "Verifying payment…" : "Retry payment verification"}
          </button>
          {paymentError && <p role="alert" className="mt-2 text-xs text-destructive">{paymentError}</p>}
          {paymentMessage && <p role="status" className="mt-2 text-xs">{paymentMessage}</p>}
        </section>
      ) : null}

      {(view === "all" || view === "overview") ? (
      <section className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {isPostpaid ? (
          <>
            <StatCard
              icon={ShoppingCart}
              label="Postpaid rate"
              value={
                account.postpaid_rate_ngn == null
                  ? "—"
                  : `${formatNaira(account.postpaid_rate_ngn)} / check`
              }
              hint="Agreed amount per accepted check"
            />
            <StatCard
              icon={Clock3}
              label="Unpaid checks"
              value={String(postpaid.unpaid_checks)}
              hint="Accepted checks awaiting settlement"
            />
            <StatCard
              icon={Coins}
              label="Outstanding"
              value={formatNaira(postpaid.outstanding_ngn)}
              hint="Current Postpaid balance"
            />
            <StatCard
              icon={CalendarClock}
              label="Saved prepaid credits"
              value={String(summary.available_credits)}
              hint="Not consumed while Postpaid is active"
            />
          </>
        ) : (
          <>
            <StatCard
              icon={Coins}
              label="Available credits"
              value={String(summary.available_credits)}
              hint="1 credit = 1 document"
              emphasized
            />
            <StatCard
              icon={Clock3}
              label="Reserved"
              value={String(summary.reserved_credits)}
              hint="Checks waiting for acceptance"
            />
            <StatCard
              icon={CalendarClock}
              label="Next expiry"
              value={
                summary.next_expiry_at
                  ? new Date(summary.next_expiry_at).toLocaleDateString()
                  : "—"
              }
              hint="Unused purchase credits expire after 7 days"
            />
            <StatCard
              icon={ShoppingCart}
              label="Price"
              value={formatNaira(UNIT_PRICE_NGN)}
              hint="per check"
            />
          </>
        )}
      </section>

      ) : null}

      {showSimilarityBalance && similarityAccount.data?.enabled && (
        <section aria-label="Similarity Only balance">
          <StatCard
            icon={Coins}
            label="Similarity Only credits"
            value={String(similarityCredits)}
            hint={similarityAccount.data.expired ? `Expired ${formatDate(similarityAccount.data.expiresAt)}` :
              similarityAccount.data.expiresAt ? `Expires ${formatDate(similarityAccount.data.expiresAt)}` :
                "1 credit = 1 Similarity Only check"}
          />
        </section>
      )}

      {(view === "all" || view === "buy" || view === "submit") ? (
      <section className={view === "all" ? "grid gap-6 xl:grid-cols-[0.8fr_1.2fr]" : "grid gap-6"}>
        {(view === "all" || view === "buy") ? (
        isPostpaid ? (
          <div className="rounded-2xl border bg-card p-6 shadow-card">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-primary/10 p-2.5 text-primary">
                <ShoppingCart className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Postpaid account</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  You do not need to buy prepaid checks while Postpaid is active.
                  Each accepted document is billed at your agreed rate.
                </p>
              </div>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard
                icon={ShoppingCart}
                label="Agreed rate"
                value={
                  account.postpaid_rate_ngn == null
                    ? "—"
                    : `${formatNaira(account.postpaid_rate_ngn)} / check`
                }
                hint="Applied when Originality accepts a new check"
              />
              <StatCard
                icon={Clock3}
                label="Unpaid checks"
                value={String(postpaid.unpaid_checks)}
                hint="Checks not fully settled"
              />
              <StatCard
                icon={Coins}
                label="Outstanding"
                value={formatNaira(postpaid.outstanding_ngn)}
                hint="Current Postpaid balance"
              />
              <StatCard
                icon={CheckCircle2}
                label="Paid"
                value={formatNaira(postpaid.paid_ngn)}
                hint="Allocated to Postpaid checks"
              />
            </div>

            {postpaid.outstanding_ngn > 0 ? (
              <div className="mt-5 rounded-xl border bg-muted/20 p-4">
                <div className="text-sm font-semibold">Settle your balance</div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Settle your entire outstanding balance securely. Partial online payments are not accepted.
                  Your outstanding charges are allocated oldest first after gateway confirmation.
                </p>
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => void settlePostpaidBalance()}
                    disabled={
                      settlingPostpaid ||
                      verifyingPayment ||
                      !foundationReady ||
                      postpaid.outstanding_ngn < 1
                    }
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-gradient-primary px-4 text-sm font-semibold text-primary-foreground shadow-glow hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {settlingPostpaid || verifyingPayment ? (
                      <LoaderCircle className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShoppingCart className="h-4 w-4" />
                    )}
                    {settlingPostpaid
                      ? "Opening payment…"
                      : `Pay ${formatNaira(postpaid.outstanding_ngn)} with ${activeGateway.data?.displayName ?? "payment provider"}`}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void reconcileLatestPostpaidPayment()}
                  disabled={reconcilingPayment || settlingPostpaid || verifyingPayment}
                  className="mt-2 inline-flex items-center gap-2 text-xs font-semibold text-primary hover:underline disabled:opacity-50"
                >
                  {reconcilingPayment ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Retry last Postpaid payment verification
                </button>
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-700">
                <div className="font-semibold">Your Postpaid balance is fully settled.</div>
                <p className="mt-1 text-xs">
                  New accepted checks will appear here automatically at your agreed rate.
                </p>
              </div>
            )}

            {paymentMessage ? (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {paymentMessage}
              </div>
            ) : null}
            {paymentError ? (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {paymentError}
              </div>
            ) : null}

            <div className="mt-5 overflow-hidden rounded-xl border" id="postpaid-invoices">
              <div className="border-b px-4 py-3">
                <div className="text-sm font-semibold">TopRated invoices</div>
                <p className="text-xs text-muted-foreground">View payment status and download a PDF invoice. Full account settlement is required to restore restricted checks.</p>
              </div>
              {postpaidInvoices.data?.invoices?.length ? (
                <div className="divide-y">
                  {postpaidInvoices.data.invoices.map((inv) => (
                    <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                      <div>
                        <strong>{inv.invoiceRef}</strong>
                        <div className="text-xs text-muted-foreground">
                          {inv.fileCount} checks | {new Date(inv.issuedAt).toLocaleDateString()} | {inv.status}
                        </div>
                        <div>Invoiced: {formatNaira(inv.billedNgn)} | Remaining: {formatNaira(inv.outstandingNgn)}</div>
                      </div>
                      <button type="button" className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold"
                        onClick={() => downloadTopRatedInvoice(inv,postpaidInvoices.data?.customerName ?? "",
                          postpaidInvoices.data?.totalOutstandingNgn ?? 0)}>
                        <Download className="h-4 w-4" /> Download invoice PDF
                      </button>
                    </div>
                  ))}
                </div>
              ) : <p className="p-4 text-xs text-muted-foreground">No automatic invoices yet.</p>}
            </div>

            <div className="mt-5 overflow-hidden rounded-xl border">
              <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
                <div>
                  <div className="text-sm font-semibold">Settlement history</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Website and Admin-recorded settlements remain permanently visible.
                  </div>
                </div>
              </div>
              {settlements.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  No Postpaid settlements recorded yet.
                </div>
              ) : (
                <div className="divide-y">
                  {settlements.slice(0, 10).map((row: {
                    id: string;
                    amountNgn: number;
                    allocatedAmountNgn: number;
                    method: string;
                    status: string;
                    confirmedAt: string | null;
                    createdAt: string;
                  }) => (
                    <div
                      key={row.id}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <div className="text-sm font-semibold">
                          {formatNaira(row.amountNgn)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          {row.method.replaceAll("_", " ")} · {formatDate(row.confirmedAt || row.createdAt)}
                        </div>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        <span className="font-semibold capitalize text-foreground">
                          {row.status}
                        </span>
                        {" · "}
                        {formatNaira(row.allocatedAmountNgn)} allocated
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <p className="mt-4 text-xs leading-5 text-muted-foreground">
              Your existing prepaid credits stay on the account and are not consumed
              while Postpaid billing is active.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border bg-card p-6 shadow-card">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-primary/10 p-2.5 text-primary">
                <Coins className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Buy check credits</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Buy any quantity you need. Every paid batch remains valid for seven days.
                </p>
              </div>
            </div>

            <label className="mt-6 block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Number of checks
            </label>
            <div className="mt-2 flex items-center gap-3">
              <input
                type="number"
                min={1}
                max={500}
                value={quantity}
                onChange={(e) =>
                  setQuantity(
                    Math.min(
                      TURNITIN_CREDIT_MAX_QUANTITY,
                      Math.max(1, Math.floor(Number(e.target.value) || 1)),
                    ),
                  )
                }
                className="w-28 rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/30"
              />
              <div className="text-sm text-muted-foreground">
                × {formatNaira(UNIT_PRICE_NGN)}
              </div>
            </div>

            <div className="mt-5 rounded-xl border bg-muted/20 p-4">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">Credits</span>
                <strong>{quantity}</strong>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 border-t pt-3">
                <span className="font-semibold">Total</span>
                <strong className="text-xl">
                  {formatNaira(quantity * UNIT_PRICE_NGN)}
                </strong>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void buyCredits()}
              disabled={buyingCredits || verifyingPayment || !foundationReady}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-glow hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buyingCredits || verifyingPayment ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <ShoppingCart className="h-4 w-4" />
              )}
              {buyingCredits
                ? "Opening payment…"
                : verifyingPayment
                  ? "Confirming payment…"
                  : `Pay ${formatNaira(quantity * UNIT_PRICE_NGN)} with ${activeGateway.data?.displayName ?? "payment provider"}`}
            </button>
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              One-time payment only. Credits are added after verified payment and remain
              valid for seven days. Existing tool subscriptions are not used.
            </p>
            <button
              type="button"
              onClick={() => void reconcileLatestPayment()}
              disabled={reconcilingPayment || buyingCredits || verifyingPayment}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-input px-4 py-2 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {reconcilingPayment ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              {reconcilingPayment
                ? "Checking Paystack…"
                : "Retry last payment verification"}
            </button>
            {paymentMessage ? (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {paymentMessage}
              </div>
            ) : null}
            {paymentError ? (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {paymentError}
              </div>
            ) : null}
          </div>
        )
      ) : null}

      {(view === "all" || view === "submit") && (!billingPaymentRequired || canSelectSimilarity || similaritySelectionUnavailable) ? (
        <div className={compactSubmit ? "rounded-xl border bg-card p-3 sm:p-4" : "rounded-2xl border bg-card p-6 shadow-card"}>
          {billingPendingCapacity ? (
            <div role="alert" className="mb-5 rounded-xl border border-amber-500/40 bg-amber-50 p-4 text-sm text-amber-950">
              <strong>File allowance currently reserved</strong>
              <p className="mt-2">Your pending checks have used the available file slots.
                Check your processing history; payment is due only when successful checks reach the billing threshold.</p>
            </div>
          ) : billingUnverified ? (
            <div role="status" className="mb-5 rounded-xl border p-4 text-sm">
              <strong>Checking billing access</strong>
              <p className="mt-2 text-muted-foreground">
                {postpaidInvoices.isError
                  ? "We could not verify your billing status. No file will be submitted."
                  : "Please wait while we confirm your billing access."}
              </p>
              {postpaidInvoices.isError && <button type="button"
                onClick={() => void postpaidInvoices.refetch()}
                className="mt-3 rounded-lg border px-3 py-2 font-semibold">Retry billing check</button>}
            </div>
          ) : null}
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-primary/10 p-2.5 text-primary">
              <UploadCloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Upload document</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Up to 5 files · PDF, DOC or DOCX · file must be under 100 MB · one accepted document uses one credit.
              </p>
            </div>
          </div>

          {requiresProviderChoice && !similarityOnlySelected && (
            <div className="mt-4">
              <label htmlFor="turnitin-upstream-provider" className="text-sm font-semibold">Upstream provider</label>
              <ProviderSelect.Root
                required
                disabled={submitting || overLimitConfirmOpen}
                value={selectedProvider ?? "none"}
                onValueChange={(value) => {
                  setSelectedProvider(value === "originality_report" || value === "turnsdetect" || value === "turnsdetect_api" ? value : undefined);
                  setSettingsProvider(undefined);
                  setCheckType("ai_similarity");
                  setSubmitError(null);
                }}
              >
                <ProviderSelect.Trigger id="turnitin-upstream-provider"
                  className="mt-1.5 flex w-full items-center justify-between rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-50">
                  <ProviderSelect.Value />
                  <ProviderSelect.Icon asChild><ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /></ProviderSelect.Icon>
                </ProviderSelect.Trigger>
                <ProviderSelect.Portal>
                  <ProviderSelect.Content position="popper" sideOffset={4}
                    className="z-[100] min-w-[var(--radix-select-trigger-width)] max-h-[var(--radix-select-content-available-height)] overflow-y-auto rounded-lg border bg-popover text-popover-foreground shadow-md">
                    <ProviderSelect.Viewport className="p-1">
                      <ProviderSelect.Item value="none" className="flex cursor-pointer items-center rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground">
                        <ProviderSelect.ItemText>None · select a provider</ProviderSelect.ItemText>
                      </ProviderSelect.Item>
                      {([
                        { value: "originality_report", label: "Originality.report", balance: balanceData?.originality },
                        { value: "turnsdetect", label: "TurnsDetect", balance: balanceData?.turnsDetect },
                      ] as const).map(({ value, label, balance }) => (
                        <ProviderSelect.Item key={value} value={value}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-semibold">
                          <ProviderSelect.ItemText>{label}</ProviderSelect.ItemText>
                          {accountId && <span className="shrink-0 text-right text-xs font-medium tabular-nums text-muted-foreground">{providerBalanceLabel(balance)}</span>}
                        </ProviderSelect.Item>
                      ))}
                      {uploadProvider.data?.mode === "manual" && uploadProvider.data.turnsDetectApiConfigured && (
                         <ProviderSelect.Item value="turnsdetect_api" className="flex cursor-pointer items-center rounded-md px-2 py-2 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-semibold">
                           <ProviderSelect.ItemText>TurnsDetect API</ProviderSelect.ItemText>
                           {accountId && <span className="ml-auto shrink-0 pl-3 text-right text-xs font-medium tabular-nums text-muted-foreground">{providerBalanceLabel(balanceData?.turnsDetectApi)}</span>}
                         </ProviderSelect.Item>
                       )}
                    </ProviderSelect.Viewport>
                  </ProviderSelect.Content>
                </ProviderSelect.Portal>
              </ProviderSelect.Root>
            </div>
          )}

          {similaritySelectionUnavailable && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              Similarity Only is unavailable.{" "}
              <button type="button" className="underline" onClick={() => setCheckType("ai_similarity")}>
                Switch to AI + Similarity
              </button>
            </p>
          )}
          {canSelectSimilarity && (
            <fieldset disabled={submitting} className="mt-5">
              <legend className="text-sm font-semibold">Check type</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {CHECK_TYPES.map((type) => (
                  <label key={type.value} className="flex cursor-pointer items-start gap-2 rounded-xl border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input
                      type="radio"
                      name="turnitin-check-type"
                      value={type.value}
                      checked={type.value === checkType}
                      onChange={() => setCheckType(type.value)}
                      className="mt-1 accent-primary"
                    />
                    <span>
                      <span className="block text-sm font-semibold">{type.label}</span>
                      <span className="text-xs text-muted-foreground">{type.description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Similarity Only balance: <strong>{similarityCredits} {similarityCredits === 1 ? "credit" : "credits"}</strong>.
                Choose Similarity Only for files over 30,000 words.
              </p>
            </fieldset>
          )}

          {similarityOnlySelected && (
            <fieldset disabled={submitting} className="mt-4">
              <legend className="text-sm font-semibold">Similarity report version</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {TURNSDETECT_SIMILARITY_VERSIONS.map((version) => (
                  <label key={version} className="flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input
                      type="radio"
                      name="turnitin-similarity-version"
                      value={version}
                      checked={version === similarityVersion}
                      onChange={() => setSimilarityVersion(version)}
                      className="accent-primary"
                    />
                    {version === "classic" ? "Classic version" : "New version"}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <input
            ref={fileInputRef}
            disabled={cannotSubmitForBilling || submitting}
            multiple
            type="file"
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="hidden"
            onChange={(e) => onFiles(Array.from(e.target.files ?? []))}
          />

          {selectedFile ? (
            <div>
              {selectedFiles.map((file, index) => (
              <div key={index} className="mt-5 flex items-center justify-between gap-3 rounded-xl border bg-muted/20 p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <FileText className="h-5 w-5 shrink-0 text-primary" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{cleanName(file)}</div>
                    <div className="text-xs text-muted-foreground">
                      {(file.size / 1024 / 1024).toFixed(2)} MB
                      {wordCount.status === "counting"
                        ? " · counting words…"
                        : fileWords.get(file) != null
                          ? ` · about ${fileWords.get(file)!.toLocaleString()} words`
                          : wordCount.status === "unavailable"
                            ? " · word count unavailable for this file"
                            : ""}
                    </div>
                    {usesTurnsDetect && !similarityOnlySelected && wordCount.status !== "counting" && !fileWords.get(file) && (
                      <label className="mt-2 block text-xs font-medium">
                        Enter word count for this file
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={manualFileWords.get(file) ?? ""}
                          disabled={submitting}
                          onChange={(event) => {
                            const words = event.target.valueAsNumber;
                            setManualFileWords((current) => {
                              const next = new Map(current);
                              if (Number.isSafeInteger(words) && words > 0) next.set(file, words);
                              else next.delete(file);
                              return next;
                            });
                          }}
                          className="mt-1 block w-32 rounded-md border border-input bg-background px-2 py-1"
                        />
                      </label>
                    )}
                    {fileProgress.get(file) ? <div role="status" className="text-xs text-muted-foreground">{fileProgress.get(file)}</div> : null}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    const remaining = selectedFiles.filter((_, i) => i !== index);
                    if (!remaining.length) removeFile();
                    else { setSelectedFiles(remaining); startWordCount(remaining); }
                  }}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={"Remove " + file.name}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              ))}
            </div>
          ) : (
            <button
              type="button"
              disabled={cannotSubmitForBilling || submitting}
              onClick={() => { if (!cannotSubmitForBilling) fileInputRef.current?.click(); }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!cannotSubmitForBilling) onFiles(Array.from(e.dataTransfer.files ?? []));
              }}
              className={`mt-4 flex w-full flex-col items-center justify-center rounded-xl border border-dashed px-4 text-center transition hover:border-primary/50 hover:bg-primary/[0.02] ${compactSubmit ? "py-6" : "py-10"}`}
            >
              <UploadCloud className="h-7 w-7 text-primary" />
              <span className="mt-3 text-sm font-semibold">Choose up to 5 documents</span>
              <span className="mt-1 text-xs text-muted-foreground">
                or drag and drop them here
              </span>
            </button>
          )}

          {selectedFile && overFileWordLimit ? (
            <p role="alert" className="mt-2 flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-xs leading-5 text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Over 50,000 words: Turnitin cannot check files this long. Please split the document into parts of 50,000 words or fewer.
            </p>
          ) : !similarityOnlySelected && selectedFiles.some(
            (file) => (fileWords.get(file) || manualFileWords.get(file) || 0) > MAX_WORDS_FOR_AI,
          ) ? (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs leading-5 text-amber-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              AI reports are unavailable for documents over 30,000 words. The normal charge applies to each accepted document.
            </p>
          ) : null}

          {fileError ? (
            <p className="mt-2 flex items-center gap-1 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5" /> {fileError}
            </p>
          ) : null}

          <div className="mt-5 rounded-xl border bg-muted/20 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-primary" />
              Submission details
            </div>
            <div className="mt-4 grid gap-4">
              <label className="block">
                <span className="text-xs font-medium">Title{selectedFiles.length > 1 ? " (each file uses its filename)" : ""}</span>
                <input
                  type="text"
                  disabled={selectedFiles.length > 1 || submitting}
                  value={reportTitle}
                  maxLength={500}
                  onChange={(e) => setReportTitle(e.target.value)}
                  placeholder="Defaults to the file name"
                  className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-medium">Author first name</span>
                  <input
                    type="text"
                    value={authorFirstName}
                    maxLength={200}
                    onChange={(e) => setAuthorFirstName(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium">Author last name</span>
                  <input
                    type="text"
                    value={authorLastName}
                    maxLength={200}
                    onChange={(e) => setAuthorLastName(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </label>
              </div>
              <p className="text-[11px] leading-5 text-muted-foreground">
                The report provider uses this title and author name to generate the report. Default author: Top Rated Writing Services.
              </p>
            </div>
          </div>

          {!uploadSettingsReady && (!requiresProviderChoice || provider) && (
            <p role="status" className="mt-5 text-sm text-muted-foreground">
              {(!similarityOnlySelected && uploadProvider.isError && !uploadProvider.data) || (provider === "originality_report" && reportPreferences.isError && !reportPreferences.data) ? (
                <>
                  Could not load report settings.{" "}
                  <button type="button" className="underline" onClick={() => {
                    void uploadProvider.refetch();
                    if (provider === "originality_report") void reportPreferences.refetch();
                  }}>Try again</button>
                </>
              ) : "Loading report settings…"}
            </p>
          )}
          <fieldset disabled={submitting} hidden={!uploadSettingsReady}>
            <div className={similarityOnlySelected ? "hidden" : "mt-5"}>
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {usesTurnsDetect ? "Report view" : "Similarity report view"}
                </div>
                <div className="text-[11px] text-muted-foreground">Choose how your report looks</div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={reportView === "sources"}
                  onClick={() => setReportView("sources")}
                  className={`rounded-xl border p-4 text-left transition ${
                    reportView === "sources"
                      ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                      : "bg-background/50 hover:border-primary/40"
                  }`}
                >
                  <div className="text-sm font-semibold">{usesTurnsDetect ? "Turnitin Originality" : "Sources"}</div>
                  {!usesTurnsDetect && (
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Classic layout with numbered, colour-coded sources.
                    </p>
                  )}
                </button>
                <button
                  type="button"
                  aria-pressed={reportView === "match_groups"}
                  onClick={() => setReportView("match_groups")}
                  className={`rounded-xl border p-4 text-left transition ${
                    reportView === "match_groups"
                      ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                      : "bg-background/50 hover:border-primary/40"
                  }`}
                >
                  <div className="text-sm font-semibold">{usesTurnsDetect ? "Class view" : "Match groups"}</div>
                  {!usesTurnsDetect && (
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Highlights coloured by match group, with the group icon beside every source.
                    </p>
                  )}
                </button>
              </div>
            </div>

            <details className="group mt-4 rounded-xl border bg-muted/20" open={usesTurnsDetect || undefined}>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-primary" /> Advanced Options</span>
                <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="grid gap-2 border-t p-3">
                <OptionToggle
                  checked={excludeBibliography}
                  onChange={setExcludeBibliography}
                  label="Exclude bibliography"
                  description="Reference lists and reference entries."
                />
                <OptionToggle
                  checked={excludeQuotes}
                  onChange={setExcludeQuotes}
                  label="Exclude quotes"
                  description="Text inside quotation marks."
                />
                <OptionToggle
                  checked={excludeCitations}
                  onChange={setExcludeCitations}
                  label="Exclude cited text"
                  description="In-text citations such as (Smith, 2019)."
                />
                <OptionToggle
                  checked={excludeSmallMatches}
                  onChange={setExcludeSmallMatches}
                  label="Exclude small matches"
                  description={usesTurnsDetect ? "Ignore matches below a word count." : "Ignore matches below a word count, or sources below a percentage."}
                />
              </div>

            {excludeSmallMatches ? (
              <div className="mt-4 grid gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_140px]">
                <div>
                  <label className="text-xs font-medium">Small-match threshold</label>
                  <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                    {usesTurnsDetect ? "Ignore matches below the selected word count." : "Ignore matches below the selected word count or percentage."}
                  </p>
                </div>
                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <input
                    type="number"
                    min={smallMatchMode === "percent" ? 1 : 8}
                    max={smallMatchMode === "percent" ? 50 : 200}
                    value={smallMatchThreshold}
                    onChange={(e) => {
                      const min = smallMatchMode === "percent" ? 1 : 8;
                      const max = smallMatchMode === "percent" ? 50 : 200;
                      setSmallMatchThreshold(
                        Math.min(max, Math.max(min, Math.floor(Number(e.target.value) || min))),
                      );
                    }}
                    className="min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm"
                  />
                  <select
                    value={smallMatchMode}
                    onChange={(e) => {
                      const mode = e.target.value === "percent" ? "percent" : "words";
                      setSmallMatchMode(mode);
                      setSmallMatchThreshold((current) =>
                        mode === "percent"
                          ? Math.min(50, Math.max(1, current))
                          : Math.min(200, Math.max(8, current)),
                      );
                    }}
                    className="rounded-md border border-input bg-background px-2 py-2 text-xs"
                  >
                    <option value="words">words</option>
                    {!usesTurnsDetect && <option value="percent">%</option>}
                  </select>
                </div>
              </div>
            ) : null}
            </details>
          </fieldset>

          <div hidden={similarityOnlySelected} className="mt-5 rounded-xl border border-blue-500/30 bg-blue-500/5 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="h-4 w-4 text-blue-700" />
              Requirements for AI Detection
            </div>
            <ul className="mt-3 space-y-2 text-xs leading-5 text-muted-foreground">
              <li><strong className="text-foreground">File size:</strong> must be below 100 MB.</li>
              <li><strong className="text-foreground">Length:</strong> at least 300 words in paragraph format.</li>
              <li><strong className="text-foreground">Maximum:</strong> 30,000 words for AI detection.</li>
              <li><strong className="text-foreground">Language:</strong> English, Spanish, or Japanese.</li>
            </ul>
            <div className="mt-3 border-t pt-3 text-[11px] leading-5 text-muted-foreground">
              <strong className="text-foreground">Privacy:</strong> your source file is stored privately.
            </div>
          </div>

          <div className="mt-4 rounded-xl border bg-muted/20 p-4 text-sm">
            <strong>
              {similarityOnlySelected
                ? "Each accepted document uses one Similarity Only credit."
                : isPostpaid
                ? selectedFiles.length > 1
                  ? `These ${selectedFiles.length} checks will add ${formatNaira((account.postpaid_rate_ngn ?? 0) * selectedFiles.length)} to your Postpaid balance if all documents are accepted.`
                  : `This check will add ${formatNaira(account.postpaid_rate_ngn ?? 0)} to your Postpaid balance after the provider accepts the document.`
                : selectedFiles.length > 1
                  ? `These checks will use ${selectedFiles.length} credits, one per accepted document.`
                  : usesTurnsDetect
                    ? "This check will use 1 credit after TurnsDetect accepts the document."
                    : "This check will use 1 credit after Originality Reports accepts the document."}
            </strong>
            <div className="mt-1 text-xs text-muted-foreground">
              {similarityOnlySelected ? (
                similarityAccount.data?.expired ? (
                  <>Your Similarity Only credits have expired.</>
                ) : (
                  <>You have {similarityCredits} separate Similarity Only {similarityCredits === 1 ? "credit" : "credits"} available.
                    {similarityAccount.data?.expiresAt && ` Credits expire ${new Date(similarityAccount.data.expiresAt).toLocaleString()}.`}
                  </>
                )
              ) : isPostpaid ? (
                <>
                  No prepaid credit is required. You currently have {postpaid.unpaid_checks} unpaid
                  check{postpaid.unpaid_checks === 1 ? "" : "s"} with an outstanding balance of{" "}
                  {formatNaira(postpaid.outstanding_ngn)}.
                </>
              ) : (
                <>
                  You currently have {summary.available_credits} available credit
                  {summary.available_credits === 1 ? "" : "s"}.
                </>
              )}{" "}
              {!similarityOnlySelected && (
                <>If AI detection is unavailable because a document does not meet the AI requirements,
                  a completed similarity report is still a completed check.</>
              )}
            </div>
          </div>

          <button
            type="button"
            ref={submitButtonRef}
            tabIndex={compactSubmit ? -1 : undefined}
            aria-hidden={compactSubmit || undefined}
            onClick={() => void runCheck()}
            disabled={
              submitting ||
              !uploadSettingsReady ||
              !selectedFile ||
              !foundationReady ||
              cannotSubmitForBilling ||
              overFileWordLimit ||
              similaritySelectionUnavailable ||
              (!isPostpaidForBilling && uploadCredits < selectedFiles.length)
            }
            className={compactSubmit ? "sr-only" : "mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-glow hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"}
          >
            {submitting ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {submitting ? "Submitting…" : "Run Turnitin check"}
          </button>
          <AlertDialog open={overLimitConfirmOpen} onOpenChange={(open) => { if (!submitting) setOverLimitConfirmOpen(open); }}>
            <AlertDialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-xl">
              <AlertDialogHeader>
                <AlertDialogTitle>No AI report for this document</AlertDialogTitle>
                <AlertDialogDescription>
                  AI reports are unavailable for documents over 30,000 words.
                  A completed report counts as a successful check.
                  Each accepted document still uses one check at the normal price
                  {isPostpaid ? " on your Postpaid account" : " (1 credit)"}.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={(e) => { e.preventDefault(); setOverLimitConfirmOpen(false); void runCheck(true); }}>
                  Continue without AI report
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {submitMessage ? (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {submitMessage}
            </div>
          ) : null}
          {submitError ? (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {submitError}
            </div>
          ) : null}
        </div>
        ) : null}
      </section>
      ) : null}

      {showHistory ? (
      <section id="turnitin-check-history" className="scroll-mt-24 overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-4 pt-5 sm:px-5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-primary">Check history</h2>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">{historyCount}</span>
          </div>
          {view === "overview" && isAuthenticated ? (
            <TurnitinReportSettingsButton isAuthenticated={isAuthenticated} />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 px-4 pb-4 sm:px-5">
            <label className="relative block w-full sm:max-w-sm sm:flex-1">
              <span className="sr-only">Search document name</span>
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                type="search"
                value={search}
                maxLength={255}
                onChange={(e) => { setSearch(e.target.value); setPage(0); }}
                placeholder="Search document name"
                className="w-full rounded-lg border border-input bg-background py-2 pl-9 pr-3 text-sm outline-none focus:border-turnitin-violet focus:ring-2 focus:ring-turnitin-violet/20"
              />
            </label>
            <label className="flex-1 sm:flex-none">
              <span className="sr-only">Filter checks by status</span>
              <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as typeof statusFilter); setPage(0); }}
                className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:border-turnitin-violet focus:ring-2 focus:ring-turnitin-violet/20">
                <option value="all">All statuses</option>
                <option value="completed">Completed</option>
                <option value="processing">In progress</option>
                <option value="failed">Failed</option>
              </select>
            </label>
            <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
              Checks per page
              <select value={pageSize}
                onChange={(event) => { setPageSize(Number(event.target.value) as typeof pageSize); setPage(0); }}
                className="rounded-lg border border-input bg-background px-2 py-2 text-sm text-foreground">
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>
        </div>

        {workspace.isLoading || history.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" /> Loading checks…
          </div>
        ) : workspace.isError || history.isError ? (
          <div className="p-8 text-center text-sm text-destructive">
            Could not load your Turnitin history. Please refresh and try again.
          </div>
        ) : visibleJobs.length === 0 ? (
          <div className="p-10 text-center">
            <FileCheck2 className="mx-auto h-7 w-7 text-muted-foreground" />
            <p className="mt-3 text-sm font-medium">
              {search || statusFilter !== "all" ? "No checks match your filters." : "No checks yet."}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Completed and processing documents will appear here.
            </p>
            {search || statusFilter !== "all" ? (
              <button type="button" onClick={() => { setSearch(""); setStatusFilter("all"); setPage(0); }} className="mt-3 text-sm font-semibold text-turnitin-violet hover:underline">Clear filters</button>
            ) : onOpenSubmit ? (
              <button type="button" onClick={onOpenSubmit} className="mt-3 text-xs font-semibold text-primary hover:underline">
                Submit your first document
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[900px] table-fixed text-sm">
                <colgroup>
                  <col className="w-[30%]" />
                  <col className="w-[11%]" />
                  <col className="w-[11%]" />
                  <col className="w-[14%]" />
                  <col className="w-[14%]" />
                  <col className="w-[20%]" />
                </colgroup>
                <thead className="border-t bg-turnitin-violet-soft/50 text-left text-sm font-medium text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-2 py-3">Similarity</th>
                    <th className="px-2 py-3">AI</th>
                    <th className="px-2 py-3">Status</th>
                    <th className="px-2 py-3 text-right">Submitted</th>
                    <th className="px-2 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleJobs.map((job) => (
                    <HistoryRow
                      key={job.id}
                      job={job}
                      downloadingReport={downloadingReport}
                      onDownload={downloadReport}
                      downloadingOriginal={downloadingOriginal}
                      onDownloadOriginal={downloadOriginal}
                      retryingJob={retryingJob}
                      onRetry={retrySubmission}
                      onDelete={(row) => { setDeleteError(null); setDeleteTarget(row); }}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            <div className="divide-y md:hidden">
              {visibleJobs.map((job) => (
                <HistoryCard
                  key={job.id}
                  job={job}
                  downloadingReport={downloadingReport}
                  onDownload={downloadReport}
                      downloadingOriginal={downloadingOriginal}
                      onDownloadOriginal={downloadOriginal}
                  retryingJob={retryingJob}
                  onRetry={retrySubmission}
                  onDelete={(row) => { setDeleteError(null); setDeleteTarget(row); }}
                />
              ))}
            </div>
          </>
        )}

        {visibleJobs.length > 0 && (
          <nav aria-label="Check history pages" className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 sm:px-5">
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {page * pageSize + 1}–{page * pageSize + visibleJobs.length} of {historyCount} checks
            </span>
            <div className="flex gap-2">
              <button type="button" disabled={page === 0}
                onClick={() => setPage(page - 1)}
                className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">Previous</button>
              <button type="button" disabled={page + 1 >= pageCount}
                onClick={() => setPage(page + 1)}
                className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">Next</button>
            </div>
          </nav>
        )}

        <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !deletingJob) { setDeleteTarget(null); setDeleteError(null); } }}>
          <AlertDialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-xl">
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this check?</AlertDialogTitle>
              <AlertDialogDescription>
                Remove "{deleteTarget?.display_name || deleteTarget?.original_filename}" from your check history and stop future report downloads. This cannot be undone. Credit and Postpaid billing records will remain.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError ? <p role="alert" className="text-sm text-destructive">{deleteError}</p> : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={!!deletingJob}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={!!deletingJob}
                className="bg-red-600 text-white hover:bg-red-700"
                onClick={(e) => { e.preventDefault(); void deleteCheck(); }}
              >
                {deletingJob ? "Deleting…" : "Delete check"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {downloadError ? (
          <div className="m-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {downloadError}
          </div>
        ) : null}
      </section>      ) : null}

    </div>
  );
}

function FeatureMini({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-xl border bg-muted/20 p-4">
      <div className="font-bold">{title}</div>
      <div className="mt-1 text-xs text-muted-foreground">{text}</div>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  emphasized = false,
}: {
  icon: typeof Coins;
  label: string;
  value: string;
  hint: string;
  emphasized?: boolean;
}) {
  return (
    <div className={`rounded-xl border bg-card px-3 py-3 shadow-sm sm:px-4 ${emphasized ? "border-t-[3px] border-t-turnitin-violet" : ""}`}>
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{label}</span>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-turnitin-violet-soft text-turnitin-violet"><Icon className="h-4 w-4" /></span>
      </div>
      <div className={`mt-1 text-xl font-bold leading-tight tracking-tight ${emphasized ? "text-turnitin-violet" : "text-primary"}`}>{value}</div>
      <div className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</div>
    </div>
  );
}

function OptionToggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border bg-background/50 p-3 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
      />
      <span>
        <span className="block">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}

function Score({
  value,
  unavailable,
  asterisk = false,
  inPdf = false,
}: {
  value: number | null;
  unavailable?: string | null;
  asterisk?: boolean;
  inPdf?: boolean;
}) {
  if (value != null) {
    const scoreColour = value >= 60 ? "text-red-700" : value >= 30 ? "text-amber-700" : "text-emerald-700";
    return <span className={`text-base font-bold ${scoreColour}`}>{Number(value).toFixed(0)}%</span>;
  }
  if (asterisk) {
    return <span className="font-bold text-emerald-600 dark:text-emerald-400" aria-label="Originality AI score: asterisk percent">*%</span>;
  }
  if (unavailable) {
    return <span className="text-xs text-muted-foreground">Unavailable</span>;
  }
  return <span className="text-muted-foreground">{inPdf ? "In PDF" : "—"}</span>;
}

function reportFor(job: TurnitinJobRow, type: "similarity" | "ai") {
  return job.reports.find((report) => report.report_type === type);
}

function ReportButton({
  report,
  label,
  downloadingReport,
  onDownload,
}: {
  report: TurnitinReportRow | undefined;
  label: string;
  downloadingReport: ReadonlySet<string>;
  onDownload: (report: TurnitinReportRow) => void;
}) {
  if (!report || report.status !== "available") return null;
  const pending = downloadingReport.has(report.id);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => void onDownload(report)}
      className="inline-flex items-center gap-1 rounded-md border border-turnitin-violet-border bg-background px-1.5 py-1 text-xs font-semibold text-turnitin-violet transition hover:bg-turnitin-violet-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-turnitin-violet disabled:opacity-50"
    >
      {pending ? (
        <LoaderCircle className="h-3 w-3 animate-spin" />
      ) : (
        <Download className="h-3 w-3" />
      )}
      {label}
    </button>
  );
}

function HistorySubmittedDate({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-xs text-muted-foreground">—</span>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <time dateTime={value} className="block whitespace-nowrap text-sm leading-5 text-muted-foreground">
      <span className="block text-foreground">{date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })}</span>
      <span className="block text-xs">{date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
    </time>
  );
}

function HistoryDownloadMenu({ job, downloadingReport, onDownload, downloadingOriginal, onDownloadOriginal }: {
  job: TurnitinJobRow;
  downloadingReport: ReadonlySet<string>;
  onDownload: (report: TurnitinReportRow) => void;
  downloadingOriginal: string | null;
  onDownloadOriginal: (jobId: string) => void;
}) {
  const pending = downloadingOriginal === job.id || job.reports.some(r => downloadingReport.has(r.id));
  const separateSimilarityCheck = isTurnsDetectSimilarityOnly(job) && job.similarity_billing !== false;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={"Actions for " + (job.display_name || job.original_filename)}
          className="inline-flex items-center gap-1 rounded-md border border-input bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50">
          {pending ? <LoaderCircle className="h-3 w-3 animate-spin" /> : null}
          {pending ? "Preparing…" : "Actions"} <ChevronDown className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={!job.source_storage_path || downloadingOriginal === job.id} onSelect={() => onDownloadOriginal(job.id)}>
          <Download /> Download original submission
        </DropdownMenuItem>
        {!job.source_storage_path ? <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">Original file no longer available</DropdownMenuLabel> : null}
        {!separateSimilarityCheck && <DropdownMenuSeparator />}
        {!separateSimilarityCheck && (["similarity", "ai"] as const).map(type => {
          const report = reportFor(job, type);
          return <DropdownMenuItem key={type} disabled={report?.status !== "available" || downloadingReport.has(report?.id ?? "")} onSelect={() => { if (report) onDownload(report); }}>
            {downloadingReport.has(report?.id ?? "") ? <LoaderCircle className="animate-spin" /> : <Download />} Download {type === "ai" ? "AI" : "Similarity"} report
          </DropdownMenuItem>;
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LongFileAiUnavailable() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Why is the AI report unavailable?"
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-lg font-semibold text-muted-foreground hover:bg-muted data-[state=open]:bg-primary/10 data-[state=open]:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          *
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Why the AI report is unavailable"
        side="top"
        sideOffset={8}
        collisionPadding={12}
        className="max-w-[calc(100vw-2rem)] p-3 text-sm"
      >
        <PopoverArrow aria-hidden="true" width={12} height={7} className="fill-popover drop-shadow-sm" />
        AI report not available because file is over 30,000 words.
      </PopoverContent>
    </Popover>
  );
}

function HistoryProviderLabel({ provider }: { provider: TurnitinJobRow["upstream_provider"] }) {
  const label = provider === "originality_report" ? "Originality.report"
    : provider === "turnsdetect_api" ? "TurnsDetect API"
    : provider === "turnsdetect" ? "TurnsDetect" : null;
  if (!label) return null;
  return (
    <abbr
      title={label}
      aria-label={label}
      className={`mt-0.5 inline-block rounded px-1.5 text-[10px] font-medium no-underline ${
        provider === "turnsdetect_api" ? "bg-turnitin-violet-soft text-primary" : "bg-muted text-muted-foreground"}`}
    >
      {provider === "originality_report" ? "OR" : provider === "turnsdetect_api" ? "TDA" : "TD"}
    </abbr>
  );
}

function HistoryRow({
  job, downloadingReport, onDownload, downloadingOriginal, onDownloadOriginal, retryingJob, onRetry, onDelete,
}: {
  job: TurnitinJobRow;
  downloadingReport: ReadonlySet<string>;
  onDownload: (report: TurnitinReportRow) => void;
  downloadingOriginal: string | null;
  onDownloadOriginal: (jobId: string) => void;
  retryingJob: string | null;
  onRetry: (jobId: string) => void;
  onDelete: (job: TurnitinJobRow) => void;
}) {
  const similarity = reportFor(job, "similarity");
  const similarityOnly = isTurnsDetectSimilarityOnly(job);
  const longFileFallback = similarityOnly && job.similarity_billing === false;
  const separateSimilarityCheck = similarityOnly && !longFileFallback;
  const ai = similarityOnly ? undefined : reportFor(job, "ai");
  const showLongFileAiNotice = longFileFallback ||
    (!separateSimilarityCheck && job.ai_percentage == null && ai?.status !== "available" &&
      job.ai_unavailable_reason === "AI writing detection is unavailable for documents over 30,000 words.");
  const canRetry = job.status === "uploading" &&
    (job.billing_mode === "postpaid" || job.credit_state === "reserved") &&
    !!job.upstream_last_error;
  return (
    <tr className="border-t transition-colors hover:bg-turnitin-violet-soft/40">
      <td className="max-w-[300px] px-4 py-3">
        <div className="break-words font-medium" title={job.display_name || job.original_filename}>
          {job.display_name || job.original_filename}
        </div>
        <HistoryProviderLabel provider={job.upstream_provider} />
        {job.word_count != null ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground">{job.word_count.toLocaleString()} words</div>
        ) : null}
      </td>
      <td className="px-2 py-3">
        <div className="flex flex-col items-start gap-1.5">
          <Score value={job.similarity_percentage} inPdf={job.upstream_provider === "turnsdetect_api" && similarity?.status === "available"} />
          <ReportButton report={similarity} label={separateSimilarityCheck ? "Download similarity report" : "Download"} downloadingReport={downloadingReport} onDownload={onDownload} />
        </div>
      </td>
      <td className="px-2 py-3">
        {separateSimilarityCheck ? <span className="text-xs text-muted-foreground">Similarity only</span> : (
          <div className="flex flex-col items-start gap-1.5">
            {showLongFileAiNotice ? (
              <LongFileAiUnavailable />
            ) : <Score
              value={job.ai_percentage}
              inPdf={job.upstream_provider === "turnsdetect_api" && ai?.status === "available"}
              unavailable={job.ai_unavailable_reason}
              asterisk={shouldShowOriginalityAsteriskPercent({
                aiPercentage: job.ai_percentage,
                aiUnavailableReason: job.ai_unavailable_reason,
                jobStatus: job.status,
                aiReportAvailable: job.upstream_provider !== "turnsdetect_api" && ai?.status === "available",
              })}
            />}
            <ReportButton report={ai} label="Download" downloadingReport={downloadingReport} onDownload={onDownload} />
          </div>
        )}
      </td>
      <td className="px-2 py-3">
        <StatusBadge status={job.status} />
      </td>
      <td className="px-2 py-3 text-right">
        <HistorySubmittedDate value={job.submitted_at || job.created_at} />
      </td>
      <td className="px-2 py-3">
        <div className="flex flex-wrap items-center gap-2">
        <HistoryDownloadMenu job={job} downloadingReport={downloadingReport} onDownload={onDownload} downloadingOriginal={downloadingOriginal} onDownloadOriginal={onDownloadOriginal} />
        {!similarityOnly && job.status === "completed" && similarity?.status === "available" && job.upstream_submission_id ? (
          <Link to="/turnitin/report/$jobId" params={{ jobId: job.id }}
            className="inline-flex items-center gap-1 rounded-md bg-turnitin-violet px-2.5 py-1.5 text-sm font-semibold text-turnitin-violet-foreground transition hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-turnitin-violet">
            <Eye className="h-3 w-3" /> View report
          </Link>
        ) : null}
        {canRetry ? (
          <button type="button" onClick={() => void onRetry(job.id)}
            disabled={retryingJob === job.id}
            className="inline-flex items-center gap-1 rounded-md border border-input px-2 py-1 text-[11px] font-medium hover:bg-muted disabled:opacity-50">
            {retryingJob === job.id ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <UploadCloud className="h-3 w-3" />}
            Retry
          </button>
        ) : (
          <span className="text-xs text-muted-foreground">{job.status === "completed" && !similarity && !ai ? "Preparing" : ""}</span>
        )}
        {["completed", "failed"].includes(job.status) ? (
          <button type="button" onClick={() => onDelete(job)} aria-label={"Delete " + (job.display_name || job.original_filename)}
            title="Delete check" className="ml-2 inline-flex rounded-md p-1.5 text-red-600 transition hover:bg-red-50 hover:text-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500">
            <Trash2 className="h-4 w-4" />
          </button>
        ) : null}
        </div>
      </td>
    </tr>
  );
}

function HistoryCard({
  job, downloadingReport, onDownload, downloadingOriginal, onDownloadOriginal, retryingJob, onRetry, onDelete,
}: {
  job: TurnitinJobRow;
  downloadingReport: ReadonlySet<string>;
  onDownload: (report: TurnitinReportRow) => void;
  downloadingOriginal: string | null;
  onDownloadOriginal: (jobId: string) => void;
  retryingJob: string | null;
  onRetry: (jobId: string) => void;
  onDelete: (job: TurnitinJobRow) => void;
}) {
  const similarity = reportFor(job, "similarity");
  const similarityOnly = isTurnsDetectSimilarityOnly(job);
  const longFileFallback = similarityOnly && job.similarity_billing === false;
  const separateSimilarityCheck = similarityOnly && !longFileFallback;
  const ai = similarityOnly ? undefined : reportFor(job, "ai");
  const showLongFileAiNotice = longFileFallback ||
    (!separateSimilarityCheck && job.ai_percentage == null && ai?.status !== "available" &&
      job.ai_unavailable_reason === "AI writing detection is unavailable for documents over 30,000 words.");
  const canRetry = job.status === "uploading" &&
    (job.billing_mode === "postpaid" || job.credit_state === "reserved") &&
    !!job.upstream_last_error;
  return (
    <div className="p-4 transition-colors hover:bg-turnitin-violet-soft/30">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="break-words text-sm font-medium">{job.display_name || job.original_filename}</div>
          <HistoryProviderLabel provider={job.upstream_provider} />
          {job.word_count != null ? (
            <div className="text-[11px] text-muted-foreground">{job.word_count.toLocaleString()} words</div>
          ) : null}
          <div className="mt-1 text-[11px] text-muted-foreground">
            {formatDate(job.submitted_at || job.created_at)}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <StatusBadge status={job.status} />
          {!similarityOnly && job.status === "completed" && similarity?.status === "available" && job.upstream_submission_id ? (
            <Link to="/turnitin/report/$jobId" params={{ jobId: job.id }}
              className="inline-flex items-center gap-1 rounded-md bg-turnitin-violet px-2.5 py-1.5 text-sm font-semibold text-turnitin-violet-foreground hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-turnitin-violet">
              <Eye className="h-3 w-3" /> View report
            </Link>
          ) : null}
        </div>
      </div>
      <div className={`mt-3 grid ${separateSimilarityCheck ? "grid-cols-1" : "grid-cols-2"} gap-3 rounded-xl bg-turnitin-violet-soft/40 p-3 text-sm`}>
        <div className="flex flex-col items-start gap-1.5">
          <div className="text-[11px] uppercase text-muted-foreground">{separateSimilarityCheck ? "Similarity only" : "Similarity"}</div>
          <Score value={job.similarity_percentage} inPdf={job.upstream_provider === "turnsdetect_api" && similarity?.status === "available"} />
          <ReportButton report={similarity} label={separateSimilarityCheck ? "Download similarity report" : "Download"} downloadingReport={downloadingReport} onDownload={onDownload} />
        </div>
        {!separateSimilarityCheck && (
          <div className="flex flex-col items-start gap-1.5">
            <div className="text-[11px] uppercase text-muted-foreground">AI</div>
            {showLongFileAiNotice ? (
              <LongFileAiUnavailable />
            ) : <Score
              value={job.ai_percentage}
              inPdf={job.upstream_provider === "turnsdetect_api" && ai?.status === "available"}
              unavailable={job.ai_unavailable_reason}
              asterisk={shouldShowOriginalityAsteriskPercent({
                aiPercentage: job.ai_percentage,
                aiUnavailableReason: job.ai_unavailable_reason,
                jobStatus: job.status,
                aiReportAvailable: job.upstream_provider !== "turnsdetect_api" && ai?.status === "available",
              })}
            />}
            <ReportButton report={ai} label="Download" downloadingReport={downloadingReport} onDownload={onDownload} />
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <HistoryDownloadMenu job={job} downloadingReport={downloadingReport} onDownload={onDownload} downloadingOriginal={downloadingOriginal} onDownloadOriginal={onDownloadOriginal} />
        {["completed", "failed"].includes(job.status) ? (
          <button type="button" onClick={() => onDelete(job)} title="Delete check"
            aria-label={"Delete " + (job.display_name || job.original_filename)}
            className="inline-flex items-center gap-1 rounded-md p-1.5 text-xs text-red-600 hover:bg-red-50">
            <Trash2 className="h-4 w-4" /> Delete
          </button>
        ) : null}
      </div>
      {canRetry ? (
        <button type="button" onClick={() => void onRetry(job.id)}
          disabled={retryingJob === job.id}
          className="mt-3 inline-flex items-center gap-1 rounded-md border border-input px-2 py-1 text-[11px] font-medium hover:bg-muted disabled:opacity-50">
          {retryingJob === job.id ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <UploadCloud className="h-3 w-3" />}
          Retry submission
        </button>
      ) : null}
      {job.status === "failed" && job.failure_message ? (
        <p className="mt-3 text-xs text-destructive">{job.failure_message}</p>
      ) : job.status === "uploading" && job.upstream_last_error ? (
        <p className="mt-3 text-xs text-amber-700">{job.upstream_last_error}</p>
      ) : null}
    </div>
  );
}

function StatusBadge({ status }: { status: TurnitinJobStatus }) {
  const icon =
    status === "completed" ? (
      <CheckCircle2 className="h-3 w-3" />
    ) : status === "failed" ? (
      <AlertCircle className="h-3 w-3" />
    ) : ["uploading", "queued", "processing"].includes(status) ? (
      <LoaderCircle className="h-3 w-3 animate-spin" />
    ) : (
      <Clock3 className="h-3 w-3" />
    );

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-semibold ${STATUS_STYLE[status]}`}
    >
      {icon}
      {STATUS_LABEL[status]}
    </span>
  );
}
