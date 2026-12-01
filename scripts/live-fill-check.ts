/**
 * Live fill-only check of the browser layer on real postings, with a clearly fake person. Never submits: every write
 * request is blocked (bot-check traffic excepted), and no submit path is called. Uses a scratch data folder, so your
 * real profile and data are never touched.
 *
 *   corepack pnpm exec tsx scripts/live-fill-check.ts [--onscreen] [--no-human] <posting URL> [more URLs]
 *
 * --onscreen  open the window on your screen (to watch the typing and mouse) instead of off-screen.
 * --no-human  fill directly (no person-like typing) to compare.
 *
 * For each posting it prints: end state, counts, seconds, whether a CAPTCHA challenge became visible, the CDP Runtime
 * probe while attached (expected 1) and after disconnecting (expected 0), and navigator.webdriver (expected false).
 * Lever's agent needs a model key in .env for questions the rules don't know (no profile values are sent).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db/client';
import { jobs, resumes } from '../src/db/schema';
import { writeProfile } from '../src/profile/service';
import { prepareApplication } from '../src/apply/service';
import { executeRun, startRun } from '../src/apply/runs';
import { launchSession, type PageSession } from '../src/browser/session';
import { loadConfig } from '../src/config';
import { createLlmClient } from '../src/llm/create';
import { detectAts } from '../src/jobs/ats';
import { fakeProfile } from '../tests/helpers';

const PROBE = `(() => { let f = 0; const o = Error.prepareStackTrace; Error.prepareStackTrace = () => { f++; return 'x'; }; const e = new EvalError('p'); console.groupEnd(e); console.debug(e); Error.prepareStackTrace = o; return f; })()`;
const CHALLENGE = `(() => { for (const f of document.querySelectorAll('iframe')) { const s = f.getAttribute('src') || ''; const r = f.getBoundingClientRect(); if (/hcaptcha|recaptcha\\/(enterprise\\/)?bframe|challenges\\.cloudflare/.test(s) && r.width > 100 && r.height > 100 && getComputedStyle(f).visibility !== 'hidden') return s.slice(0, 80); } return null; })()`;

const args = process.argv.slice(2);
const onscreen = args.includes('--onscreen');
const human = !args.includes('--no-human');
const urls = args.filter((a) => /^https?:\/\//.test(a));
if (!urls.length) {
  console.error('Give at least one Greenhouse or Lever posting URL.');
  process.exit(1);
}

const cfg = loadConfig();
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'quipply-live-'));
const db = openDb(path.join(dataDir, 'quipply.db'));
writeProfile(db, fakeProfile({ contact: { email: 'testy@example.com', phone: '555-0100', street: '', city: 'Springfield', state: 'IL', postalCode: '', country: 'United States' } }));
const resume = path.join(dataDir, 'resume.pdf');
writeFileSync(resume, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
db.insert(resumes).values({ filePath: resume, originalName: 'Testy McTestface Resume.pdf', isDefault: true }).run();

let n = 0;
for (const url of urls) {
  const id = db.insert(jobs).values({ source: 'live-check', sourceListingId: `${++n}`, company: new URL(url).pathname.split('/')[1] ?? 'site', title: 'Intern', locations: [], terms: [], degrees: [], url, atsType: detectAts(url), datePosted: 1, dateUpdated: 1, active: true }).returning().get().id;
  const row: Record<string, unknown> = { url, human, onscreen };
  let session: PageSession | null = null;
  try {
    await prepareApplication(db, id);
    const { run } = startRun(db, id, { allowIncomplete: true });
    const t0 = Date.now();
    const done = await executeRun(db, run.id, {
      openPage: async () => (session = await launchSession(dataDir, onscreen ? 'onscreen' : 'offscreen')),
      dataDir,
      strictWrites: true,
      uploadSetupWaitMs: 3000,
      agent: { client: () => createLlmClient(cfg), model: () => cfg.applyModel },
      settings: () => ({ submitMode: 'manual', autoSubmitDailyCap: 1, humanInput: human }),
    });
    Object.assign(row, { state: done.state, counts: done.counts, seconds: Math.round((Date.now() - t0) / 1000), captcha: done.captcha });
    const s = session as PageSession | null;
    if (s) {
      row.probeAttached = await s.page.evaluate(PROBE).catch(() => null);
      row.challenge = await s.page.evaluate(CHALLENGE).catch(() => null);
      if (s.detach && s.raw) {
        await s.detach();
        await new Promise((r) => setTimeout(r, 1500));
        const raw = await s.raw();
        row.probeDetached = await raw.evaluate(PROBE).catch(() => null);
        row.webdriver = await raw.evaluate('navigator.webdriver').catch(() => null);
        raw.close();
      }
    }
  } catch (err) {
    row.error = err instanceof Error ? err.message.split('\n')[0] : String(err);
  } finally {
    await (session as PageSession | null)?.close().catch(() => undefined);
  }
  console.log(JSON.stringify(row));
}
process.exit(0);
