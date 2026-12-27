import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { isTurnsDetectSimilarityOnly, resolveTurnsDetectSimilarityOnly, TURNSDETECT_SIMILARITY_VERSIONS } from '../src/lib/turnitin-check-type.ts';
import { DEFAULT_TURNSDETECT_UPLOAD_SETTINGS } from '../src/lib/turnitin-report-preferences.ts';
import { TurnitinDownloadSlots, MAX_TURNITIN_BATCH_FILES } from '../src/lib/turnitin-transfers.ts';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/components/turnitin/TurnitinWorkspace.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;

async function mount({ credits = 5, failUpload, failSubmit, words = 500, view = 'submit', jobs = [], billingMode = 'prepaid', policy, provider = 'originality_report', similarityAccount, accountId = 'test-account', upstreamBalances } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://topratedseotools.com/turnitin/submit' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const intents = [], uploads = [], submissions = [], cancellations = [], downloads = [];
  const workspace = { foundationReady: true, account: { billing_mode: billingMode }, summary: { available_credits: credits, reserved_credits: 0 }, jobs: [], postpaid: { outstanding_ngn: 0 } };
  const queryClient = { invalidateQueries: async () => {} };
  const queried = [];
  const query = ({ queryKey, enabled }) => (queried.push({ queryKey, enabled }), ({ data: queryKey[0] === 'turnitin-workspace' ? (queryKey[1] === 'history' ? { jobs, count: jobs.length } : workspace) : queryKey[0] === 'turnitin-postpaid-invoices' ? { policy } : queryKey[0] === 'turnitin-upload-provider' ? (provider === null ? { mode: 'manual' } : { mode: 'default', provider }) : queryKey[0] === 'turnitin-upstream-balances' ? upstreamBalances : queryKey[0] === 'turnitin-similarity-account' ? similarityAccount : queryKey[0] === 'turnitin-report-preferences' ? DEFAULT_TURNSDETECT_UPLOAD_SETTINGS : undefined, isPending: false }));
  const pass = ({ children }) => React.createElement(React.Fragment, null, children);
  const ui = new Proxy({}, { get: (_, name) => name.includes('Content') ? (() => null) : pass });
  const popoverState = React.createContext(null);
  const modules = {
    '@/components/ui/popover': {
      Popover: ({ children }) => {
        const state = React.useState(false);
        return React.createElement(popoverState.Provider, { value: state }, children);
      },
      PopoverTrigger: ({ children }) => {
        const [, setOpen] = React.useContext(popoverState);
        return React.cloneElement(children, { onClick: () => setOpen(open => !open) });
      },
      PopoverContent: ({ children, side }) => React.useContext(popoverState)[0]
        ? React.createElement('div', { 'data-preferred-side': side }, children)
        : null,
      PopoverArrow: () => React.createElement('span', { 'data-popover-arrow': '' }),
    },
    react: React,
    '@tanstack/react-query': { useQuery: query, useQueryClient: () => queryClient },
    '@tanstack/react-router': { Link: pass },
    'lucide-react': new Proxy({}, { get: (_, name) => props => React.createElement('i', { 'data-icon': name, className: props.className }) }),
    '@/lib/turnitin-check-type': { isTurnsDetectSimilarityOnly, TURNSDETECT_SIMILARITY_VERSIONS },
    '@/lib/turnitin-report-preferences': { DEFAULT_TURNSDETECT_UPLOAD_SETTINGS },
    '@/lib/turnitin-ai-score': { shouldShowOriginalityAsteriskPercent: () => false },
    '@/lib/turnitin-transfers': { TurnitinDownloadSlots, MAX_TURNITIN_BATCH_FILES },
    '@radix-ui/react-select': (() => {
      // Lightweight accessible select adapter for the existing JSDOM UI harness.
      const ctx = React.createContext(null);
      return {
        Root: ({value, onValueChange, children, disabled}) => React.createElement(ctx.Provider, {value: {value, onValueChange, disabled}}, children),
        Trigger: ({id, children}) => { const state = React.useContext(ctx); return React.createElement('button', {id, disabled:state.disabled, 'data-value':state.value}, children); },
        Value: () => React.useContext(ctx).value,
        Icon: pass, Portal: pass, Content: pass, Viewport: pass,
        Item: ({value, children}) => { const state = React.useContext(ctx); return React.createElement('button', {'data-provider':value, onClick:()=>state.onValueChange(value)}, children); },
        ItemText: pass,
      };
    })(),
    '@/components/ui/dropdown-menu': ui,
    '@/components/ui/alert-dialog': {
      AlertDialog: ({ open, children }) => open ? children : null,
      AlertDialogContent: pass, AlertDialogHeader: pass, AlertDialogTitle: pass,
      AlertDialogDescription: pass, AlertDialogFooter: pass, AlertDialogCancel: pass,
      AlertDialogAction: ({ onClick, children }) => React.createElement('button', { onClick }, children),
    },
    '@/lib/turnitin-jobs.functions': {
      createTurnitinUploadIntent: async ({ data }) => { intents.push(data); return { bucket: 'private', path: data.filename, token: 'test', jobId: data.filename }; },
      submitTurnitinJob: async ({ data }) => { submissions.push(data.jobId); if (data.jobId === failSubmit) throw new Error('Submission pending'); },
      cancelTurnitinUpload: async ({ data }) => cancellations.push(data.jobId),
    },
    '@/lib/turnitin.functions': {
      getMyTurnitinReportDownload: ({ data }) => new Promise((resolve, reject) => downloads.push({ id: data.reportId, resolve, reject })),
    },
    '@/lib/turnitin-file-download': { downloadTurnitinFile: async () => {} },
    '@/lib/turnitin-word-count': { MAX_WORDS_PER_FILE: 50000, MAX_WORDS_FOR_AI: 30000, countDocumentWords: async file => ({ words: typeof words === 'function' ? words(file) : words }) },
    '@/lib/turnitin-pricing': { TURNITIN_CREDIT_MAX_QUANTITY: 100, TURNITIN_CREDIT_UNIT_PRICE_NGN: 2300 },
    '@/components/turnitin/TurnitinReportSettingsButton': { TurnitinReportSettingsButton: () => null },
    '@/integrations/supabase/client': { supabase: { storage: { from: () => ({ uploadToSignedUrl: async (path, token, file) => { uploads.push(file.name); return { error: file.name === failUpload ? { message: 'Storage failure' } : null }; } }) } } },
  };
  const exports = {};
  new Function('require', 'exports', compiled)(name => modules[name] ?? (name.startsWith('@/') ? {} : require(name)), exports);
  const root = createRoot(document.getElementById('root'));
  await act(async () => root.render(React.createElement(exports.TurnitinWorkspace, { isAuthenticated: true, accountId, view })));
  const select = async files => {
    const input = document.querySelector('input[type=file]');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    await act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })));
  };
  const run = () => [...document.querySelectorAll('button')].find(button => button.textContent.includes('Run Turnitin check'));
  return { intents, uploads, submissions, cancellations, downloads, select, run, queried, close: async () => { await act(async () => root.unmount()); dom.window.close(); } };
}
const files = n => Array.from({ length: n }, (_, i) => new File(['test'], `file-${i}.pdf`, { type: 'application/pdf' }));

