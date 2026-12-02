import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { jobs, resumes } from '../db/schema';
import { parseGreenhouseUrl, type Fetcher } from '../jobs/describe/fetchers';
import { DescribeError } from '../jobs/describe/errors';
import { getProfile } from '../profile/service';
import { UserError } from '../profile/resumes';
import type { Profile } from '../shared/profile';
import type { FillResult, FilledQuestion, PlannedAnswer } from '../shared/apply';
import { PAGE_ID, type FormPage, type OpenForm } from './browser';
import { fetchGreenhouseForm, planAnswers } from './greenhouse-plan';

const US = /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i;

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

/**
 * Greenhouse's location box searches by city name only ("Austin" finds "Austin, Texas, United States"; "Austin, TX"
 * finds nothing; checked live 2026-12-02). So type the city, then accept only that exact city in your state.
 */
export function locationSearch(answer: string): { type: string; accept: (option: string) => boolean } {
  const [city = '', state = ''] = answer.split(',').map((s) => s.trim());
  const stateName = (STATES[state.toUpperCase()] ?? state).toLowerCase();
  return {
    type: city,
    accept: (o) => {
      const parts = o.split(',').map((s) => s.trim().toLowerCase());
      return parts[0] === city.toLowerCase() && (!stateName || parts[1] === stateName || parts[1] === state.toLowerCase());
    },
  };
}

/** Enter one planned answer on the page. Never throws: a problem becomes a "failed" outcome, outlined in red. */
async function fillOne(page: FormPage, row: PlannedAnswer): Promise<FilledQuestion> {
  const out = (outcome: FilledQuestion['outcome'], note: string | null = row.note): FilledQuestion => ({
    label: row.label,
    required: row.required,
    answer: outcome === 'filled' ? row.answer : null,
    source: outcome === 'filled' ? row.source : null,
    outcome,
    note,
  });
  const id = row.field ? (PAGE_ID[row.field] ?? row.field) : null;
  if (!id) return out(row.status === 'optional' ? 'optional' : 'needs_you');

  try {
    if (row.kind === 'file') {
      if (!(await page.has(id))) return out('optional', 'Not shown on the page.');
      const note = row.required ? 'Attach your resume yourself; the app never uploads files.' : 'Optional; attach one yourself if you like.';
      if (row.required) await page.mark(id, 'needs_you', note);
      return out(row.required ? 'left_for_you' : 'optional', note);
    }
    if (!(await page.has(id))) {
      // EEO follow-ups (race after "Hispanic or Latino?") only appear after an earlier answer.
      if (row.status === 'filled' && row.required) return out('failed', 'The app planned an answer, but the field is not on the page.');
      return out(row.required ? row.status === 'your_call' ? 'your_call' : 'needs_you' : 'optional', 'Not shown on the page yet.');
    }
    if (row.status === 'your_call') {
      await page.mark(id, 'your_call', row.note ?? 'Your decision.');
      return out('your_call');
    }
    if (row.status === 'needs_you') {
      await page.mark(id, 'needs_you', row.note ?? 'Needs your answer.');
      return out('needs_you');
    }
    if (row.status === 'optional' || !row.answer) return out('optional');

    const answer = row.answer;
    let ok: boolean;
    if (row.section === 'location') {
      const search = locationSearch(answer);
      const picked = await page.choose(id, search.accept, search.type);
      if (!picked) {
        await page.mark(id, 'failed', `Type your city and pick it from the suggestions (${answer}).`);
        return out('failed', `No suggestion matched "${answer}"; pick your city yourself.`);
      }
      return { ...out('filled'), answer: picked };
    } else if (row.kind === 'choice' || row.kind === 'multiple choice') {
      ok = (await page.choose(id, (o) => o === answer)) !== null;
    } else {
      ok = await page.fillText(id, answer);
    }
    if (!ok) {
      await page.mark(id, 'failed', `The app couldn't enter "${answer}" here; please check it.`);
      return out('failed', `Couldn't enter "${answer}"; please check it.`);
    }
    return out('filled');
  } catch (err) {
    await page.mark(id, 'failed', 'The app hit an error on this field.').catch(() => undefined);
    return out('failed', `Error: ${(err as Error).message.split('\n')[0]}`);
  }
}

