export const CHATGPT_WORK_MODE_DISABLED = "Work Mode is turned off by your administrator. You can still use regular ChatGPT.";

export function isChatGptWorkModeModel(value: unknown): boolean {
  return typeof value === "string" && /(?:^|[-_.])(?:wm|work[-_.]mode)(?:$|[-_.])/i.test(value);
}

const isWorkMode = (value: unknown) =>
  typeof value === "string" && /^(?:work|work[-_ ]?mode)$/i.test(value);

export function isChatGptWorkModeRequest(url: URL, payload?: Record<string, any>): boolean {
  const path = url.pathname;
  if (/^\/(?:work|work-mode)(?:\/|$)/i.test(path)) return true;
  if (/^\/(?:backend-api|backend-anon)\/(?:work-mode|work_mode)(?:\/|$)/i.test(path)) return true;
  if (["mode", "workspace_mode"].some(key => isWorkMode(url.searchParams.get(key)))) return true;

  const config = [payload, payload?.settings, payload?.conversation_mode];
  return config.some(value => value && (
    [value.model, value.model_slug, value.model_id, value.model_name].some(isChatGptWorkModeModel) ||
    [value.mode, value.kind, value.workspace_mode, value.conversation_mode].some(isWorkMode) ||
    value.work_mode === true || value.is_work_mode === true
  )) || isWorkMode(payload?.conversation_mode);
}