test('five selected files keep separate jobs, filenames and options; a sixth is rejected', async () => {
  const ui = await mount();
  try {
    await ui.select(files(6));
    assert.match(document.body.textContent, /up to 5 files at once/);
    assert(ui.run().disabled);
    await ui.select(files(5));
    assert(!ui.run().disabled);
    await act(async () => { ui.run().click(); ui.run().click(); });
    assert.equal(ui.intents.length, 5, 'rapid double click must not duplicate reservations');
    assert.equal(ui.submissions.length, 5);
    assert.equal(ui.cancellations.length, 0);
    for (const intent of ui.intents) {
      assert.equal(intent.expectedProvider, 'originality_report');
      assert.equal(intent.checkType, 'ai_similarity');
      assert.equal(intent.options.reportTitle, intent.filename);
      assert.equal(intent.options.excludeBibliography, true);
      assert.equal(intent.options.authorFirstName, 'Top Rated');
    }
    assert.match(document.body.textContent, /5 documents accepted/);
  } finally { await ui.close(); }
});

test('failed private upload releases only its reservation and later files still submit', async () => {
  const ui = await mount({ failUpload: 'file-1.pdf' });
  try {
    await ui.select(files(3));
    await act(async () => ui.run().click());
    assert.deepEqual(ui.cancellations, ['file-1.pdf']);
    assert.deepEqual(ui.submissions, ['file-0.pdf', 'file-2.pdf']);
    assert.match(document.body.textContent, /2 documents accepted/);
    assert.match(document.body.textContent, /file-1.pdf: Private document upload failed/);
    await act(async () => ui.run().click());
    assert.equal(ui.intents.filter(intent => intent.filename === 'file-0.pdf').length, 1);
    assert.equal(ui.intents.filter(intent => intent.filename === 'file-2.pdf').length, 1);
  } finally { await ui.close(); }
});

