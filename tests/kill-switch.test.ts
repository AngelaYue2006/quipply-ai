import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { jobDescriptions, jobs, workItems } from '../src/db/schema';
import { NO_BROWSER_MESSAGE, browserDisabled } from '../src/browser/kill-switch';
import { headlessOpener, launchSession, offScreenOpener, visibleOpener } from '../src/browser/session';
import { renderWithChromium } from '../src/browser/render';
import { executeRun, startRun } from '../src/apply/runs';
import { prepareApplication } from '../src/apply/service';
import { FakeLlmClient } from '../src/llm/client';
import { writeProfile } from '../src/profile/service';
import { WorkQueue } from '../src/queue';
import { fakeFetch, fakeProfile, fixture, json, testConfig, testDb } from './helpers';

/**
 * QUIPPLY_NO_BROWSER=1: scratch and QA servers can never open a browser (and so never reach a job site through one).
 * Every opener throws before launching; a fill ends failed with the reason. No browser is started here.
 */

const GH_URL = 'https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682006';
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/';
const GH_JSON = JSON.parse(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'));

function job(db: ReturnType<typeof testDb>) {
  const id = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: 'ks1', company: 'Fakeco Kill', title: 'Intern', locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], url: GH_URL, atsType: 'greenhouse', datePosted: 1, dateUpdated: 1, active: true, userStatus: 'interested' })
    .returning()
    .get().id;
  db.insert(jobDescriptions).values({ jobId: id, text: fixture('match/description.txt'), method: 'manual' }).run();
  return id;
}

describe('QUIPPLY_NO_BROWSER kill switch', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('makes every browser opener throw before launching', async () => {
    vi.stubEnv('QUIPPLY_NO_BROWSER', '1');
    expect(browserDisabled()).toBe(true);
    const dir = testConfig().dataDir;
    for (const open of [offScreenOpener(dir), visibleOpener(dir), headlessOpener(dir), () => launchSession(dir, 'offscreen')]) {
      await expect(open()).rejects.toThrow(NO_BROWSER_MESSAGE);
    }
    await expect(renderWithChromium('https://example.com/jobs/1')).rejects.toThrow(NO_BROWSER_MESSAGE);
    vi.stubEnv('QUIPPLY_NO_BROWSER', '');
    expect(browserDisabled()).toBe(false);
  });

  it('a run started from a button ends failed with the reason', async () => {
    vi.stubEnv('QUIPPLY_NO_BROWSER', '1');
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = job(db);
    const cfg = testConfig();
    await prepareApplication(db, id, { fetchImpl: fakeFetch({ [GH_API]: () => json(GH_JSON) }).impl });
    const { run } = startRun(db, id, { allowIncomplete: true });
    const done = await executeRun(db, run.id, { openPage: offScreenOpener(cfg.dataDir), dataDir: cfg.dataDir });
    expect(done.state).toBe('failed');
    expect(done.error).toBe(NO_BROWSER_MESSAGE);
  });

  it('a confirmed queue fill fails before reading the form or contacting the job site', async () => {
    vi.stubEnv('QUIPPLY_NO_BROWSER', '1');
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = job(db);
    db.update(jobs).set({ userStatus: 'interested' }).where(eq(jobs.id, id)).run();
    const cfg = testConfig({ fillMode: 'confirm' });
    const { impl, requested } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
    const q = new WorkQueue({ db, cfg, llm: () => new FakeLlmClient([fixture('match/recorded-fit.json')]), fetchImpl: impl, render: null, runDeps: { dataDir: cfg.dataDir, openPage: offScreenOpener(cfg.dataDir) } });
    expect(q.confirmFill([id])).toBe(1);
    await q.idle();
    const fill = db.select().from(workItems).all().find((i) => i.kind === 'fill')!;
    expect(fill).toMatchObject({ state: 'failed', detail: NO_BROWSER_MESSAGE, runId: null });
    expect(requested).toHaveLength(0);
  });
});
