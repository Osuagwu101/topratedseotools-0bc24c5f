/*
 * Turnitin Phase 5 customer job orchestration.
 *
 * Billing lifecycle:
 *   prepaid intent -> reserve 1 credit
 *   prepaid acceptance -> consume reserved credit
 *   postpaid intent -> no credit reservation
 *   postpaid acceptance -> snapshot current negotiated rate into one unpaid charge
 *   explicit pre-acceptance rejection -> release prepaid reservation only
 *   ambiguous network failure -> keep the same upload_token for retry
 *   accepted full failure -> refund prepaid credit OR void unpaid postpaid charge
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { ORIGINALITY_ASTERISK_PERCENT } from "@/lib/turnitin-ai-score";
import {
  isTurnsDetectSimilarityOnly,
  TURNITIN_PROVIDERS,
  type TurnitinProvider,
  resolveTurnsDetectSimilarityOnly,
  TURNSDETECT_SIMILARITY_FORMAT,
  TURNSDETECT_SIMILARITY_VERSIONS,
} from "@/lib/turnitin-check-type";
import { MAX_WORDS_FOR_AI, MAX_WORDS_PER_FILE } from "@/lib/turnitin-word-count";
import { DEFAULT_TURNSDETECT_UPLOAD_SETTINGS } from "@/lib/turnitin-report-preferences";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  downloadOriginalityReport,
  getOriginalitySubmissionStatus,
  OriginalityAdapterError,
  submitOriginalityDocument,
  testStoredOriginalitySession,
} from "@/lib/turnitin-originality.server";
import { checkTurnsDetectBalance, downloadTurnsDetectReport, getTurnsDetectSubmissionStatus, submitTurnsDetectDocument, TurnsDetectAcceptanceUnknown, turnsDetectReadyForCustomerChecks } from "@/lib/turnsdetect-jobs.server";

import {
  downloadTurnsDetectApiReport,
  getTurnsDetectApiSubmissionStatus,
  submitTurnsDetectApiDocument,
  testTurnsDetectApiConnection,
  TurnsDetectApiAcceptanceUnknown,
  turnsDetectApiConfigured,
} from "@/lib/turnsdetect-api.server";
import { newPrivateSourceUpload, privateBucket } from "@/lib/private-r2-storage.server";

const SOURCE_BUCKET = "turnitin-source";
const REPORT_BUCKET = "turnitin-reports";
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const ACCEPTED_MIME = new Map([
  ["application/pdf", "pdf"],
  ["application/msword", "doc"],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "docx",
  ],
]);

const optionsSchema = z
  .object({
    excludeBibliography: z.boolean().optional(),
    excludeQuotes: z.boolean().optional(),
    excludeCitations: z.boolean().default(false),
    excludeSmallMatches: z.boolean().default(false),
    smallMatchMode: z.enum(["words", "percent"]).default("words"),
    smallMatchThreshold: z.number().int().nullable().optional(),
    reportView: z.enum(["sources", "match_groups"]).default("sources"),
    reportFormat: z.string().trim().max(80).nullable().optional(),
    similarityVersion: z.enum(TURNSDETECT_SIMILARITY_VERSIONS).optional(),
    reportTitle: z.string().trim().max(500).nullable().optional(),
    authorFirstName: z.string().trim().max(200).nullable().optional(),
    authorLastName: z.string().trim().max(200).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.excludeSmallMatches) return;
    const n = value.smallMatchThreshold;
    const [lo, hi] =
      value.smallMatchMode === "percent" ? [1, 50] : [8, 200];
    if (n == null || n < lo || n > hi) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["smallMatchThreshold"],
        message: `Small-match threshold must be between ${lo} and ${hi} ${value.smallMatchMode === "percent" ? "%" : "words"}.`,
      });
    }
  });

const uploadProviderSchema = z.enum(TURNITIN_PROVIDERS);

const intentInput = z.object({
  expectedProvider: uploadProviderSchema.optional(),
  checkType: z.enum(["ai_similarity", "similarity_only"]).default("ai_similarity"),
  wordCount: z.number().int().nonnegative().nullable().optional(),
  confirmedOverLimit: z.boolean().default(false),
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(150),
  sizeBytes: z.number().int().min(1).max(MAX_FILE_BYTES),
  options: optionsSchema,
});

function safeFilename(name: string): string {
  return name.replace(/[\\/\0\r\n]/g, "_").slice(0, 255);
}

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function getTurnitinBillingMode(
  admin: any,
  userId: string,
): Promise<{ billingMode: "prepaid" | "postpaid"; postpaidRateNgn: number | null }> {
  const { data, error } = await admin
    .from("turnitin_account_settings")
    .select("billing_mode, postpaid_rate_ngn")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);

  if (data?.billing_mode === "postpaid") {
    const rate = Number(data.postpaid_rate_ngn ?? 0);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error("This Postpaid Turnitin account does not have a valid agreed rate.");
    }
    return { billingMode: "postpaid", postpaidRateNgn: rate };
  }

  return { billingMode: "prepaid", postpaidRateNgn: null };
}

async function maybeGenerateCycleInvoice(admin: any, userId: string) {
  // A billing-notice error must never invalidate an already-accepted, successfully charged job.
  try {
    const { error } = await admin.rpc("turnitin_postpaid_maybe_create_cycle_invoice", { _user_id: userId });
    if (error) console.error("Postpaid cycle invoice creation failed:", error.message);
  } catch (error) {
    console.error("Postpaid cycle invoice creation failed:", error instanceof Error ? error.message : "Unknown error");
  }
}

async function releaseReservation(
  admin: any,
  userId: string,
  jobId: string,
  reason: string,
) {
  const { error } = await admin.rpc("turnitin_release_reserved_credit", {
    _user_id: userId,
    _job_id: jobId,
    _reason: reason,
  });
  if (error) throw new Error(error.message);
}

async function removeSource(admin: any, path: string | null | undefined) {
  if (!path) return;
  await (await privateBucket(admin, SOURCE_BUCKET)).remove([path]);
}

async function markExplicitPreAcceptanceFailure(
  admin: any,
  userId: string,
  jobId: string,
  sourcePath: string | null,
  releaseCredit: boolean,
  error: unknown,
) {
  try {
    if (releaseCredit) {
      await releaseReservation(
        admin,
        userId,
        jobId,
        error instanceof Error ? error.message : "Upstream submission failed.",
      );
    }
  } finally {
    await admin
      .from("turnitin_jobs")
      .update({
        status: "failed",
        source_storage_path: null,
        failed_at: new Date().toISOString(),
        failure_code:
          error instanceof OriginalityAdapterError
            ? error.code
            : "SUBMISSION_FAILED",
        failure_message:
          error instanceof Error ? error.message : "Submission failed.",
        upstream_last_error:
          error instanceof Error ? error.message : "Submission failed.",
      })
      .eq("id", jobId)
      .eq("user_id", userId);
    await removeSource(admin, sourcePath);
  }
}

async function getActiveTurnitinUploadProvider(admin: Awaited<ReturnType<typeof adminClient>>) {
  const { data, error } = await admin.from("turnitin_routing_settings")
    .select("provider").eq("id", "primary").single();
  if (error) throw new Error("Turnitin routing is temporarily unavailable.");
  return uploadProviderSchema.parse(data.provider);
}

function requiresTurnitinProviderChoice(email: unknown) {
  return typeof email === "string" && email.toLowerCase() === "viralliam3@gmail.com";
}

export const getMyTurnitinUploadProvider = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => requiresTurnitinProviderChoice(context.claims.email)
    ? { mode: "manual" as const, turnsDetectApiConfigured: turnsDetectApiConfigured() }
    : { mode: "default" as const, provider: await getActiveTurnitinUploadProvider(await adminClient()) });

// Owner-only, display-only balance check; never used to decide upload eligibility.
export const getMyTurnitinUpstreamBalances = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (!requiresTurnitinProviderChoice(context.claims.email)) throw new Error("Forbidden");
    const admin = await adminClient();
    const { readTurnsDetectBalance } = await import("@/lib/turnsdetect-jobs.server");
    const [originality, turnsDetect, turnsDetectApi] = await Promise.allSettled([
      testStoredOriginalitySession(admin),
      readTurnsDetectBalance(admin),
      turnsDetectApiConfigured() ? testTurnsDetectApiConnection() : null,
    ]);
    return {
      accountId: context.userId,
      originality: originality.status === "fulfilled" ? originality.value.availableSlots : null,
      turnsDetect: turnsDetect.status === "fulfilled" ? turnsDetect.value.aiPlagCredits : null,
      turnsDetectApi: turnsDetectApi.status === "fulfilled" ? turnsDetectApi.value?.aiPlagCredits ?? null : null,
    };
  });

export const createTurnitinUploadIntent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => intentInput.parse(input))
  .handler(async ({ data, context }) => {
    const ext = ACCEPTED_MIME.get(data.mimeType);
    if (!ext) {
      throw new Error("Use a PDF, DOC or DOCX file.");
    }

    const admin = await adminClient();

    // Fail before reserving a prepaid credit or opening a Postpaid job when the provider session is stale
    // or the prepaid master account has no upstream slots.
    const usesSeparateSimilarityBilling = data.checkType === "similarity_only";
    const manualRouting = requiresTurnitinProviderChoice(context.claims.email);
    const selectedProvider = manualRouting ? data.expectedProvider :
      usesSeparateSimilarityBilling && data.expectedProvider !== "turnsdetect_api"
        ? "turnsdetect"
        : await getActiveTurnitinUploadProvider(admin);
    const provider = usesSeparateSimilarityBilling && selectedProvider !== "turnsdetect_api"
      ? "turnsdetect"
      : selectedProvider;
    if (!provider) throw new Error("Select an upstream provider before submitting.");
    if (data.expectedProvider && data.expectedProvider !== provider) {
      throw new Error("The report provider changed. Review the updated report settings before submitting again.");
    }
    const useTurnsDetectApi = provider === "turnsdetect_api";
    const useTurnsDetect = provider !== "originality_report";
    if (useTurnsDetectApi && !turnsDetectApiConfigured()) {
      throw new Error("TurnsDetect API is temporarily unavailable.");
    }
    if (provider === "turnsdetect" && !turnsDetectReadyForCustomerChecks()) {
      throw new Error("TurnsDetect routing is paused. Contact Admin to switch the provider.");
    }
    if (useTurnsDetect && data.options.excludeSmallMatches && data.options.smallMatchMode === "percent") {
      throw new Error("TurnsDetect supports small-match exclusions by word count. Select Words to continue.");
    }
    if (useTurnsDetect && data.checkType !== "similarity_only" && !data.wordCount) {
      throw new Error("Refresh the upload form and provide the document word count before submitting.");
    }
    const overAiLimit = (data.wordCount ?? 0) > MAX_WORDS_FOR_AI;
    if (!useTurnsDetect && (data.wordCount ?? 0) > MAX_WORDS_PER_FILE) {
      throw new Error("Please split the document into parts of 50,000 words or fewer.");
    }
    const similarityAccount = usesSeparateSimilarityBilling
      ? await admin.from("turnitin_similarity_accounts").select("enabled, available_credits, expires_at")
        .eq("user_id", context.userId).maybeSingle()
      : null;
    if (similarityAccount?.error) throw new Error("Could not verify Similarity Only access.");
    const similarityOnly = resolveTurnsDetectSimilarityOnly(
      useTurnsDetect,
      data.checkType,
      overAiLimit,
      similarityAccount?.data?.enabled === true,
      data.confirmedOverLimit,
    );
    if (usesSeparateSimilarityBilling && similarityAccount?.data) {
      const { expires_at, available_credits } = similarityAccount.data;
      if (expires_at && Date.parse(expires_at) <= Date.now()) {
        throw new Error("Your Similarity Only credits have expired.");
      }
      if (available_credits < 1) {
        throw new Error("You do not have an available Similarity Only credit.");
      }
    }
    const billing = usesSeparateSimilarityBilling
      ? { billingMode: "prepaid" as const }
      : await getTurnitinBillingMode(admin, context.userId);
    if (useTurnsDetectApi) await testTurnsDetectApiConnection();
    const balances = provider === "turnsdetect" ? await checkTurnsDetectBalance(admin) : null;
    const availableSlots = balances
      ? similarityOnly ? balances.similarityCredits : balances.aiPlagCredits
      : useTurnsDetectApi ? null : (await testStoredOriginalitySession(admin)).availableSlots;
    if (!useTurnsDetectApi && similarityOnly && (availableSlots == null || availableSlots <= 0)) {
      throw new Error("Similarity Only checks are temporarily unavailable. No credit was charged.");
    }
    if (availableSlots != null && availableSlots <= 0) {
      throw new Error(
        "Turnitin checks are temporarily unavailable because the upstream check balance is empty.",
      );
    }

    const jobId = randomUUID();
    const uploadToken = randomUUID();
    const originalFilename = safeFilename(data.filename);
    const sourcePath = `${context.userId}/${jobId}/source.${ext}`;

    const { error: jobError } = await admin.from("turnitin_jobs").insert({
      id: jobId,
      user_id: context.userId,
      original_filename: originalFilename,
      display_name: data.options.reportTitle?.trim() || originalFilename,
      mime_type: data.mimeType,
      file_size_bytes: data.sizeBytes,
      source_storage_bucket: SOURCE_BUCKET,
      source_storage_path: sourcePath,
      status: "uploading",
      upstream_upload_token: uploadToken,
      upstream_provider: provider,
      exclude_bibliography: data.options.excludeBibliography ?? (useTurnsDetect && DEFAULT_TURNSDETECT_UPLOAD_SETTINGS.excludeBibliography),
      exclude_quotes: data.options.excludeQuotes ?? (useTurnsDetect && DEFAULT_TURNSDETECT_UPLOAD_SETTINGS.excludeQuotes),
      exclude_citations: data.options.excludeCitations,
      exclude_small_matches: data.options.excludeSmallMatches,
      small_match_mode: data.options.smallMatchMode,
      small_match_threshold: data.options.excludeSmallMatches
        ? data.options.smallMatchThreshold ?? null
        : null,
      report_view: data.options.reportView,
      report_format: useTurnsDetect
        ? similarityOnly ? TURNSDETECT_SIMILARITY_FORMAT : null
        : data.options.reportFormat ?? null,
      report_title: data.options.reportTitle?.trim() || originalFilename,
      author_first_name: data.options.authorFirstName?.trim() || null,
      author_last_name: data.options.authorLastName?.trim() || null,
      billing_mode: billing.billingMode,
      similarity_billing: usesSeparateSimilarityBilling,
      word_count: similarityOnly && !usesSeparateSimilarityBilling ? data.wordCount : null,
      turnsdetect_similarity_version: similarityOnly ? data.options.similarityVersion ?? "new" : null,
    });
    if (jobError) {
      if (jobError.message === "TURNITIN_SIMILARITY_ACCESS_REQUIRED") {
        throw new Error("Similarity Only is not enabled for your account.");
      }
      if (/TURNITIN_POSTPAID_PAYMENT_REQUIRED/i.test(jobError.message))
        throw new Error("Your postpaid billing threshold has been reached. Please settle your outstanding balance or contact Admin.");
      if (/TURNITIN_POSTPAID_FILE_LIMIT_PENDING/i.test(jobError.message))
        throw new Error("Your postpaid file allowance is already used or reserved by pending checks. Complete those checks or contact Admin.");
      throw new Error(jobError.message);
    }

    if (billing.billingMode === "prepaid") {
      const { error: reserveError } = await admin.rpc("turnitin_reserve_credit", {
        _user_id: context.userId,
        _job_id: jobId,
      });
      if (reserveError) {
        await admin.from("turnitin_jobs").delete().eq("id", jobId);
        if (reserveError.message === "TURNITIN_SIMILARITY_NO_CREDIT") {
          throw new Error("Similarity Only is disabled or you have no available Similarity Only credits.");
        }
        if (/TURNITIN_NO_CREDIT/i.test(reserveError.message)) {
          throw new Error("You do not have an available Turnitin check credit.");
        }
        throw new Error(reserveError.message);
      }
    }

    try {
      const uploadUrl = await newPrivateSourceUpload(sourcePath, data.sizeBytes, data.mimeType);
      // A tab opened before the R2 update still uses the Supabase staging token.
      const { data: signed, error: signedError } = await admin.storage
        .from(SOURCE_BUCKET)
        .createSignedUploadUrl(sourcePath);
      if (signedError || !signed?.token) {
        throw new Error(
          signedError?.message ?? "Could not prepare the document upload.",
        );
      }

      return {
        jobId,
        bucket: SOURCE_BUCKET,
        path: sourcePath,
        token: String(signed.token),
        uploadUrl,
      };
    } catch (error) {
      if (billing.billingMode === "prepaid") {
        await releaseReservation(
          admin,
          context.userId,
          jobId,
          "Could not prepare the private source upload.",
        );
      }
      await admin.from("turnitin_jobs").delete().eq("id", jobId);
      throw error;
    }
  });

const jobIdInput = z.object({
  jobId: z.string().uuid(),
});

export const cancelTurnitinUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      jobId: z.string().uuid(),
      reason: z.string().trim().max(500).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const admin = await adminClient();
    const { data: job, error } = await admin
      .from("turnitin_jobs")
      .select(
        "id, user_id, credit_state, upstream_submission_id, source_storage_path, status, upstream_provider, turnsdetect_upload_claimed_at",
      )
      .eq("id", data.jobId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!job) throw new Error("Turnitin job not found.");
    if (job.upstream_submission_id || job.credit_state === "consumed") {
      throw new Error("This check was already accepted and can no longer be cancelled.");
    }

    if (job.upstream_provider === "turnsdetect" || job.upstream_provider === "turnsdetect_api") {
      const { data: cancelled, error: cancelError } = await admin.from("turnitin_jobs")
        .update({ status: "failed" }).eq("id", job.id).eq("user_id", context.userId)
        .eq("status", "uploading").is("turnsdetect_upload_claimed_at", null).select("id").maybeSingle();
      if (cancelError || !cancelled) throw new Error("This TurnsDetect check has already started or was cancelled.");
    }

    if (job.credit_state === "reserved") {
      await releaseReservation(
        admin,
        context.userId,
        job.id,
        data.reason || "Customer source upload was cancelled.",
      );
    }
    await removeSource(admin, job.source_storage_path);
    await admin
      .from("turnitin_jobs")
      .update({
        status: "failed",
        source_storage_path: null,
        failed_at: new Date().toISOString(),
        failure_code: "UPLOAD_CANCELLED",
        failure_message: data.reason || "Document upload was cancelled.",
      })
      .eq("id", job.id);

    return { ok: true };
  });

export const submitTurnitinJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => jobIdInput.parse(input))
  .handler(async ({ data, context }) => {
    const admin = await adminClient();
    const { data: job, error } = await admin
      .from("turnitin_jobs")
      .select("*")
      .eq("id", data.jobId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!job) throw new Error("Turnitin job not found.");

    // If upstream acceptance happened but local finalisation previously failed,
    // never upload again. Finalise the same accepted submission instead.
    if (job.upstream_submission_id) {
      if (job.billing_mode === "postpaid") {
        const { error: chargeError } = await admin.rpc(
          "turnitin_charge_postpaid_job",
          {
            _user_id: context.userId,
            _job_id: job.id,
            _upstream_submission_id: String(job.upstream_submission_id),
          },
        );
        if (chargeError) throw new Error(chargeError.message);
        await maybeGenerateCycleInvoice(admin, context.userId);
      } else if (job.credit_state === "reserved") {
        const { error: consumeError } = await admin.rpc(
          "turnitin_consume_reserved_credit",
          {
            _user_id: context.userId,
            _job_id: job.id,
            _upstream_submission_id: String(job.upstream_submission_id),
          },
        );
        if (consumeError) throw new Error(consumeError.message);
      }
      return {
        ok: true,
        jobId: job.id,
        submissionId: String(job.upstream_submission_id),
        status: "queued" as const,
      };
    }

    if (job.billing_mode !== "postpaid" && job.credit_state !== "reserved") {
      throw new Error("This Turnitin check does not have a reserved credit.");
    }
    if (!job.source_storage_path || !job.upstream_upload_token) {
      if (job.upstream_provider === "turnsdetect_api" && job.turnsdetect_upload_claimed_at) {
        throw new TurnsDetectApiAcceptanceUnknown();
      }
      await markExplicitPreAcceptanceFailure(
        admin,
        context.userId,
        job.id,
        job.source_storage_path,
        job.billing_mode !== "postpaid" && job.credit_state === "reserved",
        new Error("Turnitin job is missing its source file or upload token."),
      );
      throw new Error("Turnitin job is incomplete.");
    }

    const useTurnsDetect = job.upstream_provider === "turnsdetect";
    const useTurnsDetectApi = job.upstream_provider === "turnsdetect_api";
    const previousApiClaim = useTurnsDetectApi ? job.turnsdetect_upload_claimed_at : null;
    if (useTurnsDetectApi && (job.status !== "uploading" ||
        (previousApiClaim && Date.now() - Date.parse(previousApiClaim) < 130_000))) {
      throw new TurnsDetectApiAcceptanceUnknown();
    }
    console.warn(JSON.stringify({ component: "turnitin-submit", step: "requested", jobId: job.id, provider: job.upstream_provider, status: job.status, claimed: !!job.turnsdetect_upload_claimed_at }));
    if (useTurnsDetect && (job.turnsdetect_upload_claimed_at || job.status !== "uploading")) {
      throw new TurnsDetectAcceptanceUnknown();
    }

    if (useTurnsDetect || useTurnsDetectApi) {
      const claimQuery = admin.from("turnitin_jobs")
        .update({
          turnsdetect_upload_claimed_at: new Date().toISOString(),
          ...(useTurnsDetectApi ? { upstream_last_error: "TurnsDetect API submission is awaiting confirmation." } : {}),
        })
        .eq("id", job.id).eq("user_id", context.userId).eq("status", "uploading");
      const { data: claim, error: claimError } = await (previousApiClaim
        ? claimQuery.eq("turnsdetect_upload_claimed_at", previousApiClaim)
        : claimQuery.is("turnsdetect_upload_claimed_at", null)).select("id").maybeSingle();
      if (claimError || !claim) {
        if (useTurnsDetectApi) throw new TurnsDetectApiAcceptanceUnknown();
        throw new TurnsDetectAcceptanceUnknown();
      }
    }

    const { data: sourceBlob, error: downloadError } = await (await privateBucket(admin, SOURCE_BUCKET))
      .download(job.source_storage_path);
    if (downloadError || !sourceBlob) {
      if (previousApiClaim) throw new TurnsDetectApiAcceptanceUnknown();
      console.warn(JSON.stringify({ component: "turnitin-submit", step: "source-unreadable", jobId: job.id, error: downloadError?.message ?? null }));
      const failure = new Error(
        downloadError?.message ?? "The uploaded document could not be read.",
      );
      await markExplicitPreAcceptanceFailure(
        admin,
        context.userId,
        job.id,
        job.source_storage_path,
        job.billing_mode !== "postpaid" && job.credit_state === "reserved",
        failure,
      );
      throw failure;
    }

    const bytes = new Uint8Array(await sourceBlob.arrayBuffer());

    try {
      const submit = useTurnsDetectApi ? submitTurnsDetectApiDocument :
        useTurnsDetect ? submitTurnsDetectDocument : submitOriginalityDocument;
      const result = await submit(admin, {
        filename: String(job.original_filename),
        mimeType: String(job.mime_type),
        bytes,
        uploadToken: String(job.upstream_upload_token),
        excludeBibliography: !!job.exclude_bibliography,
        excludeQuotes: !!job.exclude_quotes,
        excludeCitations: !!job.exclude_citations,
        excludeSmallMatches: !!job.exclude_small_matches,
        smallMatchMode:
          job.small_match_mode === "percent" ? "percent" : "words",
        smallMatchThreshold:
          job.small_match_threshold == null
            ? null
            : Number(job.small_match_threshold),
        reportView: job.report_view === "sources" ? "sources" : "match_groups",
        reportFormat: job.report_format,
        similarityVersion: job.turnsdetect_similarity_version ?? undefined,
        reportTitle: job.report_title || job.original_filename,
        authorFirstName: job.author_first_name,
        authorLastName: job.author_last_name,
        folderId: null,
      });

      const acceptedAt = new Date().toISOString();

      // Record acceptance before consuming the local reservation. If the RPC
      // fails, a retry sees this submission ID and only finalises credit state.
      const { error: acceptanceError } = await admin
        .from("turnitin_jobs")
        .update({
          upstream_submission_id: result.submissionId,
          upstream_status: "queued",
          status: "queued",
          accepted_at: acceptedAt,
          submitted_at: acceptedAt,
          upstream_last_error: null,
        })
        .eq("id", job.id)
        .eq("user_id", context.userId);
      if (acceptanceError) {
        if (useTurnsDetectApi) throw new TurnsDetectApiAcceptanceUnknown();
        if (useTurnsDetect) throw new TurnsDetectAcceptanceUnknown();
        throw new Error(acceptanceError.message);
      }

      if (job.billing_mode === "postpaid") {
        const { error: chargeError } = await admin.rpc(
          "turnitin_charge_postpaid_job",
          {
            _user_id: context.userId,
            _job_id: job.id,
            _upstream_submission_id: result.submissionId,
          },
        );
        if (chargeError) {
          throw new Error(
            `Upstream accepted the document but Postpaid charge finalisation failed: ${chargeError.message}`,
          );
        }
        await maybeGenerateCycleInvoice(admin, context.userId);
      } else {
        const { error: consumeError } = await admin.rpc(
          "turnitin_consume_reserved_credit",
          {
            _user_id: context.userId,
            _job_id: job.id,
            _upstream_submission_id: result.submissionId,
          },
        );
        if (consumeError) {
          throw new Error(
            `Upstream accepted the document but local credit finalisation failed: ${consumeError.message}`,
          );
        }
      }

      // Retain the private original so its owner can download it from history.
      await admin
        .from("turnitin_jobs")
        .update({
          upstream_last_error: null,
        })
        .eq("id", job.id);

      return {
        ok: true,
        jobId: job.id,
        submissionId: result.submissionId,
        status: "queued" as const,
      };
    } catch (error) {
      if (error instanceof TurnsDetectAcceptanceUnknown || error instanceof TurnsDetectApiAcceptanceUnknown) {
        await admin.from("turnitin_jobs").update({ upstream_last_error: error.message }).eq("id", job.id);
        throw error;
      }
      // A network failure after all same-token retries is ambiguous: the
      // provider may have accepted the request but the response was lost.
      // Preserve both the source file and reserved credit so a retry reuses
      // the same upload_token and can never burn a second upstream slot.
      if (
        error instanceof OriginalityAdapterError &&
        error.code === "NETWORK_ERROR"
      ) {
        await admin
          .from("turnitin_jobs")
          .update({
            status: "uploading",
            upstream_last_error: error.message,
          })
          .eq("id", job.id);
        throw new Error(
          "The connection to Originality Reports was interrupted. Retry this check; the same protected upload token will be reused.",
        );
      }

      // If an upstream ID was recorded before a later local failure, do not
      // release credit; the next retry will finalise that same submission.
      const { data: latest } = await admin
        .from("turnitin_jobs")
        .select("upstream_submission_id")
        .eq("id", job.id)
        .maybeSingle();
      if (latest?.upstream_submission_id) {
        await admin
          .from("turnitin_jobs")
          .update({
            upstream_last_error:
              error instanceof Error ? error.message : "Local finalisation failed.",
          })
          .eq("id", job.id);
        throw error;
      }

      if (previousApiClaim) throw new TurnsDetectApiAcceptanceUnknown();
      await markExplicitPreAcceptanceFailure(
        admin,
        context.userId,
        job.id,
        job.source_storage_path,
        job.billing_mode !== "postpaid" && job.credit_state === "reserved",
        error,
      );
      throw error;
    }
  });

function mapLocalStatus(
  upstreamStatus: string,
  hasSimilarity: boolean,
  aiSettled: boolean,
): "queued" | "processing" | "completed" | "failed" {
  const status = upstreamStatus.toLowerCase();
  if (status === "failed") return "failed";
  if (status === "queued" || status === "pending") return "queued";
  if (
    status === "completed" ||
    status === "manual_completed"
  ) {
    return hasSimilarity && aiSettled ? "completed" : "processing";
  }
  return "processing";
}

async function storeReport(
  admin: any,
  userId: string,
  jobId: string,
  submissionId: string,
  type: "similarity" | "ai",
  score: number | null,
  provider: TurnitinProvider,
) {
  const path = `${userId}/${jobId}/${type}.pdf`;
  try {
    const download = provider === "turnsdetect_api" ? downloadTurnsDetectApiReport :
      provider === "turnsdetect" ? downloadTurnsDetectReport : downloadOriginalityReport;
    const bytes = await download(
      admin,
      submissionId,
      type,
    );
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { error: uploadError } = await (await privateBucket(admin, REPORT_BUCKET))
      .upload(path, bytes, {
        contentType: "application/pdf",
        upsert: true,
      });
    if (uploadError) throw new Error(uploadError.message);

    const { error: rowError } = await admin.from("turnitin_reports").upsert(
      {
        user_id: userId,
        job_id: jobId,
        report_type: type,
        status: "available",
        score,
        storage_bucket: REPORT_BUCKET,
        storage_path: path,
        mime_type: "application/pdf",
        file_size_bytes: bytes.byteLength,
        sha256,
        unavailable_reason: null,
        available_at: new Date().toISOString(),
      },
      { onConflict: "job_id,report_type" },
    );
    if (rowError) throw new Error(rowError.message);
    return true;
  } catch (error) {
    await admin.from("turnitin_reports").upsert(
      {
        user_id: userId,
        job_id: jobId,
        report_type: type,
        status: "failed",
        score,
        unavailable_reason:
          error instanceof Error ? error.message : "Report download failed.",
      },
      { onConflict: "job_id,report_type" },
    );
    return false;
  }
}

async function syncOneJob(admin: any, userId: string, job: any) {
  if (job.similarity_billing && job.upstream_submission_id && job.credit_state === "reserved") {
    const { error } = await admin.rpc("turnitin_consume_reserved_credit", {
      _user_id: userId, _job_id: job.id, _upstream_submission_id: job.upstream_submission_id,
    });
    if (error) throw new Error(error.message);
    job = { ...job, credit_state: "consumed" };
  }
  if (
    !job.upstream_submission_id ||
    (job.billing_mode !== "postpaid" && job.credit_state !== "consumed")
  ) {
    return;
  }

  const now = new Date().toISOString();
  try {
    const provider = uploadProviderSchema.parse(job.upstream_provider ?? "originality_report");
    const useTurnsDetect = provider !== "originality_report";
    if (provider === "turnsdetect_api" && job.upstream_last_checked_at &&
        Date.now() - Date.parse(job.upstream_last_checked_at) < 10_000) return;
    const getStatus = provider === "turnsdetect_api" ? getTurnsDetectApiSubmissionStatus :
      useTurnsDetect ? getTurnsDetectSubmissionStatus : getOriginalitySubmissionStatus;
    const upstream = await getStatus(
      admin,
      String(job.upstream_submission_id),
    );

    if (!upstream) {
      await admin
        .from("turnitin_jobs")
        .update({
          upstream_last_checked_at: now,
          upstream_sync_attempts: Number(job.upstream_sync_attempts ?? 0) + 1,
        })
        .eq("id", job.id);
      return;
    }

    const similarityOnly = isTurnsDetectSimilarityOnly(job);
    const aiUnavailableReason = similarityOnly ? null :
      upstream.aiUnavailableReason ||
      (upstream.wordCount != null && upstream.wordCount > MAX_WORDS_FOR_AI
        ? "AI writing detection is unavailable for documents over 30,000 words."
        : upstream.wordCount != null && upstream.wordCount < 300
          ? "AI writing detection requires at least 300 words of prose."
          : null);

    // Keep Originality's masked AI display value without treating it as an
    // unavailable/failed AI report. The existing text field preserves the
    // marker without altering the numeric AI score or database schema.
    const aiDisplayReason =
      !similarityOnly && !aiUnavailableReason && upstream.aiScoreIsAsterisk
        ? ORIGINALITY_ASTERISK_PERCENT
        : aiUnavailableReason;

    if (upstream.status === "failed") {
      const failureReason = upstream.refundReason || (useTurnsDetect
        ? "TurnsDetect marked the accepted job as failed."
        : "Originality Reports marked the accepted job as failed.");

      if (job.billing_mode === "postpaid") {
        const { error: voidError } = await admin.rpc(
          "turnitin_void_postpaid_charge",
          {
            _user_id: userId,
            _job_id: job.id,
            _reason: failureReason,
          },
        );
        if (voidError) throw new Error(voidError.message);
      } else {
        const { error: refundError } = await admin.rpc(
          "turnitin_refund_consumed_credit",
          {
            _user_id: userId,
            _job_id: job.id,
            _reason: failureReason,
          },
        );
        if (refundError && !/ALREADY_REFUNDED/i.test(refundError.message)) {
          throw new Error(refundError.message);
        }
      }

      await admin
        .from("turnitin_jobs")
        .update({
          status: "failed",
          upstream_status: upstream.status,
          similarity_percentage: upstream.similarityPercentage,
          ai_percentage: similarityOnly ? null : upstream.aiPercentage,
          ai_unavailable_reason: aiDisplayReason,
          word_count: upstream.wordCount ?? job.word_count ?? null,
          failed_at: now,
          failure_code: "UPSTREAM_FAILED",
          failure_message:
            failureReason,
          upstream_last_checked_at: now,
          upstream_sync_attempts: Number(job.upstream_sync_attempts ?? 0) + 1,
          upstream_last_error: null,
        })
        .eq("id", job.id);
      return;
    }

    let similarityStored = false;
    let aiStored = false;

    const { data: currentReports } = await admin
      .from("turnitin_reports")
      .select("report_type, status, storage_path")
      .eq("job_id", job.id);

    const similarityCurrent = (currentReports ?? []).find(
      (r: any) => r.report_type === "similarity",
    );
    const aiCurrent = (currentReports ?? []).find(
      (r: any) => r.report_type === "ai",
    );

    if (similarityCurrent?.status === "available" && similarityCurrent.storage_path) {
      similarityStored = true;
    } else if (upstream.similarityReportExists) {
      similarityStored = await storeReport(
        admin,
        userId,
        job.id,
        String(job.upstream_submission_id),
        "similarity",
        upstream.similarityPercentage,
        provider,
      );
    }

    if (similarityOnly) {
      aiStored = true;
    } else if (aiUnavailableReason) {
      const { error: aiUnavailableError } = await admin
        .from("turnitin_reports")
        .upsert(
          {
            user_id: userId,
            job_id: job.id,
            report_type: "ai",
            status: "unavailable",
            score: null,
            storage_bucket: null,
            storage_path: null,
            unavailable_reason: aiUnavailableReason,
            available_at: null,
          },
          { onConflict: "job_id,report_type" },
        );
      if (aiUnavailableError) throw new Error(aiUnavailableError.message);
      aiStored = true;
    } else if (aiCurrent?.status === "available" && aiCurrent.storage_path) {
      aiStored = true;
    } else if (upstream.aiReportExists) {
      aiStored = await storeReport(
        admin,
        userId,
        job.id,
        String(job.upstream_submission_id),
        "ai",
        upstream.aiPercentage,
        provider,
      );
    }

    const localStatus = mapLocalStatus(
      upstream.status,
      similarityStored,
      aiStored,
    );

    await admin
      .from("turnitin_jobs")
      .update({
        status: localStatus,
        upstream_status: upstream.status,
        similarity_percentage: upstream.similarityPercentage,
        ai_percentage: similarityOnly ? null : upstream.aiPercentage,
        ai_unavailable_reason: aiDisplayReason,
        word_count: upstream.wordCount ?? job.word_count ?? null,
        completed_at: localStatus === "completed" ? now : null,
        upstream_last_checked_at: now,
        upstream_sync_attempts: Number(job.upstream_sync_attempts ?? 0) + 1,
        upstream_last_error: null,
      })
      .eq("id", job.id);
  } catch (error) {
    await admin
      .from("turnitin_jobs")
      .update({
        upstream_last_checked_at: now,
        upstream_sync_attempts: Number(job.upstream_sync_attempts ?? 0) + 1,
        upstream_last_error:
          error instanceof Error ? error.message : "Status synchronization failed.",
      })
      .eq("id", job.id);
    throw error;
  }
}

export const syncMyTurnitinJobs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await adminClient();
    const { data: jobs, error } = await admin
      .from("turnitin_jobs")
      .select("*")
      .eq("user_id", context.userId)
      .in("status", ["queued", "processing"])
      .order("created_at", { ascending: true })
      .limit(10);
    if (error) throw new Error(error.message);

    let synced = 0;
    const errors: string[] = [];
    for (const job of jobs ?? []) {
      try {
        await syncOneJob(admin, context.userId, job);
        synced++;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : "Sync failed.");
      }
    }

    return { ok: true, synced, errors };
  });

export const retryTurnitinJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => jobIdInput.parse(input))
  .handler(async ({ data, context }) => {
    const admin = await adminClient();
    const { data: job, error } = await admin
      .from("turnitin_jobs")
      .select("id, user_id, status, credit_state, billing_mode, upstream_submission_id, upstream_provider, report_format, upstream_last_checked_at, similarity_billing")
      .eq("id", data.jobId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!job) throw new Error("Turnitin job not found.");

    if (
      job.upstream_submission_id &&
      (job.billing_mode === "postpaid" || job.credit_state === "consumed")
    ) {
      await syncOneJob(admin, context.userId, job);
      return { ok: true, action: "synced" as const };
    }

    if (job.billing_mode !== "postpaid" && job.credit_state !== "reserved") {
      throw new Error("This check no longer has a reserved credit to retry.");
    }

    // Client calls submitTurnitinJob next; keeping retry separate makes the
    // history UI explicit without duplicating orchestration here.
    return { ok: true, action: "resubmit" as const };
  });
