import { strict as assert } from "node:assert";
import {
  downloadTurnsDetectApiReport,
  getTurnsDetectApiSubmissionStatus,
  submitTurnsDetectApiDocument,
  TurnsDetectApiAcceptanceUnknown,
} from "../src/lib/turnsdetect-api.server";

process.env.TURNSDETECT_API_KEY = "test-key";
const calls: { url: string; init: any }[] = [];
let reply: (url: string) => Response;
globalThis.fetch = (async (url: any, init: any) => {
  calls.push({ url: String(url), init });
  return reply(String(url));
}) as typeof fetch;

const options: any = {
  filename: "a.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1, 2, 3]),
  uploadToken: "token-1", excludeBibliography: true, excludeQuotes: false,
  excludeCitations: false, excludeSmallMatches: false, smallMatchThreshold: null,
  reportView: "match_groups",
};

reply = () => Response.json({ items: [{ id: "job_1" }] });
assert.equal((await submitTurnsDetectApiDocument(null, options)).submissionId, "job_1");
assert.equal(calls[0].init.headers["Idempotency-Key"], "token-1");
assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");

// An unclear reply must never be treated as a rejection (no second charge or slot).
reply = () => new Response("bad gateway", { status: 502 });
await assert.rejects(submitTurnsDetectApiDocument(null, options), TurnsDetectApiAcceptanceUnknown);
assert.equal(calls[1].init.headers["Idempotency-Key"], "token-1");
reply = () => new Response("no credit", { status: 402 });
await assert.rejects(submitTurnsDetectApiDocument(null, options), /HTTP 402/);

reply = (url) => url.endsWith("/results")
  ? Response.json({ downloads: { ai: "/api/v1/files/job_1/ai.pdf", similarity: "https://evil.example/x.pdf" } })
  : Response.json({ id: "job_1", status: "complete" });
const status = await getTurnsDetectApiSubmissionStatus(null, "job_1");
assert.equal(status.status, "completed");
assert.equal(status.aiReportExists, true);
await assert.rejects(downloadTurnsDetectApiReport(null, "job_1", "similarity"), /unexpected report link/);

console.log("TurnsDetect API adapter: submit, retry key, unclear replies, status and report links passed.");
