import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const directory = join(homedir(), ".config", "topratedseotools");
const storageBuckets = new Set(["turnitin-source", "turnitin-reports", "chatgpt-private-attachments"]);
const sourceLimit = 100 * 1024 * 1024;
const day = 86_400_000;
type Ticket = { bucket: string; path: string; method: "GET" | "PUT"; exp: number; bytes?: number; mime?: string };
type StorageOptions = { contentType?: string; cacheControl?: string; upsert?: boolean };
type R2Client = { fetch(input: string, init?: RequestInit): Promise<Response> };

const loadConfig = async () => {
  const mode = (await readFile(join(directory, "r2-mode"), "utf8").catch(() => "")).trim();
  if (mode !== "rollout" && mode !== "r2-only") return null;
  const settings = new Map((await readFile(join(directory, "r2.env"), "utf8")).trim().split("\n").map((line) => {
    const separator = line.indexOf("=");
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));
  const endpoint = settings.get("R2_ENDPOINT")?.replace(/\/$/, "");
  const bucket = settings.get("R2_BUCKET");
  const accessKeyId = settings.get("R2_ACCESS_KEY_ID");
  const secretAccessKey = settings.get("R2_SECRET_ACCESS_KEY");
  if (!endpoint || !/^https:\/\/[a-z0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint) ||
      bucket !== "topratedseotools-private" || !accessKeyId || !secretAccessKey) {
    throw Error("Private storage configuration is unavailable.");
  }
  const require = createRequire(join(homedir(), "deploy", "r2-runtime", "package.json"));
  const { AwsClient } = require("aws4fetch");
  const client: R2Client = new AwsClient({ accessKeyId, secretAccessKey, region: "auto", service: "s3", retries: 2 });
  return { mode, endpoint, bucket, secretAccessKey, client };
};

type Config = NonNullable<Awaited<ReturnType<typeof loadConfig>>>;

function objectUrl(config: Config, bucket: string, path: string) {
  const segments = path.split("/");
  if (!storageBuckets.has(bucket) || segments.some((part) => !part || part === "." || part === "..")) {
    throw Error("Invalid private storage location.");
  }
  return config.endpoint + "/" + config.bucket + "/" + [bucket, ...segments].map(encodeURIComponent).join("/");
}

function signature(config: Config, payload: string) {
  return createHmac("sha256", config.secretAccessKey).update("toprated-storage-ticket/v1:").update(payload).digest();
}

function ticketUrl(config: Config, ticket: Ticket) {
  objectUrl(config, ticket.bucket, ticket.path);
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return "/api/private-object?ticket=" + payload + "." + signature(config, payload).toString("base64url");
}

function expired(bucket: string, response: Response) {
  if (bucket === "chatgpt-private-attachments") return false;
  const storedAt = Date.parse(response.headers.get("last-modified") ?? "");
  return Number.isFinite(storedAt) && storedAt + 14 * day <= Date.now();
}

function failure(message: string) {
  return { data: null, error: { message } };
}

// Existing callers still perform ownership checks before using this bucket wrapper.
export async function privateBucket(admin: any, bucket: string) {
  const prior = admin.storage.from(bucket);
  if (!storageBuckets.has(bucket)) return prior;
  const config = await loadConfig();
  if (!config) return prior;
  const objectFetch = (path: string, init?: RequestInit) =>
    config.client.fetch(objectUrl(config, bucket, path), { signal: AbortSignal.timeout(90_000), ...init });

  return {
    async upload(path: string, bytes: Uint8Array | Blob, options: StorageOptions = {}) {
      const body = bytes instanceof Blob ? await bytes.arrayBuffer() : new Uint8Array(bytes).buffer;
      const headers = new Headers({ "content-type": options.contentType ?? "application/octet-stream" });
      if (!options.upsert) headers.set("if-none-match", "*");
      const response = await objectFetch(path, { method: "PUT", body, headers });
      if (!response.ok) return failure("Private storage rejected the upload.");
      return { data: { path }, error: null };
    },
    async download(path: string) {
      const response = await objectFetch(path);
      if (response.status === 404 && (config.mode === "rollout" || bucket === "turnitin-source")) {
        const staged = await prior.download(path);
        if (bucket !== "turnitin-source" || staged.error || !staged.data) return staged;
        const bytes = await staged.data.arrayBuffer();
        const promoted = await objectFetch(path, {
          method: "PUT", body: bytes,
          headers: { "content-type": staged.data.type || "application/octet-stream", "if-none-match": "*" },
        });
        if (!promoted.ok && promoted.status !== 412) return failure("Could not move the uploaded source into private storage.");
        if (config.mode === "r2-only" && promoted.ok) await prior.remove([path]);
        return staged;
      }
      if (!response.ok || expired(bucket, response)) {
        await response.body?.cancel();
        return failure(response.status === 404 || expired(bucket, response) ? "This file has expired." : "Private storage could not read the file.");
      }
      return { data: await response.blob(), error: null };
    },
    async createSignedUrl(path: string, seconds: number, options?: { download?: string }) {
      const response = await objectFetch(path, { method: "HEAD" });
      if (response.status === 404 && config.mode === "rollout") return prior.createSignedUrl(path, seconds, options);
      if (!response.ok || expired(bucket, response)) {
        return failure(response.status === 404 || expired(bucket, response) ? "This file has expired." : "Private storage could not prepare the download.");
      }
      return { data: { signedUrl: ticketUrl(config, { bucket, path, method: "GET", exp: Date.now() + seconds * 1000 }) }, error: null };
    },
    async remove(paths: string[]) {
      for (const path of paths) {
        const response = await objectFetch(path, { method: "DELETE" });
        if (!response.ok && response.status !== 404) return failure("Private storage could not remove the file.");
      }
      if (config.mode === "rollout") return prior.remove(paths);
      return { data: [], error: null };
    },
  };
}

export async function newPrivateSourceUpload(path: string, bytes: number, mime: string) {
  const config = await loadConfig();
  // The public Nginx listener caps request bodies at 30 MiB. Larger files use
  // the existing signed staging upload and are promoted before processing.
  if (!config || bytes > 25 * 1024 * 1024) return null;
  return ticketUrl(config, { bucket: "turnitin-source", path, method: "PUT", exp: Date.now() + 600_000, bytes, mime });
}

export async function servePrivateObject(request: Request) {
  const token = new URL(request.url).searchParams.get("ticket") ?? "";
  if (!/^[a-zA-Z0-9_-]{1,1500}\.[a-zA-Z0-9_-]{43}$/.test(token)) return new Response(null, { status: 403 });
  const config = await loadConfig();
  if (!config) return new Response(null, { status: 503 });
  const [payload, rawSignature] = token.split(".");
  const supplied = Buffer.from(rawSignature, "base64url");
  const expected = signature(config, payload);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return new Response(null, { status: 403 });

  const ticket = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Ticket;
  if (ticket.method !== request.method || !Number.isFinite(ticket.exp) || ticket.exp < Date.now()) {
    return new Response(null, { status: 403 });
  }
  const url = objectUrl(config, ticket.bucket, ticket.path);
  if (ticket.method === "PUT") {
    const size = ticket.bytes ?? 0;
    if (ticket.bucket !== "turnitin-source" || size < 1 || size > sourceLimit ||
        request.headers.get("content-length") !== String(size) || !request.body) {
      return new Response(null, { status: 400 });
    }
    const reader = request.body.getReader();
    const bytes = new Uint8Array(size);
    let offset = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        if (offset + part.value.length > size) return new Response(null, { status: 400 });
        bytes.set(part.value, offset);
        offset += part.value.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (offset !== size) return new Response(null, { status: 400 });
    const response = await config.client.fetch(url, {
      method: "PUT", body: bytes.buffer, signal: AbortSignal.timeout(90_000),
      headers: { "content-type": ticket.mime ?? "application/octet-stream", "if-none-match": "*" },
    });
    return new Response(null, { status: response.ok ? 204 : response.status === 412 ? 409 : 502 });
  }
  const response = await config.client.fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok || expired(ticket.bucket, response)) {
    await response.body?.cancel();
    return new Response(null, { status: response.status === 404 || expired(ticket.bucket, response) ? 410 : 502 });
  }
  return new Response(response.body, { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": "attachment",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  } });
}
