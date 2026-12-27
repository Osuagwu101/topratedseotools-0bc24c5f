import { strict as assert } from "node:assert";
import {
  downloadTurnsDetectApiReport,
  getTurnsDetectApiSubmissionStatus,
  parseTurnsDetectScores,
  parseTurnsDetectWordCount,
  submitTurnsDetectApiDocument,
  testTurnsDetectApiConnection,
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

// Wording taken from a real API report.
assert.deepEqual(parseTurnsDetectScores("similarity", "9%  Overall Similarity The combined total"), { score: 9, asterisk: false });
assert.deepEqual(parseTurnsDetectScores("similarity", "<1% Overall Similarity"), { score: 0, asterisk: false });
assert.deepEqual(parseTurnsDetectScores("ai", "*% detected as AI AI detection includes"), { score: null, asterisk: true });
assert.deepEqual(parseTurnsDetectScores("ai", "45% detected as AI"), { score: 45, asterisk: false });
assert.deepEqual(parseTurnsDetectScores("ai", "scores below the 20% threshold"), { score: null, asterisk: false });

// End to end with a small real PDF, so the reader itself is exercised.
function pdf(line: string) {
  const stream = `BT /F1 12 Tf 20 100 Td (${line}) Tj ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj${o}endobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}`;
  return new Response(body + `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
}
reply = (url) => url.endsWith("/results")
  ? Response.json({ downloads: { ai: "/api/v1/files/job_2/ai.pdf", similarity: "/api/v1/files/job_2/sim.pdf" } })
  : url.endsWith("ai.pdf") ? pdf("*% detected as AI")
  : url.endsWith("sim.pdf") ? pdf("9% Overall Similarity 3,746 Words")
  : Response.json({ id: "job_2", status: "complete" });
const scored = await getTurnsDetectApiSubmissionStatus(null, "job_2");
assert.equal(scored.similarityPercentage, 9);
assert.equal(scored.aiScoreIsAsterisk, true);
assert.equal(scored.wordCount, 3746);
assert.equal(parseTurnsDetectWordCount("Small matches (less than 8 words)"), null);

reply = () => Response.json({ balances: { ai_plag: { available: 11 }, similarity: { available: 0 } } });
const balance = await testTurnsDetectApiConnection();
assert.equal(balance.aiPlagCredits, 11);
assert.equal(balance.similarityCredits, 0);

console.log("TurnsDetect API adapter: submit, retry key, unclear replies, status and report links passed.");
