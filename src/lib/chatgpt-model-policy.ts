import { isChatGptWorkModeModel } from "./chatgpt-work-mode";

/*
 * ChatGPT OneClick model policy (pure, no I/O).
 *
 * - "Astra" models (GPT-6 Astra, GPT-6.2 Astra, any later Astra) are not
 *   available to writers: they are removed from model lists and refused if a
 *   request still names one.
 * - The "Extra high" and "Max" thinking levels are not offered and are lowered
 *   to "High" if a request still carries them.
 * Only model lists and thinking-level lists are touched; chat titles and
 * messages that merely contain the word "astra" are left alone.
 */
export const CHATGPT_WRITER_MAX_EFFORT = "high";

const ASTRA = /(?:^|[-_.\s])astra(?:$|[-_.\s0-9])/i;
export const isDisabledChatGptModel = (v: unknown) => typeof v === "string" && ASTRA.test(v);

/** GPT-6.2 Sol is retired for writers: hidden from pickers, and requests naming it are moved to GPT-6.1 Sol. */
const RETIRED = /(?:^|[^0-9])6[-_.\s]2[-_.\s]sol(?:$|[^a-z])/i;
export const isRetiredChatGptModel = (v: unknown) => typeof v === "string" && RETIRED.test(v);
const isHiddenModel = (v: unknown) => isDisabledChatGptModel(v) || isRetiredChatGptModel(v);
const toReplacementModel = (v: string) => v.replace(/6([-_.\s])2/, (_m, sep: string) => `6${sep}1`);

const letters = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/[^a-z]/g, "") : "");
const DISABLED_EFFORTS = new Set(["xhigh", "extrahigh", "extra", "max", "maximum"]);
const KNOWN_EFFORTS = new Set([
  "none", "minimal", "min", "low", "light", "medium", "standard", "high", "extended", "heavy",
  ...DISABLED_EFFORTS,
]);
export const isDisabledChatGptEffort = (v: unknown) => DISABLED_EFFORTS.has(letters(v));

/** Keys that hold a thinking-level id or label inside a level option. */
const LEVEL_KEYS = ["thinking_effort", "reasoning_effort", "effort", "effort_level", "reasoning_level", "level", "id", "value", "slug", "label", "full_label", "short_label", "title", "name"];
/** Keys that hold the writer's chosen/default thinking level. */
const EFFORT_VALUE_KEYS = /^(?:thinking_effort|reasoning_effort|effort|effort_level|reasoning_level|default_thinking_effort|default_reasoning_effort|default_effort|selected_thinking_effort|max_thinking_effort|max_reasoning_effort)$/;

const levelValues = (o: any): string[] =>
  o && typeof o === "object" && !Array.isArray(o)
    ? LEVEL_KEYS.map((k) => o[k]).filter((x): x is string => typeof x === "string")
    : typeof o === "string" ? [o] : [];

const isLevelList = (arr: any[]) =>
  arr.length > 0 && arr.some((e) => levelValues(e).some((s) => KNOWN_EFFORTS.has(letters(s))));

/** Keys whose value names a model, model family or picker entry. */
const MODEL_NAME_KEYS = [
  "slug", "model_slug", "model", "category", "default_model", "human_category_name",
  "human_category_short_name", "model_version", "action_pill_short_name", "display_text",
  "display_text_full", "display_text_for_intelligence", "short_display_text_for_intelligence", "id",
];
/** A bare model id such as "gpt-6.2-astra-wm" (no spaces), as found in slug lists. */
const BARE_MODEL_ID = /^[a-z0-9._-]+$/i;
const isAstraKey = (k: string) => BARE_MODEL_ID.test(k) && isHiddenModel(k);

/** An entry in a model/category/version list that names an Astra model. */
function isAstraModelEntry(entry: any): boolean {
  if (typeof entry === "string") return BARE_MODEL_ID.test(entry) && isHiddenModel(entry);
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  if (MODEL_NAME_KEYS.some((k) => isHiddenModel(entry[k]))) return true;
  // A chat or project that merely mentions the word in its title is not a model entry.
  return typeof entry.slug === "string" && (isDisabledChatGptModel(entry.title) || isDisabledChatGptModel(entry.display_name));
}

