/**
 * Seeds a scratch data folder with clearly fake data for UI checks (scripts/ui-check.ts).
 *
 *   DATA_DIR=<scratch folder> corepack pnpm exec tsx scripts/ui-seed.ts
 *
 * Offline: jobs come from fixtures/listings-slice.json, forms from fixtures/apply, the person is the fake one
 * from tests/helpers.ts. No network and no model calls. Refuses to touch the real ./data folder.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { openDb, type Db } from '../src/db/client';
import { applyRuns, jobDescriptions, jobMatches, jobs, resumeImports, resumes, workItems } from '../src/db/schema';
import { ResumeDraft, normalizeDraft } from '../src/profile/resume-draft';
import { pullJobs } from '../src/jobs/pull';
import { setEligibilityOverride } from '../src/jobs/queries';
import { writeProfile } from '../src/profile/service';
import { prepareApplication, currentPlan } from '../src/apply/service';
import { ACTIVE_MATCHER_VERSION } from '../src/match/matcher';
import type { MatchResult } from '../src/shared/match';
import type { FieldResult, RunState, RunStep } from '../src/shared/apply';
import { FakeSource, fakeFetch, fakeProfile } from '../tests/helpers';

type SeedRun = {
  state: RunState;
  minutesAgo: number;
  mode?: 'background' | 'takeover';
  error?: string;
  /** Plan inputs the run filled from; anything but the current plan's key makes it "plan changed since". */
  key?: string;
  /** How many filled fields to mark unverified (the page gave nothing to read back). */
  unverify?: number;
  captcha?: string;
  /** Submitted by automatic mode. */
  auto?: boolean;
  /** Still in progress (only for --active: the server marks active runs interrupted when it starts). */
  active?: boolean;
};

/** One run with no browser, its fields made from the job's current plan. */
function seedRun(db: Db, jobId: number, o: SeedRun) {
  const plan = currentPlan(db, jobId);
  const sentOrReady = ['submitted', 'submit_unconfirmed', 'submitting', 'ready_for_review'].includes(o.state);
  let unverified = o.unverify ?? 0;
  const fields: FieldResult[] = (plan?.plan.fields ?? [])
    .filter((f) => f.type !== 'hidden')
    .map((f) => {
      const filled = f.status === 'answered' || (sentOrReady && f.required);
      const value = f.value ?? f.options[0]?.label ?? 'Fake answer for UI checks';
      const status: FieldResult['status'] = !filled ? (f.status === 'needs_input' && o.state === 'failed' ? 'failed' : 'skipped') : unverified-- > 0 ? 'unverified' : 'filled';
      return {
        key: f.key,
        label: f.label,
        required: f.required,
        value: filled ? value : f.value,
        source: f.source,
        planned: f.status,
        status,
        readBack: status === 'filled' ? (Array.isArray(value) ? value.join(', ') : value) : null,
        note: f.note,
        sensitive: f.sensitive,
        attestation: f.attestation,
      };
    });
  const at = Date.now() - o.minutesAgo * 60_000;
  const last: Record<string, string> = {
    failed: o.error ?? 'failed',
    needs_input: 'some required fields need you',
    submitted: `${o.auto ? 'Auto-submit: ' : ''}submitted; the confirmation page showed`,
    submit_unconfirmed: 'Sent, but no confirmation page appeared. Check your email before trying again.',
    submitting: 'checking every answer once more before pressing Submit',
    abandoned: 'Window closed without submitting.',
    cancelled: 'cancelled by you',
  };
  const steps: RunStep[] = [
    { at, state: 'queued', message: 'queued' },
    { at: at + 1000, state: 'opening', message: o.mode === 'takeover' ? 'opening a Chrome window' : 'opening the form in a background browser' },
    { at: at + 4000, state: 'filling', message: `filling ${fields.length} fields` },
    { at: at + 21000, state: o.state, message: last[o.state] ?? 'everything planned was filled; review it' },
  ];
  db.insert(applyRuns)
    .values({
      jobId,
      state: o.state,
      mode: o.mode ?? 'background',
      active: o.active ? 1 : null,
      planInputsKey: o.key ?? plan?.plan.inputsKey ?? 'none',
      steps,
      fields,
      captcha: o.captcha ?? null,
      error: o.error ?? null,
      startedAt: at,
      finishedAt: o.active ? null : at + 21000,
    })
    .run();
}

