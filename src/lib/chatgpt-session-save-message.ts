/** Gateway responses must never be rendered as an HTML-filled toast. */
export function chatGptSessionSaveMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/<(?:!doctype|html|head|script|body)\b|\b50[234]\b|gateway.{0,12}time/i.test(message)) {
    return "The server took too long to respond. Refresh account status before retrying; the save may still be running.";
  }
  return message && message.length <= 1000 ? message : "Could not update the ChatGPT account. Refresh account status before retrying.";
}