/** Rewrites a ChatGPT JSON response for writers. */
export function applyChatGptWriterModelPolicy(value: any, depth = 0, workModeEnabled = true): any {
  if (depth > 40 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    // Drop disabled entries first, while their raw values are still visible.
    let kept = value.filter((v) => !isAstraModelEntry(v) && (
      workModeEnabled || !(isChatGptWorkModeModel(v) ||
        (v && typeof v === "object" && MODEL_NAME_KEYS.some(key => isChatGptWorkModeModel(v[key]))))
    ));
    if (isLevelList(kept)) kept = kept.filter((v) => !levelValues(v).some(isDisabledChatGptEffort));
    return kept.map((v) => applyChatGptWriterModelPolicy(v, depth + 1, workModeEnabled));
  }
  const out: any = {};
  for (const [key, item] of Object.entries(value)) {
    if (!workModeEnabled) {
      if (/^(?:work_mode_enabled|enable_work_mode|can_use_work_mode|supports_work_mode)$/i.test(key) && typeof item === "boolean") {
        out[key] = false;
        continue;
      }
      if (/^(?:default_model_slug|default_model|selected_model_slug)$/.test(key) && isChatGptWorkModeModel(item)) continue;
      if (isChatGptWorkModeModel(key)) continue;
    }
    if (isAstraKey(key)) continue; // e.g. a map keyed by "gpt-6-astra"
    // The default model must never be a retired one: use the previous generation instead.
    if (/^(?:default_model_slug|default_model|selected_model_slug)$/.test(key) && isRetiredChatGptModel(item)) { out[key] = toReplacementModel(item as string); continue; }
    // Default slider positions for a retired model move to its replacement rather than vanishing.
    if (key === "slider_settings" && Array.isArray(item)) {
      out[key] = applyChatGptWriterModelPolicy(
        item.map((e: any) => (e && typeof e === "object" && isRetiredChatGptModel(e.model_slug) ? { ...e, model_slug: toReplacementModel(e.model_slug) } : e)),
        depth + 1,
        workModeEnabled,
      );
      continue;
    }
    // Never auto-upgrade writers onto a hidden model.
    if (key === "model_upgrades" && item && typeof item === "object" && !Array.isArray(item)) {
      out[key] = Object.fromEntries(Object.entries(item as Record<string, unknown>).filter(([k, v]) => !isHiddenModel(k) && !isHiddenModel(v) && (workModeEnabled || (!isChatGptWorkModeModel(k) && !isChatGptWorkModeModel(v)))));
      continue;
    }
    if (EFFORT_VALUE_KEYS.test(key) && isDisabledChatGptEffort(item)) out[key] = CHATGPT_WRITER_MAX_EFFORT;
    else if (typeof item === "boolean" && /xhigh|extra_?high/i.test(key)) out[key] = false;
    else if (typeof item === "string" && (STRINGIFIED_CONFIG.test(item) || (!workModeEnabled && /work.?mode|[-_]wm\b/i.test(item))) && /^\s*[\[{]/.test(item)) {
      // Settings blobs are sometimes JSON stored inside a string.
      try { out[key] = JSON.stringify(applyChatGptWriterModelPolicy(JSON.parse(item), depth + 1, workModeEnabled)); } catch { out[key] = item; }
    } else out[key] = applyChatGptWriterModelPolicy(item, depth + 1, workModeEnabled);
  }
  return out;
}

const STRINGIFIED_CONFIG = /astra|xhigh|extra.?high|reasoning_effort|thinking_effort/i;

/**
 * The ChatGPT page embeds its picker settings in the HTML itself, inside
 * <script id="client-bootstrap" type="application/json">. Apply the same
 * policy to that block so Astra and the top levels are gone before the page loads.
 */
export function applyChatGptBootstrapPolicy(html: string, workModeEnabled = true): string {
  return html.replace(
    /(<script\b[^>]*\bid=["']client-bootstrap["'][^>]*>)([\s\S]*?)(<\/script>)/i,
    (whole, open: string, body: string, close: string) => {
      try {
        const policy = JSON.stringify(applyChatGptWriterModelPolicy(JSON.parse(body), 0, workModeEnabled)).replace(/</g, "\\u003c");
        return open + policy + close;
      } catch {
        return whole; // not parseable: leave the page untouched
      }
    },
  );
}

/** True when a writer request names an Astra model. */
export function requestUsesDisabledChatGptModel(payload: any): boolean {
  if (!payload || typeof payload !== "object") return false;
  return [payload.model, payload.model_slug, payload.model_id, payload.model_name, payload.settings?.model]
    .some(isDisabledChatGptModel);
}

/** Lowers any Extra high / Max level in a writer request to High. Returns true if changed. */
export function clampChatGptRequestEffort(payload: any, depth = 0): boolean {
  if (depth > 20 || !payload || typeof payload !== "object") return false;
  let changed = false;
  for (const [key, item] of Object.entries(payload)) {
    if (EFFORT_VALUE_KEYS.test(key) && isDisabledChatGptEffort(item)) {
      payload[key] = CHATGPT_WRITER_MAX_EFFORT;
      changed = true;
    } else if (item && typeof item === "object" && clampChatGptRequestEffort(item, depth + 1)) changed = true;
  }
  return changed;
}

/** Moves a writer request that names GPT-6.2 Sol onto GPT-6.1 Sol. Returns true if changed. */
export function downgradeRetiredChatGptRequestModel(payload: any): boolean {
  if (!payload || typeof payload !== "object") return false;
  let changed = false;
  for (const holder of [payload, payload.settings]) {
    if (!holder || typeof holder !== "object") continue;
    for (const k of ["model", "model_slug", "model_id", "model_name"]) {
      if (isRetiredChatGptModel(holder[k])) { holder[k] = toReplacementModel(holder[k]); changed = true; }
    }
  }
  return changed;
}