test('ambiguous submission stays in history without cancellation or a duplicate batch reservation', async () => {
  const ui = await mount({ failSubmit: 'file-1.pdf' });
  try {
    await ui.select(files(3));
    await act(async () => ui.run().click());
    assert.equal(ui.intents.length, 3);
    assert.equal(ui.cancellations.length, 0);
    assert.match(document.body.textContent, /Review check history/);
    assert(ui.run().disabled);
  } finally { await ui.close(); }
});

test('credits and word limits apply per document', async () => {
  const ui = await mount({ credits: 2 });
  try {
    await ui.select(files(3));
    assert(ui.run().disabled);
    assert.equal(ui.intents.length, 0);
  } finally { await ui.close(); }
  const wordsUI = await mount({ words: file => file.name === 'file-1.pdf' ? 51000 : 100 });
  try {
    await wordsUI.select(files(3));
    assert(wordsUI.run().disabled);
    assert.match(document.body.textContent, /Over 50,000 words/);
    assert.equal(wordsUI.intents.length, 0);
  } finally { await wordsUI.close(); }
});

function job(index) {
  return { id: `job-${index}`, status: 'completed', original_filename: `file-${index}.pdf`, reports: ['ai', 'similarity'].map(type => ({ id: `${type}-${index}`, report_type: type, status: 'available', score: 10 })) };
}

test('report buttons show independent spinners and completing one keeps the other busy', async () => {
  const ui = await mount({ view: 'history', jobs: [job(0), job(1)] });
  try {
    const buttons = [...document.querySelectorAll('button')].filter(button => button.textContent === 'Download');
    assert(buttons.length >= 4);
    await act(async () => { buttons[0].click(); buttons[2].click(); });
    assert.equal(ui.downloads.length, 2);
    assert.equal(buttons[0].querySelector('[data-icon=LoaderCircle]')?.className, 'h-3 w-3 animate-spin');
    assert(buttons[2].querySelector('[data-icon=LoaderCircle]'));
    await act(async () => ui.downloads[1].resolve({ url: 'second', filename: 'second.pdf' }));
    assert(buttons[0].querySelector('[data-icon=LoaderCircle]'));
    assert(!buttons[2].querySelector('[data-icon=LoaderCircle]'));
    await act(async () => ui.downloads[0].reject(new Error('First download failed')));
    assert(!buttons[0].querySelector('[data-icon=LoaderCircle]'));
    assert.match(document.body.textContent, /First download failed/);
  } finally { await ui.close(); }
});


test('word limits are not added across files and one-file titles stay editable', async () => {
  const ui = await mount({ words: 29000 });
  try {
    await ui.select(files(2));
    assert(!ui.run().disabled);
    await act(async () => ui.run().click());
    assert.equal(ui.submissions.length, 2);
  } finally { await ui.close(); }
  const single = await mount();
  try {
    await single.select(files(1));
    const title = document.querySelector('input[value="file-0.pdf"]');
    assert(title && !title.disabled);
    await act(async () => single.run().click());
    assert.equal(single.intents[0].options.reportTitle, 'file-0.pdf');
  } finally { await single.close(); }
});

test('postpaid payment restrictions still block batch selection without creating jobs', async () => {
  const ui = await mount({ billingMode: 'postpaid', policy: { blocked: true } });
  try {
    assert.equal(document.querySelector('input[type=file]'), null);
    assert.equal(ui.run(), undefined);
    assert.equal(ui.intents.length, 0);
  } finally { await ui.close(); }
});

test('Similarity Only routes through TurnsDetect with Originality.report as the default', async () => {
  const ui = await mount({ provider: 'originality_report', credits: 0, similarityAccount: { enabled: true, availableCredits: 2 }, words: file => file.name === 'file-0.pdf' ? null : 57_000 });
  try {
    assert(document.querySelector('input[value="ai_similarity"]').checked);
    assert.equal(document.querySelector('[name="turnitin-similarity-version"]'), null);
    await act(async () => document.querySelector('input[value="similarity_only"]').click());
    assert(document.querySelector('input[value="new"]').checked);
    await act(async () => document.querySelector('input[value="classic"]').click());
    await ui.select(files(2));
    assert.doesNotMatch(document.body.textContent, /Enter word count/);
    await act(async () => ui.run().click());
    assert.equal(ui.intents.length, 2);
    assert.deepEqual(ui.intents.map(intent => intent.checkType), ['similarity_only', 'similarity_only']);
    assert.deepEqual(ui.intents.map(intent => intent.expectedProvider), ['turnsdetect', 'turnsdetect']);
    assert.deepEqual(ui.intents.map(intent => intent.options.similarityVersion), ['classic', 'classic']);
    assert.equal(ui.intents[1].wordCount, 57_000);
  } finally { await ui.close(); }
});

