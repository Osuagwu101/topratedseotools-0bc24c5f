export const TURNITIN_PROVIDERS = ["originality_report", "turnsdetect", "turnsdetect_api"] as const;
export type TurnitinProvider = (typeof TURNITIN_PROVIDERS)[number];

export type TurnitinCheckType = "ai_similarity" | "similarity_only";

export const TURNSDETECT_SIMILARITY_VERSIONS = ["new", "classic"] as const;
export type TurnsDetectSimilarityVersion = (typeof TURNSDETECT_SIMILARITY_VERSIONS)[number];

export const TURNSDETECT_SIMILARITY_FORMAT = "turnitin_similarity";

export function isTurnsDetectSimilarityOnly(job: {
  upstream_provider?: string | null;
  report_format?: string | null;
}): boolean {
  return (job.upstream_provider === "turnsdetect" || job.upstream_provider === "turnsdetect_api") &&
    job.report_format === TURNSDETECT_SIMILARITY_FORMAT;
}

export function resolveTurnsDetectSimilarityOnly(
  usesTurnsDetect: boolean,
  checkType: TurnitinCheckType,
  overAiLimit: boolean,
  hasSimilarityAccess: boolean,
  confirmedOverLimit = false,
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
    if (!confirmedOverLimit) {
      throw new Error("Confirm that files over 30,000 words will receive a similarity report only.");
    }
    return true;
  }
  return false;
}
