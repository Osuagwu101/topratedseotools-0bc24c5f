const RESPONSES_URL = "https://api.openai.com/v1/responses";
export const MAX_CHATGPT_UPLOAD = 20 * 1024 * 1024;
export const MAX_CHATGPT_TEXT = 90_000;

export type ChatText = { role: "user" | "assistant"; text: string };

const mediaTypes: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export function chatGptApiCredential() {
  return process.env.CHATGPT_ONECLICK_OPENAI_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim();
}

export class ChatGptInputError extends Error {}

export async function requestChatGptReply(
  history: ChatText[],
  prompt: string,
  attachment: File | null,
  apiKey: string,
  send: typeof fetch = fetch,
) {
  const textLength = history.reduce((length, message) => length + message.text.length, prompt.length);
  if (textLength > MAX_CHATGPT_TEXT) {
    throw new ChatGptInputError("This chat is too long to continue. Start a new chat and copy in the context you need.");
  }

  const content: Array<Record<string, string>> = [{ type: "input_text", text: prompt }];
  if (attachment) {
    const extension = attachment.name.split(".").pop()?.toLowerCase() ?? "";
    const mime = Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : undefined;
    if (!mime || attachment.size > MAX_CHATGPT_UPLOAD) {
      throw new ChatGptInputError("Attach one PDF, DOCX, TXT, PNG, JPEG or WebP file up to 20 MB.");
    }
    const encoded = Buffer.from(await attachment.arrayBuffer()).toString("base64");
    const data = `data:${mime};base64,${encoded}`;
    content.push(mime.startsWith("image/")
      ? { type: "input_image", image_url: data, detail: "auto" }
      : { type: "input_file", file_data: data, filename: `attachment.${extension}` });
  }

  // Construct the provider request exclusively from approved content and server settings.
  // No browser Request, browser headers, cookies, URLs, or account/session identifiers enter here.
  const response = await send(RESPONSES_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.CHATGPT_ONECLICK_MODEL?.trim() || "gpt-5.4-mini",
      store: false,
      max_output_tokens: 4096,
      input: [
        ...history.filter(message => message.text).map(({ role, text }) => ({ role, content: text })),
        { role: "user", content },
      ],
    }),
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenAI response HTTP ${response.status}`);
  }

  const result = await response.json() as {
    output?: Array<{
      type: string;
      role?: string;
      content?: Array<{ type: string; text?: string; refusal?: string }>;
    }>;
  };
  const answer = result.output?.filter(item => item.type === "message" && item.role === "assistant")
    .flatMap(item => item.content ?? [])
    .map(part => part.type === "output_text" ? part.text : part.type === "refusal" ? part.refusal : "")
    .filter(Boolean).join("\n\n");
  if (!answer) throw new Error("OpenAI returned no visible response.");
  return answer;
}
