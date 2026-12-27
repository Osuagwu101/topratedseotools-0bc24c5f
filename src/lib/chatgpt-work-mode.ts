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

export function routeToRegularChatGpt(url: URL, payload?: Record<string, any>): boolean {
  const workChat = url.pathname.match(/^\/(?:work|work-mode)\/(?:c\/)?([0-9a-f-]{36})\/?$/i);
  if (workChat) url.pathname = `/c/${workChat[1]}`;
  else if (/^\/(?:work|work-mode)\/?$/i.test(url.pathname)) url.pathname = "/";

  for (const key of ["mode", "workspace_mode"]) {
    if (isWorkMode(url.searchParams.get(key))) url.searchParams.delete(key);
  }
  if (isChatGptWorkModeModel(url.searchParams.get("model"))) url.searchParams.delete("model");

  let changed = false;
  for (const fields of [payload, payload?.settings, payload?.conversation_mode]) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) continue;
    for (const key of ["model", "model_slug", "model_id", "model_name"]) {
      if (isChatGptWorkModeModel(fields[key])) {
        fields[key] = "auto";
        changed = true;
      }
    }
    for (const key of ["mode", "kind", "workspace_mode", "conversation_mode", "work_mode", "is_work_mode"]) {
      if (isWorkMode(fields[key]) || (["work_mode", "is_work_mode"].includes(key) && fields[key] === true)) {
        delete fields[key];
        changed = true;
      }
    }
  }
  if (payload?.conversation_mode && typeof payload.conversation_mode === "object" &&
    !Array.isArray(payload.conversation_mode) && Object.keys(payload.conversation_mode).length === 0 && changed) {
    delete payload.conversation_mode;
  }
  return changed;
}

/**
 * ChatGPT can open with Work already selected, and hiding the Work button does
 * not change the selection. While Work is off, press Chat whenever Work is on.
 * The timer also covers hydration, keyboard shortcuts and later page changes.
 */
export const CHATGPT_CHAT_ONLY_SCRIPT = `<script>(()=>{const pick=()=>{const group=document.querySelector('[role="group"][aria-label="Composer mode"]');if(!group)return;const [chat,work]=group.querySelectorAll(':scope>button');if(work&&work.getAttribute('aria-pressed')==='true')chat.click()};setInterval(pick,300)})();</script>`;
