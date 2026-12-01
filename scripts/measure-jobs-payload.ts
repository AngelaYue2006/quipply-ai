/**
 * Measures the size and build time of GET /api/jobs for a large board, offline, on an in-memory database:
 *
 *   corepack pnpm exec tsx scripts/measure-jobs-payload.ts [jobs=800]
 *
 * Every job gets a long fake description naming many dictionary skills (the worst case for the card and keyword
 * data), and a third of them a fake AI score. The person is the fake one from tests/helpers.ts. No network, no model.
 */
import { openDb } from '../src/db/client';
import { jobDescriptions, jobMatches, jobs, resumes } from '../src/db/schema';
import { writeProfile } from '../src/profile/service';
import { listJobs } from '../src/jobs/queries';
import { ACTIVE_MATCHER_VERSION } from '../src/match/matcher';
import { fakeProfile } from '../tests/helpers';

const N = Number(process.argv[2] ?? 800);
const db = openDb(':memory:');
const { version } = writeProfile(db, fakeProfile());
db.insert(resumes).values({ filePath: 'x.pdf', originalName: 'Fake resume.pdf', isDefault: true, extractedText: 'Python, TypeScript, React, Node.js, PostgreSQL, Docker, AWS, Git. BS Computer Science.' }).run();

const STACK = ['Python', 'Java', 'C++', 'Go', 'TypeScript', 'React', 'Node.js', 'Kubernetes', 'Docker', 'AWS', 'GCP', 'Terraform', 'PostgreSQL', 'Kafka', 'Spark', 'Airflow', 'Tableau', 'SQL', 'PyTorch', 'TensorFlow', 'Linux', 'CI/CD', 'REST APIs', 'GraphQL', 'Redis'];
const filler = 'You will work with a small team on a fictional product, write design documents, review code and present your work at the end of the summer. '.repeat(12);
function description(i: number): string {
  const pick = (k: number) => STACK[(i * 7 + k * 3) % STACK.length]!;
  return [
    `Software Engineering Intern ${i} (fake posting for a payload measurement)`,
    '', 'About the role', filler,
    '', 'Responsibilities', `- Build services in ${pick(0)} and ${pick(1)}`, `- Operate ${pick(2)} clusters on ${pick(3)}`, '- Write tests and documentation',
    '', 'Requirements', '- Currently pursuing a BS or MS in Computer Science or a related field, graduating in 2028',
    `- Proficiency in ${pick(4)}, ${pick(5)} or ${pick(6)}`, `- Experience with ${pick(7)} and ${pick(8)}`, `- Familiarity with ${pick(9)}, ${pick(10)} and ${pick(11)}`, '- Strong communication skills and a willingness to learn new things quickly in a fast-paced environment',
    '', 'Nice to have', `- ${pick(12)} or ${pick(13)}`, `- ${pick(14)}`, `- Experience with ${pick(15)} and ${pick(16)}`,
    '', `The pay range for this role is $${30 + (i % 20)} - $${45 + (i % 20)} per hour.`, filler,
  ].join('\n');
}

const now = Date.now();
for (let i = 0; i < N; i++) {
  const id = db
    .insert(jobs)
    .values({ source: 'measure', sourceListingId: `m${i}`, company: `Fake Company ${i}`, title: `Software Engineering Intern ${i}`, locations: ['Chicago, IL', 'Remote'], terms: ['Summer 2027'], degrees: ["Bachelor's"], category: 'Software', url: `https://example.test/jobs/${i}`, atsType: 'greenhouse', datePosted: 1_800_000_000 + i, dateUpdated: 1, active: true })
    .returning()
    .get().id;
  db.insert(jobDescriptions).values({ jobId: id, text: description(i), method: 'manual', fetchedAt: now }).run();
  if (i % 3 === 0) {
    const score = 40 + (i % 60);
    db.insert(jobMatches).values({
      jobId: id, profileVersion: version, matcherVersion: ACTIVE_MATCHER_VERSION, status: 'scored', computedAt: now,
      result: { status: 'scored', score, verdict: score >= 80 ? 'strong' : score >= 65 ? 'good' : score >= 50 ? 'stretch' : 'weak', eligibility: { eligible: true, blockers: [] }, strengths: [], gaps: [], summary: null, warnings: [], skills: { required: [{ skill: `Proficiency in ${STACK[i % 25]}`, have: true }, { skill: `Experience with ${STACK[(i + 3) % 25]}`, have: false }], preferred: [{ skill: STACK[(i + 5) % 25]!, have: false }] } },
    }).run();
  }
}

const time = (label: string) => {
  const t = performance.now();
  const rows = listJobs(db);
  const ms = performance.now() - t;
  console.log(`${label}: ${rows.length} jobs in ${ms.toFixed(0)} ms`);
  return rows;
};
const rows = time('first load (cold card cache)');
time('second load (warm cache)');
const body = JSON.stringify({ jobs: rows, lastPull: null });
const without = JSON.stringify({ jobs: rows.map(({ card: _c, keyword: _k, estimate: _e, rank: _r, eligibilityOverride: _o, descriptionError: _d, ...r }) => r), lastPull: null });
console.log(`payload: ${(body.length / 1024).toFixed(0)} KB for ${rows.length} jobs (${(body.length / rows.length).toFixed(0)} B/job); without the new fields ${(without.length / 1024).toFixed(0)} KB; added ${((body.length - without.length) / rows.length).toFixed(0)} B/job`);
if (process.argv.includes('--sample')) console.log(JSON.stringify(rows.find((r) => r.match)!, null, 1));
