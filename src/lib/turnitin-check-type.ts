export type TurnitinCheckType = "ai_similarity" | "similarity_only";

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
  acknowledgedAiLimit: boolean,
): boolean {
  if (checkType === "similarity_only") {
    if (!usesTurnsDetect) {
      throw new Error("Similarity Only is unavailable with the current report provider.");
    }
    return true;
  }
  if (!usesTurnsDetect || !overAiLimit) return false;
  if (!acknowledgedAiLimit) {
    throw new Error("Confirm that the document will receive a similarity report only.");
  }
  return true;
}
