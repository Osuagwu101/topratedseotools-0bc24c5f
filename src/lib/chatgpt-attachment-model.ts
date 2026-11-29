import { historyBranchMessages, type HistorySnapshot } from "./chatgpt-history-model";
import { attachmentFileIds, providerFileId } from "./chatgpt-file-reference-model";
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** A provider-issued first-party content link, never a client-supplied ownership claim. */
export function providerDownloadFileId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw, "https://chatgpt.com");
    if (u.origin !== "https://chatgpt.com" || u.username || u.password) return null;
    const id = u.pathname === "/backend-api/estuary/content" ? u.searchParams.get("id") :
      u.pathname.match(/^\/backend-api\/files\/download\/(file[-_][A-Za-z0-9_-]+)$/)?.[1];
    return providerFileId(id) ?? null;
  } catch { return null; }
}
export type AttachmentRef = {
  key: string;
  messageId: string;
  role: string;
  kind: "file" | "image" | "download" | "unsupported";
  fileId?: string;
  path?: string;
  name: string;
  mime: string;
  width?: number;
  height?: number;
};
export const imagePointerFileId = (v: unknown) =>
  providerFileId(typeof v === "string" ? v.replace(/^(?:file-service|sediment):\/\//, "") : null);
const name = (v: unknown, fallback: string) =>
  String(v || fallback)
    .split(/[\\/]/)
    .pop()!
    .replace(/[\x00-\x1f\x7f]/g, "")
    .slice(0, 240) || fallback;
/** Only visible messages can supply downloadable or replayable attachments. Never follow arbitrary URLs. */
export function attachmentRefs(snapshot: HistorySnapshot): AttachmentRef[] {
  const refs = new Map<string, AttachmentRef>();
  for (const m of historyBranchMessages(snapshot)) {
    const generated = m.author?.role === "tool";
    if (!generated && !["user", "assistant"].includes(m.author?.role)) continue;
    const messageId = String(m.id ?? "");
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(messageId)) continue;
    const add = (r: Omit<AttachmentRef, "key" | "messageId" | "role">) => {
      const key = messageId + ":" + (r.fileId ?? r.path ?? r.name);
      const old = refs.get(key);
      refs.set(key, {
        ...old,
        ...r,
        name: old?.name ?? r.name,
        mime: old?.mime && old.mime !== "application/octet-stream" ? old.mime : r.mime,
        kind: old?.kind === "image" ? "image" : r.kind,
        key,
        messageId,
        role: generated ? "assistant" : m.author.role,
      });
    };
    for (const a of generated ? [] : m.metadata?.attachments ?? []) {
      const ids = attachmentFileIds(a);
      const id = ids.length === 1 ? ids[0] : undefined;
      add({
        kind: id ? "file" : "unsupported",
        fileId: id,
        name: name(a.name, "attachment"),
        mime: String(a.mime_type ?? "application/octet-stream"),
      });
    }
    for (const p of m.content?.parts ?? []) {
      if (typeof p === "string") {
        if (generated) continue;
        for (const match of p.matchAll(/\[[^\]\n]*\]\(sandbox:(\/mnt\/data\/[^)\r\n]+)\)/g)) {
          let path: string;
          try {
            path = decodeURIComponent(match[1]);
          } catch {
            continue;
          }
          if (path.length > 1000 || /[\x00-\x1f]/.test(path) || path.split("/").includes(".."))
            continue;
          add({
            kind: "download",
            path,
            name: name(path, "download"),
            mime: "application/octet-stream",
          });
        }
      } else if (p && typeof p === "object") {
        const raw = p.asset_pointer ?? p.image_asset_pointer,
          id = imagePointerFileId(raw);
        // Tool text and arbitrary tool outputs must never become replay context.
        if (generated && (p.content_type !== "image_asset_pointer" || !id)) continue;
        add({
          kind: id ? "image" : "unsupported",
          fileId: id,
          name: name(p.name, id ? id + ".png" : "unsupported attachment"),
          mime: "image/png",
          width: Number(p.width) || undefined,
          height: Number(p.height) || undefined,
        });
      }
    }
  }
  return [...refs.values()];
}
export function signedAssetUrl(raw: unknown): URL {
  if (typeof raw !== "string") throw Error("Missing provider attachment URL.");
  const u = new URL(raw);
  // Exact provider storage suffixes; never send the official login to these hosts.
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !(
      u.hostname.endsWith(".oaiusercontent.com") ||
      u.hostname.endsWith(".blob.core.windows.net") ||
      u.hostname === "files.oaiusercontent.com"
    )
  )
    throw Error("Unsupported provider attachment host.");
  return u;
}
export async function boundedBytes(
  response: Response,
  max = MAX_ATTACHMENT_BYTES,
): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > max)
    throw Error("Attachment exceeds the 25 MB backup limit.");
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > max) throw Error("Attachment exceeds the 25 MB backup limit.");
      chunks.push(next.value);
    }
  } catch (e) {
    await reader.cancel();
    throw e;
  }
  const out = new Uint8Array(size);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
