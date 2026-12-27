import { TURNSDETECT_SIMILARITY_FORMAT, type TurnsDetectSimilarityVersion } from "@/lib/turnitin-check-type";
import type { OriginalitySubmission, OriginalityUploadOptions } from "@/lib/turnitin-originality.server";

const origin = "https://turnsdetect.com";
const base = origin + "/api/v1";

export const turnsDetectApiConfigured = () => Boolean(process.env.TURNSDETECT_API_KEY?.trim());

export class TurnsDetectApiAcceptanceUnknown extends Error {
  constructor(message?: string) {
    super(message ?? "TurnsDetect API acceptance could not be confirmed. Retry this check to reuse the same submission key.");
  }
}

async function request(url: string, init?: RequestInit) {
  const key = process.env.TURNSDETECT_API_KEY?.trim();
  if (!key) throw new Error("TurnsDetect API requires a server-side key.");
  return fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(init?.method === "POST" ? 120_000 : 30_000),
    ...init,
    headers: { ...init?.headers, Authorization: `Bearer ${key}` },
  });
}

function httpError(response: Response) {
  const id = response.headers.get("x-request-id");
  const reference = id && /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? ` Reference: ${id}.` : "";
  const retryAfter = response.headers.get("retry-after");
  const retry = retryAfter && /^\d{1,6}$/.test(retryAfter) ? ` Retry after ${retryAfter} seconds.` : "";
  return new Error(`TurnsDetect API returned HTTP ${response.status}.${reference}${retry}`);
}

async function readJson(url: string) {
  const response = await request(url);
  if (!response.ok) throw httpError(response);
  return response.json();
}

export async function testTurnsDetectApiConnection() {
  const balance = await readJson(base + "/balance");
  if (!balance || typeof balance !== "object" || Array.isArray(balance)) {
    throw new Error("TurnsDetect API did not return a valid balance response.");
  }
  const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    expiresAt: typeof balance.key_expires_at === "string" ? balance.key_expires_at : null,
    aiPlagCredits: count(balance.balances?.ai_plag?.available),
    similarityCredits: count(balance.balances?.similarity?.available),
  };
}

export async function submitTurnsDetectApiDocument(
  _admin: unknown,
  options: OriginalityUploadOptions & { similarityVersion?: TurnsDetectSimilarityVersion },
) {
  if (!turnsDetectApiConfigured()) throw new Error("TurnsDetect API requires a server-side key.");
  const similarityOnly = options.reportFormat === TURNSDETECT_SIMILARITY_FORMAT;
  const version = similarityOnly ? options.similarityVersion ?? "new" : "new";
  const classView = version === "classic" || options.reportView === "match_groups";
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(options.bytes)], { type: options.mimeType }), options.filename);
  form.set("report_type", similarityOnly ? TURNSDETECT_SIMILARITY_FORMAT : "turnitin_ai_plag");
  if (!similarityOnly || version === "classic") form.set("report_view", classView ? "class_view" : "originality");
  form.set("similarity_version", version);
  form.set("exclude_bibliography", String(options.excludeBibliography));
  form.set("exclude_quotes", String(options.excludeQuotes));
  form.set("exclude_cited", String(options.excludeCitations));
  form.set("exclude_small_matches", String(options.excludeSmallMatches));
  form.set("small_match_words", String(options.smallMatchThreshold ?? 8));

  const response = await request(base + "/submissions", {
    method: "POST",
    headers: { "Idempotency-Key": options.uploadToken },
    body: form,
  }).catch(() => { throw new TurnsDetectApiAcceptanceUnknown(); });
  if ([400, 401, 402, 403, 411, 413, 415, 422].includes(response.status)) throw httpError(response);
  if (!response.ok) throw new TurnsDetectApiAcceptanceUnknown(
    `${httpError(response).message} Retry this check to reuse the same submission key.`,
  );
  const result = await response.json().catch(() => { throw new TurnsDetectApiAcceptanceUnknown(); });
  const id = result?.items?.[0]?.id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new TurnsDetectApiAcceptanceUnknown();
  }
  return { submissionId: id, message: null };
}

function submissionUrl(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid TurnsDetect API job ID.");
  return `${base}/submissions/${id}`;
}

