export type TurnitinCheckType = "ai_similarity" | "similarity_only";

export const TURNSDETECT_SIMILARITY_VERSIONS = ["new", "classic"] as const;
export type TurnsDetectSimilarityVersion = (typeof TURNSDETECT_SIMILARITY_VERSIONS)[number];

export const TURNSDETECT_SIMILARITY_FORMAT = "turnitin_similarity";

export function isTurnsDetectSimilarityOnly(job: {
  upstream_provider?: string | null;
  report_format?: string | null;
}): boolean {
  return job.upstream_provider === "turnsdetect" &&
    job.report_format === TURNSDETECT_SIMILARITY_FORMAT;
}

export function resolveTurnsDetectSimilarityOnly(
  usesTurnsDetect: boolean,
  checkType: TurnitinCheckType,
  overAiLimit: boolean,
  hasSimilarityAccess: boolean,
): boolean {
  if (checkType === "similarity_only") {
    if (!usesTurnsDetect) {
      throw new Error("Similarity Only is unavailable with the current report provider.");
    }
    if (!hasSimilarityAccess) {
      throw new Error("Similarity Only is not enabled for your account.");
    }
    return true;
  }
  if (usesTurnsDetect && overAiLimit) {
    throw new Error(hasSimilarityAccess
      ? "Select Similarity Only for documents over 30,000 words."
      : "AI + Similarity accepts up to 30,000 words per file. Please split this document.");
  }
  return false;
}