/** The phone number's country picker (#country) isn't in the API's question list, so it's handled here. */
async function phoneCountry(page: FormPage, p: Profile): Promise<FilledQuestion | null> {
  if (!(await page.has('country'))) return null;
  const raw = p.contact.country.trim();
  const base = { label: 'Country (for your phone number)', required: true };
  if (!raw) {
    await page.mark('country', 'needs_you', 'Pick the country for your phone number.');
    return { ...base, answer: null, source: null, outcome: 'needs_you', note: 'Contact › Country is empty.' };
  }
  const country = US.test(raw) ? 'United States' : raw;
  const picked = await page.choose('country', (o) => o.toLowerCase().startsWith(country.toLowerCase()), country).catch(() => null);
  if (picked) return { ...base, answer: picked, source: 'Contact › Country', outcome: 'filled', note: null };
  await page.mark('country', 'failed', `Pick "${country}" yourself.`);
  return { ...base, answer: null, source: null, outcome: 'failed', note: `No option matched "${country}".` };
}

/**
 * The fill demo: open the job's real Greenhouse application in a visible Chrome window, enter every answer the
 * plan has, outline what's left, and hand the window to you. It never clicks Submit, never uploads a file, and
 * blocks outgoing writes while it types. Runs only from the "Fill in browser" button.
 */
export async function fillInBrowser(db: Db, jobId: number, openForm: OpenForm, fetchImpl: Fetcher = fetch): Promise<FillResult> {
  const job = db.select({ url: jobs.url, company: jobs.company, title: jobs.title }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) throw new UserError('Job not found.', 404);
  const ref = parseGreenhouseUrl(job.url);
  if (!ref) throw new UserError('Fill in browser works for Greenhouse postings only (job-boards.greenhouse.io links).');

  let form;
  try {
    form = await fetchGreenhouseForm(fetchImpl, ref);
  } catch (err) {
    if (err instanceof DescribeError) throw new UserError(`Couldn't load the application form: ${err.message}`, 502);
    throw err;
  }
  const profile = getProfile(db).data;
  const resume = db.select({ name: resumes.originalName }).from(resumes).where(eq(resumes.isDefault, true)).get();
  const plan = planAnswers(form, profile, resume?.name ?? null);

  const url = `https://job-boards.greenhouse.io/${encodeURIComponent(ref.board)}/jobs/${ref.jobId}`;
  let page: FormPage;
  try {
    page = await openForm(url);
  } catch (err) {
    throw new UserError(`Couldn't open the application in Chrome: ${(err as Error).message.split('\n')[0]}`, 502);
  }

  const questions: FilledQuestion[] = [];
  let firstOpen: string | null = null;
  const needsLook = (q: FilledQuestion) => q.outcome === 'needs_you' || q.outcome === 'failed' || q.outcome === 'left_for_you';
  for (const row of plan) {
    const q = await fillOne(page, row);
    questions.push(q);
    if (!firstOpen && needsLook(q) && row.field) firstOpen = PAGE_ID[row.field] ?? row.field;
    if (row.field === 'phone') {
      const c = await phoneCountry(page, profile);
      if (c) {
        questions.push(c);
        if (!firstOpen && needsLook(c)) firstOpen = 'country';
      }
    }
  }
  if (firstOpen) await page.scrollTo(firstOpen);
  await page.handOver();

  const count = (o: FilledQuestion['outcome']) => questions.filter((q) => q.outcome === o).length;
  return {
    jobId,
    company: job.company,
    title: job.title,
    url,
    questions,
    counts: { filled: count('filled'), needsYou: count('needs_you'), yourCall: count('your_call'), failed: count('failed'), leftForYou: count('left_for_you') },
    finishedAt: Date.now(),
  };
}