test('Expired Similarity Only access hides the upload option', async () => {
  const ui = await mount({ similarityAccount: { enabled: true, expired: true, availableCredits: 0 } });
  try {
    assert.equal(document.querySelector('input[value="similarity_only"]'), null);
  } finally { await ui.close(); }
});

test('Explicit Similarity Only requires access and long-file fallback requires confirmation', () => {
  assert.equal(resolveTurnsDetectSimilarityOnly(true, 'similarity_only', true, true), true);
  assert.equal(resolveTurnsDetectSimilarityOnly(true, 'ai_similarity', false, true), false);
  assert.throws(() => resolveTurnsDetectSimilarityOnly(true, 'ai_similarity', true, true), /Confirm/);
  assert.throws(() => resolveTurnsDetectSimilarityOnly(true, 'ai_similarity', true, false), /Confirm/);
  assert.equal(resolveTurnsDetectSimilarityOnly(true, 'ai_similarity', true, false, true), true);
  assert.equal(resolveTurnsDetectSimilarityOnly(true, 'ai_similarity', false, false, true), false);
  assert.throws(() => resolveTurnsDetectSimilarityOnly(true, 'similarity_only', false, false), /not enabled/);
  assert.throws(() => resolveTurnsDetectSimilarityOnly(false, 'similarity_only', false, false), /current report provider/);
  assert.equal(resolveTurnsDetectSimilarityOnly(false, 'ai_similarity', true, true), false);
});

test('Similarity Only history shows the score and downloads the stored similarity PDF', async () => {
  const similarityJob = {
    ...job(0),
    upstream_provider: 'turnsdetect',
    report_format: 'turnitin_similarity',
    upstream_submission_id: 'VT-0123456789ABCDEF',
    similarity_percentage: 12,
    reports: job(0).reports.filter(report => report.report_type === 'similarity'),
  };
  const ui = await mount({ view: 'history', jobs: [similarityJob] });
  try {
    assert.match(document.body.textContent, /12%/);
    assert.doesNotMatch(document.body.textContent, /View report|Download AI report/);
    const report = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Download similarity report',
    );
    assert(report);
    await act(async () => report.click());
    assert.equal(ui.downloads[0].id, 'similarity-0');
    await act(async () => ui.downloads[0].resolve({ url: 'report', filename: 'SI_file-0.pdf' }));
  } finally { await ui.close(); }
});

test('TurnsDetect confirms long files within an ordinary mixed batch', async () => {
  const ui = await mount({
    provider: 'turnsdetect', credits: 0, billingMode: 'postpaid', policy: {},
    words: file => file.name === 'file-0.pdf' ? 30_000 : 57_000,
  });
  try {
    assert.equal(document.querySelector('input[value="similarity_only"]'), null);
    await ui.select(files(2));
    assert(!ui.run().disabled);
    await act(async () => ui.run().click());
    assert.match(document.body.textContent, /counts as a successful check/);
    assert.equal(ui.intents.length, 0);
    const confirm = [...document.querySelectorAll('button')].find(
      button => button.textContent === 'Continue without AI report',
    );
    assert(confirm);
    await act(async () => confirm.click());
    assert.equal(ui.submissions.length, 2);
    assert.deepEqual(ui.intents.map(intent => [intent.checkType, intent.wordCount, intent.confirmedOverLimit]), [
      ['ai_similarity', 30_000, true], ['ai_similarity', 57_000, true],
    ]);
  } finally { await ui.close(); }
});

test('normal credits cannot pay for Similarity Only', async () => {
  const ui = await mount({ provider: 'turnsdetect', credits: 3, similarityAccount: { enabled: true, availableCredits: 0 } });
  try {
    await act(async () => document.querySelector('input[value="similarity_only"]').click());
    await ui.select(files(1));
    assert(ui.run().disabled);
    assert.equal(ui.intents.length, 0);
  } finally { await ui.close(); }
});

