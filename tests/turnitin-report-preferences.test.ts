import { readFileSync } from "node:fs";
import { deepStrictEqual, rejects } from "node:assert";
import { createContext, runInContext } from "node:vm";
import { readTurnsDetectBalance, submitTurnsDetectDocument } from "../src/lib/turnsdetect-jobs.server";
import { encryptTurnsDetectSession } from "../src/lib/turnsdetect-token-session.server";
import {
  DEFAULT_TURNITIN_REPORT_PREFERENCES as defaults,
  DEFAULT_TURNSDETECT_UPLOAD_SETTINGS as turnsDetectDefaults,
  turnitinReportPreferencesSchema,
  reportDownloadFilename,
  prefsToRow,
  prefsFromRow,
} from "../src/lib/turnitin-report-preferences";

let passed = 0;
let failed = 0;
function check(assertion: boolean, name: string) {
  if (!assertion) { failed++; console.error("FAIL", name); }
  else { passed++; console.log("PASS", name); }
}
check(defaults.compareInternet && defaults.comparePublications && defaults.compareSubmittedWorks,
  "Originality comparison collections initially enabled");
check(defaults.excludeBibliography && defaults.excludeQuotes && !defaults.excludeCitations && !defaults.excludeSmallMatches,
  "previous Turnitin exclusions preserved as defaults");
check(defaults.reportView === "sources" && defaults.aiReportPrefix === "AI_" && defaults.similarityReportPrefix === "SI_",
  "report view preserved and default similarity prefix capitalized");
check(turnitinReportPreferencesSchema.safeParse(defaults).success,"defaults validate");
check(!turnitinReportPreferencesSchema.safeParse({...defaults, compareInternet:false, comparePublications:false, compareSubmittedWorks:false}).success,
  "at least one comparison collection required");
check(!turnitinReportPreferencesSchema.safeParse({...defaults, aiReportPrefix: "bad/"}).success &&
      !turnitinReportPreferencesSchema.safeParse({...defaults, similarityReportPrefix: "bad\\name"}).success,
  "unsafe prefixes rejected");
check(!turnitinReportPreferencesSchema.safeParse({...defaults, smallMatchMode: "words", smallMatchThreshold: 2}).success,
  "threshold validation prevents unsupported exclusion ranges");
check(prefsFromRow(prefsToRow(defaults)).reportView === "sources", "database roundtrip maps defaults");
check(reportDownloadFilename("Example.docx", "ai", defaults) === "AI_Example.pdf" &&
      reportDownloadFilename("Example.docx", "similarity", defaults) === "SI_Example.pdf",
  "default AI_/SI_ prefixes appear on downloads");
check(reportDownloadFilename("Essay.docx","ai",{ ...defaults,useFilenamePrefixes:false}) === "Essay.pdf",
  "original filename mode works");
check(reportDownloadFilename("Folder/Chapter.ONE.docx", "ai", { ...defaults, aiReportPrefix: "Custom_"}) === "Custom_Chapter.ONE.pdf",
  "custom prefix removes original extension and path");
const ws=readFileSync("src/components/turnitin/TurnitinWorkspace.tsx","utf8");
const api=readFileSync("src/lib/turnitin-report-preferences.functions.ts","utf8");
const ui=readFileSync("src/components/turnitin/TurnitinReportSettingsButton.tsx","utf8");
const download=readFileSync("src/lib/turnitin.functions.ts","utf8");
const migration=readFileSync("supabase/migrations/20261009145000_turnitin_report_preferences.sql","utf8");
const newDefaultMigration=readFileSync("supabase/migrations/20261009151000_turnitin_similarity_prefix_uppercase.sql","utf8");
check(ws.includes("<TurnitinReportSettingsButton") && ws.includes('placeholder="Search document name"'),
  "report settings appear in History toolbar");
check(ws.includes('enabled: canConfigureUpload && provider === "originality_report"') &&
  ws.includes("setExcludeBibliography(p.excludeBibliography)") &&
  ws.includes("setReportView(p.reportView)"),"saved exclusions and report view are loaded for new uploads");
check(ui.includes("Compare submissions with") && ui.includes("Exclude from Similarity Report") &&
      ui.includes("Default report view") && ui.includes("Downloaded report file names") &&
      ui.includes("Save settings") && ui.includes("Reset"),"four reference sections with save and reset");
check(ui.includes("does not change its active upstream source databases"),
  "provider database limits disclosed rather than misrepresented");
check(api.includes(".middleware([requireSupabaseAuth])") &&
  api.includes("user_id: context.userId") &&
  api.includes('.eq("user_id", context.userId)') &&
  api.includes('onConflict: "user_id"'),
  "server saves and resets only authenticated user's preferences");
check(download.includes("reportDownloadFilename(") && download.includes('.from("turnitin_report_preferences")') &&
  download.includes('.eq("user_id", context.userId)'),"download applies current user prefix settings");
check(migration.includes("ENABLE ROW LEVEL SECURITY") && migration.includes("FOR SELECT TO authenticated") &&
  migration.includes("PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE"),
  "preferences have per-user RLS and no client write policy");
check(newDefaultMigration.includes("ALTER COLUMN similarity_report_prefix SET DEFAULT 'SI_'") &&
  !newDefaultMigration.includes("UPDATE public.turnitin_report_preferences"),
  "database default is SI_ without overwriting customers' saved naming preferences");
check(ws.includes('provider === "turnsdetect" ? DEFAULT_TURNSDETECT_UPLOAD_SETTINGS') &&
  ws.includes('expectedProvider: provider'), "upload applies the active provider's settings");
