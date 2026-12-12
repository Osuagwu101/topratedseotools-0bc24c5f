import { TURNSDETECT_SIMILARITY_FORMAT, type TurnsDetectSimilarityVersion } from "@/lib/turnitin-check-type";
import type { OriginalitySubmission, OriginalityUploadOptions } from "@/lib/turnitin-originality.server";
import { decryptTurnsDetectSession, turnsDetectAuthHeaders, verifyTurnsDetectSession } from "@/lib/turnsdetect-token-session.server";

import {
  assertTurnsDetectUploadBrowser,
  TurnsDetectAcceptanceUnknown,
  turnsDetectUploadBrowserConfigured,
  uploadInTurnsDetectBrowser,
} from "@/lib/turnsdetect-browser-upload.server";

export { TurnsDetectAcceptanceUnknown };
const origin = "https://turnsdetect.com";
export const turnsDetectReadyForCustomerChecks = () =>
  process.env.TURNSDETECT_CUSTOMER_ROUTING_READY === "true" && turnsDetectUploadBrowserConfigured();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadToken(admin: any): Promise<string> {
  const { data, error } = await admin.from("turnitin_turnsdetect_authorized_session")
    .select("encrypted_payload").eq("id", "primary").maybeSingle();
  if (error || !data?.encrypted_payload) throw new Error("TurnsDetect needs a verified administrator session.");
  return decryptTurnsDetectSession(data.encrypted_payload);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readTurnsDetectBalance(admin: any) {
  return verifyTurnsDetectSession(await loadToken(admin));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function checkTurnsDetectBalance(admin: any) {
  await assertTurnsDetectUploadBrowser();
  return readTurnsDetectBalance(admin);
}

function request(token: string, path: string, init?: RequestInit) {
  return fetch(origin + path, {
    ...init,
    headers: { ...turnsDetectAuthHeaders(token) },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
}

function jobPath(id: string) {
  if (!/^VT-[A-F0-9]{16}$/i.test(id)) throw new Error("TurnsDetect returned an invalid job ID.");
  return `/jobs/${encodeURIComponent(id)}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function submitTurnsDetectDocument(
  admin: any,
  options: OriginalityUploadOptions & { similarityVersion?: TurnsDetectSimilarityVersion },
) {
  const token = await loadToken(admin);
  const reportView = options.reportView === "match_groups" ? "class_view" : "originality";
  const similarityOnly = options.reportFormat === TURNSDETECT_SIMILARITY_FORMAT;
  const { status, id: submissionId } = await uploadInTurnsDetectBrowser(token, {
    filename: options.filename,
    mimeType: options.mimeType,
    bytes: options.bytes,
    fields: {
      report_type: similarityOnly ? TURNSDETECT_SIMILARITY_FORMAT : "turnitin_ai_plag",
      ...(!similarityOnly ? { report_view: reportView } : {}),
      ...(similarityOnly
        ? { similarity_version: options.similarityVersion ?? "new" }
        : reportView === "class_view" ? { similarity_version: "new" } : {}),
      title: options.reportTitle,
      author: [options.authorFirstName, options.authorLastName].filter(Boolean).join(" "),
      exclude_bibliography: String(options.excludeBibliography),
      exclude_quotes: String(options.excludeQuotes),
      exclude_cited: String(options.excludeCitations),
      exclude_small_matches: String(options.excludeSmallMatches),
      small_match_words: String(options.smallMatchThreshold ?? 8),
    },
  });
  if ([400, 401, 402, 403, 413, 415, 422, 429].includes(status)) {
    throw new Error(`TurnsDetect rejected the upload (HTTP ${status}). The check was not accepted.`);
  }
  if (status < 200 || status >= 300 || typeof submissionId !== "string" || !/^VT-[A-F0-9]{16}$/i.test(submissionId)) {
    throw new TurnsDetectAcceptanceUnknown();
  }
  return { submissionId, message: null };
}

function percentage(value: unknown) {
  if (value === "<1%") return 1;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?%?$/.test(value))) return null;
  const number = Number(String(value).replace(/%$/, ""));
  return Number.isFinite(number) && number >= 0 && number <= 100 ? Math.ceil(number) : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getTurnsDetectSubmissionStatus(admin: any, id: string): Promise<OriginalitySubmission | null> {
  const response = await request(await loadToken(admin), jobPath(id) + "/result");
  if ([404, 409, 425].includes(response.status)) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) throw new Error("TurnsDetect could not provide the job status.");
  const { summary } = await response.json();
  if (summary?.id !== id) throw new Error("TurnsDetect returned an unexpected job status.");
  const ai = percentage(summary.ai_score);
  const masked = summary.ai_score === "*%" || (ai != null && ai > 0 && ai < 20);
  return {
    id,
    status: summary.status === "complete" ? "completed" : summary.status,
    aiPercentage: masked ? null : ai,
    aiScoreIsAsterisk: masked,
    similarityPercentage: percentage(summary.sim_score),
    aiReportExists: summary.ai_pdf_available === true,
    similarityReportExists: summary.sim_pdf_available === true,
    aiUnavailableReason: summary.ai_status === "unavailable" ? "TurnsDetect did not generate an AI report for this document." : null,
    wordCount: Number.isSafeInteger(summary.word_count) ? summary.word_count : null,
    submittedAt: typeof summary.submitted_at === "string" ? summary.submitted_at : null,
    aiCompletedAt: null,
    similarityCompletedAt: null,
    refundReason: null,
    viewerAvailable: false,
    viewerUrl: null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function downloadTurnsDetectReport(admin: any, id: string, type: "ai" | "similarity") {
  const response = await request(await loadToken(admin), jobPath(id) + `/report/${type}.pdf`);
  if (!response.ok || !/^application\/pdf\b/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("TurnsDetect PDF is unavailable.");
  }
  const pdf = Buffer.from(await response.arrayBuffer());
  if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("TurnsDetect did not return a valid PDF.");
  return pdf;
}