const dataDir = path.resolve(process.env.DATA_DIR ?? '');
const realData = path.resolve('data');
if (!process.env.DATA_DIR || dataDir === realData || dataDir.startsWith(realData + path.sep)) {
  console.error('Set DATA_DIR to a scratch folder. This script never touches ./data.');
  process.exit(1);
}

// --active: add a run that is submitting right now (for the Now applying card) to an already-seeded folder, while
// the server runs. The server turns active runs into interrupted ones when it starts, so this comes after it.
if (process.argv.includes('--active')) {
  const db = openDb(path.join(dataDir, 'quipply.db'));
  const job = db.select().from(jobs).where(eq(jobs.company, 'Example Robotics')).get();
  if (!job) {
    console.error('Seed the folder first (without --active).');
    process.exit(1);
  }
  seedRun(db, job.id, { state: 'submitting', minutesAgo: 1, active: true });
  // Queue items that are queued and running right now (a server start pauses them, so they come after it). The
  // server's worker doesn't pick them up unless something kicks it, and the check never presses Resume or the
  // queue buttons; even then the settings above keep it from fetching or filling anything real.
  const board = db.select().from(jobs).all().slice(0, 4);
  const now = Date.now();
  db.insert(workItems).values([
    { jobId: board[0]!.id, kind: 'score', state: 'running', priority: 0, sortKey: 4, detail: 'scoring', startedAt: now - 5_000 },
    { jobId: board[1]!.id, kind: 'score', state: 'queued', priority: 1, sortKey: 3 },
    { jobId: board[2]!.id, kind: 'fill', state: 'queued', priority: 0, sortKey: 2 },
  ]).run();
  console.log(`added a submitting run for ${job.company}, and queued and running queue items`);
  process.exit(0);
}

mkdirSync(dataDir, { recursive: true });
try {
  for (const f of ['quipply.db', 'quipply.db-wal', 'quipply.db-shm']) rmSync(path.join(dataDir, f), { force: true });
} catch {
  console.error('Could not reset the database there. Stop any dev server using this DATA_DIR first.');
  process.exit(1);
}
// No model calls or description fetches from the UI checks: swiping right must not score.
// The work queue must stay idle too: marking Interested, pulling and the queue buttons would otherwise fetch real
// job pages, call a model or open a browser.
// Fills wait for a confirmation in the Ready to fill tray (the default); the check never presses Confirm.
// No description reads after a pull and no Swipe look-ahead either: both would reach real job sites or a model.
writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ autoScoreInterested: false, fillMode: 'confirm', scoreAfterPull: false, describeAfterPull: false, scoreAhead: false }, null, 2));

const db = openDb(path.join(dataDir, 'quipply.db'));
const { version: profileVersion } = writeProfile(
  db,
  fakeProfile({
    contact: { email: 'testy@example.com', phone: '555-0100', street: '', city: 'Springfield', state: 'XX', postalCode: '', country: 'United States' },
  }),
);

const listings = JSON.parse(readFileSync('fixtures/listings-slice.json', 'utf8')) as { date_posted?: unknown }[];
// Shift the fixture dates so the "posted within" filters and the New badge have something to show.
const newest = Math.max(...listings.map((l) => (typeof l.date_posted === 'number' ? l.date_posted : 0)));
const shift = Math.floor(Date.now() / 1000) - newest - 3600;
const shifted = listings.map((l) => (typeof l.date_posted === 'number' ? { ...l, date_posted: l.date_posted + shift } : l));
const summary = await pullJobs(db, new FakeSource(shifted), { windowDays: null });
console.log(`jobs: ${summary.added} added, ${summary.malformed} malformed${summary.error ? `, error: ${summary.error}` : ""}`);