check(turnsDetectDefaults.reportView === "sources" &&
  turnsDetectDefaults.excludeBibliography && turnsDetectDefaults.excludeQuotes &&
  !turnsDetectDefaults.excludeCitations && !turnsDetectDefaults.excludeSmallMatches,
  "TurnsDetect starts in Turnitin Originality view with bibliography and quotes excluded");

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const originalPort = process.env.TURNSDETECT_BROWSER_CDP_PORT;
try {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "local-test-key";
  process.env.TURNSDETECT_BROWSER_CDP_PORT = "9238";
  const encryptedPayload = encryptTurnsDetectSession("test-session-value");
  const admin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { encrypted_payload: encryptedPayload } }),
        }),
      }),
    }),
  };
  const accountResponses: (Response | Error)[] = [];
  let accountRequests = 0;
  globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(url) === "https://turnsdetect.com/auth/me") {
      accountRequests++;
      deepStrictEqual(init?.redirect, "manual");
      const next = accountResponses.shift();
      if (next instanceof Error) throw next;
      if (next) return next;
      return Response.json({ ai_plag_credits: 146, similarity_credits: 0 });
    }
    deepStrictEqual(String(url), "http://127.0.0.1:9238/json/version");
    return Response.json({ webSocketDebuggerUrl: "ws://127.0.0.1:9238/devtools/browser/01234567-89ab" });
  }, { preconnect: originalFetch.preconnect });

  deepStrictEqual(await readTurnsDetectBalance(admin), { aiPlagCredits: 146, similarityCredits: 0 });
  accountResponses.push(new DOMException("Timed out", "TimeoutError"));
  deepStrictEqual(await readTurnsDetectBalance(admin), { aiPlagCredits: 146, similarityCredits: 0 });
  deepStrictEqual(accountRequests, 3);
  accountResponses.push(new Response(null, { status: 503 }));
  deepStrictEqual(await readTurnsDetectBalance(admin), { aiPlagCredits: 146, similarityCredits: 0 });
  deepStrictEqual(accountRequests, 5);
  accountResponses.push(new Response(null, { status: 401 }));
  await rejects(readTurnsDetectBalance(admin), /TurnsDetect rejected the session/);
  deepStrictEqual(accountRequests, 6);
  for (const [reportView, exclude, similarityOnly, version] of [
    ["sources", true, false, undefined],
    ["match_groups", false, false, undefined],
    ["sources", true, true, undefined],
    ["sources", true, true, "new"],
    ["sources", true, true, "classic"],
  ] as const) {
    let posted = false;
    let disposed = false;
    const page = createContext({
      location: { origin: "https://turnsdetect.com" },
      document: { readyState: "complete" },
      FormData, Blob, AbortSignal, atob,
      fetch: async (url: string, init: RequestInit) => {
        deepStrictEqual(url, "/jobs");
        deepStrictEqual(init.method, "POST");
        deepStrictEqual(init.credentials, "same-origin");
        const body = init.body as FormData;
        deepStrictEqual(body.get("report_type"), similarityOnly ? "turnitin_similarity" : "turnitin_ai_plag");
        deepStrictEqual(body.get("report_view"), similarityOnly ? null : reportView === "sources" ? "originality" : "class_view");
        deepStrictEqual(body.get("similarity_version"), similarityOnly ? version ?? "new" : reportView === "match_groups" ? "new" : null);
        deepStrictEqual(body.get("exclude_bibliography"), String(exclude));
        deepStrictEqual(body.get("exclude_quotes"), String(exclude));
        deepStrictEqual([...new Uint8Array(await (body.get("file") as File).arrayBuffer())], [1]);
        posted = true;
        return Response.json({ id: "VT-0123456789ABCDEF" });
      },
    });
    class MockSocket extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      constructor(url: string) {
        super();
        deepStrictEqual(url, "ws://127.0.0.1:9238/devtools/browser/01234567-89ab");
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      async send(message: string) {
        const { id, method, params } = JSON.parse(message);
        let result: object = {};
        if (method === "Target.createBrowserContext") result = { browserContextId: "isolated" };
        if (method === "Target.createTarget") {
          deepStrictEqual(params.browserContextId, "isolated");
          result = { targetId: "target" };
        }
        if (method === "Target.attachToTarget") result = { sessionId: "session" };
        if (method === "Network.setCookie") {
          deepStrictEqual(params.url, "https://turnsdetect.com/");
          deepStrictEqual(params.value, "test-session-value");
          result = { success: true };
        }
        if (method === "Page.navigate") result = { frameId: "frame" };
        if (method === "Page.createIsolatedWorld") result = { executionContextId: 1 };
        if (method === "Runtime.evaluate") result = { result: { value: await runInContext(params.expression, page) } };
        if (method === "Target.disposeBrowserContext") disposed = true;
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }));
      }
      close() { this.readyState = 3; }
    }
    globalThis.WebSocket = MockSocket as unknown as typeof WebSocket;
    const result = await submitTurnsDetectDocument(admin, {
      ...turnsDetectDefaults, reportView, excludeBibliography: exclude, excludeQuotes: exclude,
      filename: "test.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: new Uint8Array([1]), uploadToken: "test", reportFormat: similarityOnly ? "turnitin_similarity" : null,
      similarityVersion: version, reportTitle: "Test",
      authorFirstName: null, authorLastName: null, folderId: null,
    });
    check(result.submissionId === "VT-0123456789ABCDEF" && posted && disposed,
      `TurnsDetect submits ${similarityOnly ? `Similarity Only (${version ?? "legacy default"})` : reportView} from its own origin and closes the private browser context`);
  }
} finally {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
  if (originalPort === undefined) delete process.env.TURNSDETECT_BROWSER_CDP_PORT;
  else process.env.TURNSDETECT_BROWSER_CDP_PORT = originalPort;
}

console.log(`turnitin-report-preferences: ${passed} passed, ${failed} failed`);
if(failed)process.exit(1);