// The API returns no percentages, so read them from the report's first pages.
// Turnitin prints the document's word count in the report's details, e.g. "3,746 Words".
export function parseTurnsDetectWordCount(text: string) {
  const match = text.replace(/\s+/g, " ").match(/\b(\d{1,3}(?:,\d{3})+|\d+) Words\b/);
  const words = match ? Number(match[1].replaceAll(",", "")) : 0;
  return words > 0 ? words : null;
}

export function parseTurnsDetectScores(type: "ai" | "similarity", text: string) {
  const flat = text.replace(/\s+/g, " ");
  const match = type === "similarity"
    ? flat.match(/(<\s?1|\d{1,3}) ?% (?:Overall Similarity|SIMILARITY INDEX)/i)
    : flat.match(/(\*|\d{1,3}) ?% detected as AI/i);
  if (!match) return { score: null, asterisk: false };
  if (match[1] === "*") return { score: null, asterisk: true };
  const score = match[1].startsWith("<") ? 0 : Number(match[1]);
  return { score: score <= 100 ? score : null, asterisk: false };
}

async function pdfText(bytes: Uint8Array) {
  // Load the worker in-process: its default relative path does not survive bundling.
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs" as string);
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs" as string);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false });
  try {
    const doc = await task.promise;
    let text = "";
    for (let n = 1; n <= Math.min(4, doc.numPages); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      text += content.items.map((item: { str?: string }) => item.str ?? "").join(" ") + " ";
    }
    return text;
  } finally {
    await task.destroy();
  }
}

// A report that cannot be read never blocks completion; history then says "In PDF".
async function readScore(id: string, type: "ai" | "similarity") {
  try {
    const text = await pdfText(await downloadTurnsDetectApiReport(null, id, type));
    return { ...parseTurnsDetectScores(type, text), words: parseTurnsDetectWordCount(text) };
  } catch (error) {
    console.warn(JSON.stringify({ component: "turnsdetect-api", step: "score-unread", id, type,
      error: error instanceof Error ? error.message : "unknown" }));
    return { score: null, asterisk: false, words: null };
  }
}

export async function getTurnsDetectApiSubmissionStatus(
  _admin: unknown, id: string,
): Promise<OriginalitySubmission> {
  const url = submissionUrl(id);
  const job = await readJson(url);
  if (job?.id !== id || !["queued", "processing", "complete", "failed", "cancelled", "expired"].includes(job.status)) {
    throw new Error("TurnsDetect API returned an unexpected job status.");
  }
  const results = job.status === "complete" ? await readJson(url + "/results") : null;
  const hasAi = typeof results?.downloads?.ai === "string";
  const hasSimilarity = typeof results?.downloads?.similarity === "string";
  const [ai, similarity] = await Promise.all([
    hasAi ? readScore(id, "ai") : null,
    hasSimilarity ? readScore(id, "similarity") : null,
  ]);
  return {
    id,
    status: results ? "completed" : ["cancelled", "expired"].includes(job.status) ? "failed" : job.status,
    aiPercentage: ai?.score ?? null,
    aiScoreIsAsterisk: ai?.asterisk ?? false,
    similarityPercentage: similarity?.score ?? null,
    aiReportExists: hasAi,
    similarityReportExists: hasSimilarity,
    aiUnavailableReason: typeof results?.ai_notice === "string" ? results.ai_notice.trim().slice(0, 500) || null : null,
    wordCount: similarity?.words ?? ai?.words ?? null,
    submittedAt: null,
    aiCompletedAt: null,
    similarityCompletedAt: null,
    refundReason: null,
    viewerAvailable: false,
    viewerUrl: null,
  };
}

export async function downloadTurnsDetectApiReport(_admin: unknown, id: string, type: "ai" | "similarity") {
  const results = await readJson(submissionUrl(id) + "/results");
  const link = results?.downloads?.[type];
  if (typeof link !== "string" || !link) throw new Error("TurnsDetect API PDF is unavailable.");
  const url = new URL(link, origin);
  if (url.origin !== origin || url.username || url.password ||
      !url.pathname.startsWith(`/api/v1/files/${id}/`) || !url.pathname.endsWith(".pdf")) {
    throw new Error("TurnsDetect API returned an unexpected report link.");
  }
  const response = await request(url.href);
  if (!response.ok) throw httpError(response);
  const pdf = Buffer.from(await response.arrayBuffer());
  if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("TurnsDetect API did not return a valid PDF.");
  }
  return pdf;
}