// Two jobs with recorded application forms (the same fixtures the apply tests use).
const GH_URL = 'https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682006';
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/4721682006';
const LEVER_POSTING = 'https://jobs.lever.co/exowatt/86589116-72a5-44f1-893a-1c688d15f2cf';
const now = Date.now();
const insertJob = (company: string, title: string, url: string, atsType: string, locations: string[]) =>
  db
    .insert(jobs)
    .values({ source: 'ui-seed', sourceListingId: url, company, title, locations, terms: ['Summer 2027'], degrees: ['Bachelor\'s'], category: 'Software', url, atsType, datePosted: Math.floor(now / 1000) - 7200, dateUpdated: Math.floor(now / 1000), active: true, userStatus: 'interested' })
    .returning()
    .get().id;
const ghId = insertJob('SharkNinja', 'Software Engineering Intern', GH_URL, 'greenhouse', ['Needham, MA']);
const leverId = insertJob('Exowatt', 'Software Intern', LEVER_POSTING, 'lever', ['Los Angeles, CA', 'Remote']);

const resumeFile = path.join(dataDir, 'resumes', 'ui-seed-resume.pdf');
mkdirSync(path.dirname(resumeFile), { recursive: true });
if (!existsSync(resumeFile)) writeFileSync(resumeFile, '%PDF-1.4 fake resume for UI checks');
// The fake person's resume text (what an upload extracts), so the keyword match has something to compare.
const RESUME_TEXT = 'Testy McTestface. BS Computer Science, Example State University. Skills: Python, TypeScript, Java, Rust, React, Node.js, PostgreSQL, Docker, Git, REST APIs, distributed systems.';
const resumeId = db.insert(resumes).values({ filePath: resumeFile, originalName: 'Testy McTestface Resume.pdf', isDefault: true, extractedText: RESUME_TEXT }).returning().get().id;
// A pending import to review (the recorded fake draft), so the Resume import page has content at #/profile/import/1.
const draft = normalizeDraft(ResumeDraft.parse(JSON.parse(readFileSync('fixtures/resume-import/recorded-response.json', 'utf8'))));
db.insert(resumeImports).values({ resumeId, draft, status: 'pending' }).run();