test('Overview displays the enabled customer’s separate Similarity Only balance and expiry', async () => {
  const overview = await mount({
    view: 'overview',
    credits: 0,
    similarityAccount: { enabled: true, availableCredits: 30, expiresAt: '2026-12-19T08:00:00Z', expired: false },
  });
  try {
    const card = document.querySelector('[aria-label="Similarity Only balance"]');
    assert(card);
    assert.match(card.textContent, /Similarity Only credits30Expires/);
  } finally { await overview.close(); }
  const hidden = await mount({ view: 'overview', similarityAccount: { enabled: false, availableCredits: 0 } });
  try {
    assert.equal(document.querySelector('[aria-label="Similarity Only balance"]'), null);
  } finally { await hidden.close(); }
});

for (const reportFormat of ['turnitin_similarity', null]) {
test(`normally billed long TurnsDetect checks show an asterisk with report format ${reportFormat}`, async () => {
  const longJob = {
    ...job(0),
    upstream_provider: 'turnsdetect',
    report_format: reportFormat,
    ai_unavailable_reason: reportFormat === null ? 'AI writing detection is unavailable for documents over 30,000 words.' : null,
    similarity_billing: false,
    word_count: 30_777,
    ai_percentage: null,
    similarity_percentage: 5,
    reports: job(0).reports.filter(report => report.report_type === 'similarity'),
  };
  const ui = await mount({ view: 'history', jobs: [longJob] });
  try {
    assert.doesNotMatch(document.body.textContent, /Similarity only|Download similarity report/i);
    const message = /AI report not available because file is over 30,000 words\./;
    const triggers = [...document.querySelectorAll('button[aria-label="Why is the AI report unavailable?"]')];
    assert.deepEqual(triggers.map(button => button.textContent.trim()), ['*', '*']);
    assert.doesNotMatch(document.body.textContent, message);
    for (const trigger of triggers) {
      await act(async () => trigger.click());
      assert.match(document.body.textContent, message);
      assert(document.querySelector('[data-preferred-side="top"] [data-popover-arrow]'));
      await act(async () => trigger.click());
      assert.doesNotMatch(document.body.textContent, message);
    }
    const report = [...document.querySelectorAll('button')].find(button => button.textContent === 'Download');
    assert(report);
    await act(async () => report.click());
    assert.equal(ui.downloads[0].id, 'similarity-0');
    await act(async () => ui.downloads[0].resolve({ url: 'report', filename: 'SI_file-0.pdf' }));
  } finally { await ui.close(); }
});

}

test('manual upstream selection starts at None and resets after each batch', async () => {
  const ui = await mount({ provider: null });
  try {
    const picker = document.querySelector('#turnitin-upstream-provider');
    assert.equal(picker.dataset.value, 'none');
    await ui.select(files(1));
    assert(ui.run().disabled);
    assert.equal(ui.intents.length, 0);
    await act(async () => document.querySelector('[data-provider="turnsdetect"]').click());
    assert(!ui.run().disabled);
    await act(async () => ui.run().click());
    assert.equal(ui.intents[0].expectedProvider, 'turnsdetect');
    assert.equal(picker.dataset.value, 'none');
    await ui.select(files(1));
    assert(ui.run().disabled);
    await act(async () => document.querySelector('[data-provider="originality_report"]').click());
    await act(async () => ui.run().click());
    assert.equal(ui.intents[1].expectedProvider, 'originality_report');
  } finally { await ui.close(); }
});

test('manual provider selector displays exact owner-scoped balances, including zero and unavailable', async () => {
  const owner = await mount({provider: null, upstreamBalances: {accountId:'test-account', originality:1234, turnsDetect:0}});
  try {
    assert.match(document.querySelector('[data-provider="originality_report"]').textContent, /Originality.report.*1,234 checks/);
    assert.match(document.querySelector('[data-provider="turnsdetect"]').textContent, /TurnsDetect.*0 checks/);
    assert(owner.queried.some(q => q.queryKey[0] === 'turnitin-upstream-balances' && q.enabled));
  } finally { await owner.close(); }
  const unavailable = await mount({provider: null, upstreamBalances: {accountId:'different-account', originality:1234, turnsDetect:0}});
  try {
    assert.match(document.querySelector('[data-provider="originality_report"]').textContent, /Unavailable/);
    assert.doesNotMatch(document.querySelector('[data-provider="originality_report"]').textContent, /1,234/);
  } finally { await unavailable.close(); }
  const normal = await mount({provider:'originality_report', upstreamBalances: {accountId:'test-account', originality:1234, turnsDetect:0}});
  try {
    assert.equal(document.querySelector('#turnitin-upstream-provider'), null);
    assert(normal.queried.some(q => q.queryKey[0] === 'turnitin-upstream-balances' && !q.enabled));
  } finally { await normal.close(); }
});