const { impl } = fakeFetch({
  [GH_API]: () => new Response(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'), { headers: { 'content-type': 'application/json' } }),
  [`${LEVER_POSTING}/apply`]: () => new Response(readFileSync('fixtures/apply/lever-apply-form.html', 'utf8'), { headers: { 'content-type': 'text/html' } }),
});
await prepareApplication(db, ghId, { fetchImpl: impl });
await prepareApplication(db, leverId, { fetchImpl: impl });

// Descriptions for the seeded jobs and the first few board jobs, so the job panel and Swipe details have text.
const description = readFileSync('fixtures/match/description.txt', 'utf8');
const board = db.select().from(jobs).where(eq(jobs.source, 'simplify-internships')).all().filter((j) => j.active);
const withText = [ghId, leverId, ...board.slice(0, 20).map((j) => j.id)];
for (const id of withText) db.insert(jobDescriptions).values({ jobId: id, text: description, method: 'greenhouse_api', fetchedAt: now }).run();

// Fake scores across every verdict, one stale, so the board's score column and the match panel have content.
const verdictFor = (s: number): MatchResult['verdict'] => (s >= 80 ? 'strong' : s >= 65 ? 'good' : s >= 50 ? 'stretch' : 'weak');
const scored = [ghId, leverId, ...board.slice(0, 20).map((j) => j.id)];
scored.forEach((id, i) => {
  const score = [91, 84, 77, 72, 68, 61, 55, 48, 39, 88, 66, 52][i % 12]!;
  const result: MatchResult = {
    status: 'scored',
    score,
    verdict: verdictFor(score),
    eligibility: { eligible: true, blockers: [] },
    strengths: [{ point: 'Builds REST APIs in TypeScript', evidence: { job: 'Experience building REST APIs', profile: 'Built REST APIs in TypeScript and Node.js serving 2k requests per minute' } }],
    gaps: score < 70 ? [{ point: 'Kubernetes in production', severity: 'required' }] : [],
    skills: { required: [{ skill: 'Python', have: true }, { skill: 'Kubernetes', have: score >= 70 }], preferred: [{ skill: 'Go', have: false }] },
    summary: 'Fake score for UI checks: a solid backend match with one infrastructure gap.',
    warnings: score < 50 ? ['low confidence'] : [],
    basis: { judged: 6, total: 7 },
  };
  db.insert(jobMatches).values({ jobId: id, profileVersion: i === 5 ? profileVersion - 1 : profileVersion, matcherVersion: ACTIVE_MATCHER_VERSION, status: 'scored', result, computedAt: now - i * 60_000 }).run();
});

// Unscored jobs with descriptions of different stacks (clearly fake postings), so the keyword match orders the
// "Likely fit" and "Not scored" tiers, and the cards show pay, keyword chips and requirements.
const FAKE_POSTINGS = [
  'Frontend Intern (fake posting for UI checks)\n\nRequirements\n- Experience with React and TypeScript\n- Strong HTML and CSS skills\n- Familiarity with Git\n\nNice to have\n- Figma\n- Next.js\n\nPay range: $32 - $38 per hour',
  'Data Analyst Intern (fake posting for UI checks)\n\nQualifications\n- Pursuing a degree in Statistics, Mathematics or Computer Science\n- Proficiency in SQL and Excel\n- Experience with Tableau or Power BI\n\nPreferred\n- Python or R programming\n\nCompensation: $25/hr',
  'Infrastructure Intern (fake posting for UI checks)\n\nWhat you need\n- Experience with Go or Rust programming\n- Kubernetes and Docker\n- Terraform and AWS\n- Linux fundamentals\n\nBonus\n- Prometheus and Grafana',
  'Backend Intern (fake posting for UI checks)\n\nRequirements\n- Python and PostgreSQL\n- Building REST APIs\n- Docker\n\nPreferred\n- Kafka\n- GCP',
];
const unscoredBoard = board.slice(32, 44);
unscoredBoard.forEach((j, i) => {
  db.insert(jobDescriptions).values({ jobId: j.id, text: FAKE_POSTINGS[i % FAKE_POSTINGS.length]!, method: 'greenhouse_api', fetchedAt: now }).onConflictDoNothing().run();
});
// A job a rule blocks that you marked eligible anyway, and one left ineligible: give two jobs a term the profile
// doesn't want, then override the first (your decision; the seed stands in for the button).
const blockable = board.slice(44, 46);
for (const j of blockable) db.update(jobs).set({ terms: ['Fall 2031'] }).where(eq(jobs.id, j.id)).run();
if (blockable[0]) setEligibilityOverride(db, blockable[0].id, true);

// A few statuses so the status filters and the Applying page have something to show.
board.slice(20, 26).forEach((j) => db.update(jobs).set({ userStatus: 'interested' }).where(eq(jobs.id, j.id)).run());
board.slice(26, 30).forEach((j) => db.update(jobs).set({ userStatus: 'skipped' }).where(eq(jobs.id, j.id)).run());
board.slice(30, 32).forEach((j) => db.update(jobs).set({ userStatus: 'applied' }).where(eq(jobs.id, j.id)).run());

// A third prepared job whose last run used older answers ("plan changed since" → Fill again).
const GH2_URL = 'https://job-boards.greenhouse.io/examplerobotics/jobs/1000000001';
const gh2Id = insertJob('Example Robotics', 'Robotics Software Intern', GH2_URL, 'greenhouse', ['Pittsburgh, PA']);
const { impl: impl2 } = fakeFetch({
  'https://boards-api.greenhouse.io/v1/boards/examplerobotics/jobs/1000000001': () =>
    new Response(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'), { headers: { 'content-type': 'application/json' } }),
});
await prepareApplication(db, gh2Id, { fetchImpl: impl2 });

// Interested Greenhouse and Lever jobs nothing has been queued for: the Ready to fill tray on the Applying page.
for (const [company, title, url, ats] of [
  ['Fakeco Labs', 'Backend Intern', 'https://job-boards.greenhouse.io/fakecolabs/jobs/1000000101', 'greenhouse'],
  ['Testwidget Inc', 'Data Platform Intern', 'https://job-boards.greenhouse.io/testwidget/jobs/1000000102', 'greenhouse'],
  ['Sampletron', 'Platform Engineering Intern', 'https://jobs.lever.co/sampletron/00000000-0000-4000-8000-000000000103', 'lever'],
] as const) {
  insertJob(company, title, url, ats, ['Remote']);
}

// Runs, with no browser: one row per job on the Applying page, some with earlier runs folded under them.
// SharkNinja: two earlier runs under the newest, which needs you and has two fields the page couldn't read back.
seedRun(db, ghId, { state: 'failed', minutesAgo: 240, error: 'Fake failure for UI checks: the form did not load.', key: 'older-answers' });
seedRun(db, ghId, { state: 'abandoned', minutesAgo: 120, mode: 'takeover', key: 'older-answers' });
seedRun(db, ghId, { state: 'needs_input', minutesAgo: 12, unverify: 2 });
// Exowatt: a cancelled run, then a fully filled one (Submit… shows when its window is open and submitting is allowed).
seedRun(db, leverId, { state: 'cancelled', minutesAgo: 60 });
seedRun(db, leverId, { state: 'ready_for_review', minutesAgo: 5, captcha: 'hCaptcha (on submit)' });
// Example Robotics: filled with answers you've changed since ("plan changed since").
seedRun(db, gh2Id, { state: 'needs_input', minutesAgo: 30, key: 'older-answers' });
// Sent applications: kept and locked. One was submitted by automatic mode.
seedRun(db, board[20]!.id, { state: 'submitted', minutesAgo: 300, auto: true });
seedRun(db, board[21]!.id, { state: 'submit_unconfirmed', minutesAgo: 200 });
seedRun(db, board[22]!.id, { state: 'submitted', minutesAgo: 400, mode: 'takeover' });
seedRun(db, board[23]!.id, { state: 'failed', minutesAgo: 90, error: 'Fake failure for UI checks: the page timed out.' });

// The work queue in every finished state, plus paused ones (what a restart leaves). --active adds queued and running.
const qNow = Date.now();
const qJobs = board.slice(5, 12);
db.insert(workItems).values([
  { jobId: qJobs[0]!.id, kind: 'score', state: 'done', priority: 0, sortKey: 7, detail: 'Scored 84 (strong)', finishedAt: qNow - 60_000 },
  { jobId: qJobs[1]!.id, kind: 'score', state: 'skipped', priority: 2, sortKey: 6, detail: 'Ineligible: the posting requires U.S. citizenship', finishedAt: qNow - 120_000 },
  { jobId: qJobs[2]!.id, kind: 'score', state: 'failed', priority: 2, sortKey: 5, attempts: 1, detail: 'No description: example.com is limiting how often it can be asked (HTTP 429).', finishedAt: qNow - 180_000 },
  { jobId: qJobs[3]!.id, kind: 'fill', state: 'cancelled', priority: 0, sortKey: 4, detail: 'No longer marked Interested', finishedAt: qNow - 240_000 },
  { jobId: qJobs[4]!.id, kind: 'fill', state: 'done', priority: 0, sortKey: 3, detail: 'Filled: some fields need you', finishedAt: qNow - 300_000 },
  { jobId: qJobs[5]!.id, kind: 'score', state: 'paused', priority: 1, sortKey: 2, detail: 'The app restarted; press Resume queue to continue' },
  { jobId: qJobs[6]!.id, kind: 'fill', state: 'paused', priority: 0, sortKey: 1, detail: 'The app restarted; press Resume queue to continue' },
]).run();

console.log(`seeded ${dataDir}: profile v${profileVersion}, ${withText.length} descriptions, ${scored.length} scores, 10 runs, 7 queue items.`);
console.log('Start the dev server, then run this again with --active to add a run that is submitting right now.');
console.log('Start it with QUIPPLY_NO_BROWSER=1 (and the model keys blank) so it can never open a browser or a job site:');
console.log(`  DATA_DIR=${dataDir} QUIPPLY_NO_BROWSER=1 PORT=4417 DEV_WEB_PORT=5273 GEMINI_API_KEY= TAMU_CHAT_API_KEY= ANTHROPIC_API_KEY= corepack pnpm dev`);
