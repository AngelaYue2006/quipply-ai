import { describe, expect, it } from 'vitest';
import { checkEligibility } from '../src/match/eligibility';
import {
  CITIZENSHIP_REQUIRED,
  CLEARANCE_REQUIRED,
  NO_SPONSORSHIP,
  RETURNING_TO_SCHOOL,
  US_PERSON_REQUIRED,
  matchesAny,
  parseMonthYear,
  parseTerm,
} from '../src/match/phrases';
import type { MatchInput, MatchJob } from '../src/match/types';
import type { Profile } from '../src/shared/profile';
import { fakeProfile } from './helpers';

const job = (over: Partial<MatchJob> = {}): MatchJob => ({
  company: 'Acme',
  title: 'Software Intern',
  locations: ['Remote in USA'],
  terms: ['Summer 2027'],
  degrees: ["Bachelor's", "Master's"],
  sponsorship: 'Other',
  ...over,
});
const input = (description: string, j: Partial<MatchJob> = {}, p: Partial<Profile> = {}): MatchInput => ({
  profile: fakeProfile(p),
  profileVersion: 1,
  job: job(j),
  description,
});
const rules = (i: MatchInput) => checkEligibility(i).blockers.map((b) => b.rule);
const status = (i: MatchInput, rule: string) => checkEligibility(i).checks.find((c) => c.rule === rule)?.status;
const citizen = (c: Profile['workAuth']['citizenship']) => ({ workAuth: { ...fakeProfile().workAuth, citizenship: c } });

describe('phrase lists', () => {
  it.each([
    ['Applicants must be a U.S. citizen.', true],
    ['US citizenship is required for this role.', true],
    ['This position requires U.S. citizenship due to export controls.', true],
    ['Only US citizens will be considered.', true],
    ['U.S. citizenship is not required.', false],
    ['We welcome citizens of all countries.', false],
  ])('citizenship: %s → %s', (text, hit) => expect(Boolean(matchesAny(text, CITIZENSHIP_REQUIRED))).toBe(hit));

  it.each([
    ['An active Secret clearance is required.', true],
    ['Must have an active TS/SCI clearance.', true],
    ['Requires a current DoD security clearance.', true],
    ['Ability to obtain a security clearance.', false],
    ['Candidates may be subject to a background check.', false],
  ])('clearance: %s → %s', (text, hit) => expect(Boolean(matchesAny(text, CLEARANCE_REQUIRED))).toBe(hit));

  it.each([
    ['We are unable to sponsor visas for this role.', true],
    ['The company will not provide sponsorship for this position.', true],
    ['Must be authorized to work in the US without sponsorship now or in the future.', true],
    ["We don't sponsor work visas.", true],
    ['Visa sponsorship is not available.', true],
    ['Sponsorship is available for this role.', false],
    ['We offer visa sponsorship to qualified candidates.', false],
    ['We will sponsor H-1B visas.', false],
  ])('no sponsorship: %s → %s', (text, hit) => expect(Boolean(matchesAny(text, NO_SPONSORSHIP))).toBe(hit));

  it('parses month, season and numeric dates', () => {
    expect(parseMonthYear('June 2027')).toBe(2027 * 12 + 5);
    expect(parseMonthYear('Dec. 2026')).toBe(2026 * 12 + 11);
    expect(parseMonthYear('Spring 2027')).toBe(2027 * 12 + 4);
    expect(parseMonthYear('6/2027')).toBe(2027 * 12 + 5);
    expect(parseMonthYear('soon')).toBeNull();
  });
});

describe('checkEligibility', () => {
  it('passes a clean posting with no blockers', () => {
    const e = checkEligibility(input('We build things. Python required.'));
    expect(e.eligible).toBe(true);
    expect(e.blockers).toEqual([]);
  });

  it('term: blocks when terms do not overlap, ignores N/A', () => {
    expect(rules(input('', { terms: ['Fall 2026'] }))).toEqual(['term']);
    expect(rules(input('', { terms: ['N/A'] }))).toEqual([]);
    expect(rules(input('', { terms: ['Summer 2027', 'Fall 2027'] }))).toEqual([]);
  });

  it("degree: blocks a Bachelor's student on a PhD-only listing", () => {
    expect(rules(input('', { degrees: ['PhD'] }))).toEqual(['degree']);
    expect(rules(input('', { degrees: [] }))).toEqual([]);
  });

  it('citizenship: blocks non-citizens, allows citizens, warns when unknown', () => {
    const text = 'Applicants must be a U.S. citizen.';
    expect(rules(input(text, {}, citizen('visa')))).toEqual(['citizenship']);
    expect(rules(input(text, {}, citizen('us_citizen')))).toEqual([]);
    const unknown = checkEligibility(input(text, {}, citizen('')));
    expect(unknown.blockers).toEqual([]);
    expect(unknown.warnings.join(' ')).toMatch(/citizenship/);
    expect(rules(input('', { sponsorship: 'U.S. Citizenship is Required' }, citizen('permanent_resident')))).toEqual(['citizenship']);
  });

  it('citizenship: "citizen or permanent resident" lets permanent residents through', () => {
    const text = 'Must be a U.S. citizen or permanent resident.';
    expect(rules(input(text, {}, citizen('permanent_resident')))).toEqual([]);
    expect(rules(input(text, {}, citizen('visa')))).toEqual(['citizenship']);
  });

  it('clearance: blocks only an explicit active requirement; a mention is a warning', () => {
    expect(rules(input('An active Secret clearance is required.'))).toEqual(['clearance']);
    const mention = checkEligibility(input('Ability to obtain a security clearance.'));
    expect(mention.blockers).toEqual([]);
    expect(mention.checks.find((c) => c.rule === 'clearance')).toMatchObject({ status: 'warn', quote: 'security clearance' });
  });

  it('sponsorship: blocks when the company will not sponsor and you need it', () => {
    expect(rules(input('We are unable to sponsor visas.'))).toEqual(['sponsorship']);
    expect(rules(input('Sponsorship is available.'))).toEqual([]);
    expect(rules(input('', { sponsorship: 'Does Not Offer Sponsorship' }))).toEqual(['sponsorship']);
    const noNeed = { workAuth: { ...fakeProfile().workAuth, sponsorshipNow: 'no' as const, sponsorshipFuture: 'no' as const } };
    expect(rules(input('We are unable to sponsor visas.', {}, noNeed))).toEqual([]);
  });

  it('grad_window: blocks when graduation is outside the stated range', () => {
    expect(rules(input('Candidates graduating between December 2025 and June 2026 are eligible.'))).toEqual(['grad_window']);
    expect(rules(input('Candidates graduating between December 2026 and June 2027.'))).toEqual([]);
    expect(rules(input('Expected graduation date between Fall 2026 and Spring 2027.'))).toEqual([]);
  });

  it('grad_window: a "graduating by" deadline blocks when you graduate later, unless it is one option of several', () => {
    const grad = (g: string) => ({ education: [{ ...fakeProfile().education[0]!, graduation: g }] });
    // The fake profile graduates 2027-05.
    expect(status(input('Applicants must be graduating by August 2027.'), 'grad_window')).toBe('pass');
    expect(status(input('Applicants must be graduating by August 2027.', {}, grad('2028-05')), 'grad_window')).toBe('fail');
    expect(status(input('You must graduate no later than 6/2027.', {}, grad('2027-06')), 'grad_window')).toBe('pass');
    expect(status(input('Expected graduation before May 2027.'), 'grad_window')).toBe('fail'); // strictly before
    // Real posting wording (Dec 1, 2026): the deadline is one of two options, so it only warns.
    const real = "A bachelor's degree completed in 2024, 2025 or 2026, or graduating by August 2027 with no classes or exams during the internship.";
    expect(status(input(real, {}, grad('2028-05')), 'grad_window')).toBe('warn');
    expect(status(input(real, {}, grad('2027-05')), 'grad_window')).toBe('pass');
    expect(status(input('Graduating by August 2027.', {}, { education: [] }), 'grad_window')).toBe('unknown');
  });

  it('location: a mismatch is a warning, never a blocker', () => {
    const e = checkEligibility(input('', { locations: ['Austin, TX'] }, { preferences: { ...fakeProfile().preferences, locations: ['New York'] } }));
    expect(e.blockers).toEqual([]);
    expect(e.warnings.join(' ')).toMatch(/preferred locations/);
  });

  it('export control: a clear "U.S. person" requirement blocks visa holders; a bare ITAR mention only warns', () => {
    const text = 'Due to ITAR, applicants must be a U.S. person.';
    expect(rules(input(text, {}, citizen('visa')))).toEqual(['export_control']);
    expect(rules(input(text, {}, citizen('permanent_resident')))).toEqual([]);
    expect(status(input(text, {}, citizen('permanent_resident')), 'export_control')).toBe('pass');
    expect(status(input(text, {}, citizen('other')), 'export_control')).toBe('warn'); // refugees and asylees qualify
    expect(status(input(text, {}, citizen('')), 'export_control')).toBe('unknown');
    const mention = input('This role works with export-controlled technical data.', {}, citizen('visa'));
    expect(rules(mention)).toEqual([]);
    expect(status(mention, 'export_control')).toBe('warn');
    expect(status(input('Ability to lawfully access information subject to US export controls.', {}, citizen('')), 'export_control')).toBe('unknown');
    // "If you are not a U.S. person, we will apply for a license" must not block.
    expect(rules(input('If you are not a U.S. person, we may apply for an export license.', {}, citizen('visa')))).toEqual([]);
  });

  it('student status: blocks only when the posting says you must be returning to school', () => {
    const grad = (g: string) => ({ education: [{ ...fakeProfile().education[0]!, graduation: g }] });
    const text = 'Candidates must be returning to school after the internship.';
    expect(rules(input(text, {}, grad('2027-05')))).toEqual(['student_status']);
    expect(rules(input(text, {}, grad('2028-05')))).toEqual([]);
    expect(status(input(text, {}, grad('2028-05')), 'student_status')).toBe('pass');
    expect(rules(input('You must have at least one semester remaining after the internship.', {}, grad('2027-08')))).toEqual(['student_status']);
    // No statement: graduating before the term ends is a warning, not a blocker.
    expect(rules(input('Python required.', {}, grad('2027-05')))).toEqual([]);
    expect(status(input('Python required.', {}, grad('2027-05')), 'student_status')).toBe('warn');
    // Several terms: the earliest one you want decides.
    expect(status(input(text, { terms: ['Summer 2027', 'Fall 2027'] }, { ...grad('2027-10'), preferences: { ...fakeProfile().preferences, terms: ['Fall 2027'] } }), 'student_status')).toBe('fail');
    expect(status(input(text, { terms: ['Summer 2027'] }, { ...grad('2027-12') }), 'student_status')).toBe('pass');
  });

  it('records a checklist row for every rule, including ones the posting never mentions', () => {
    const e = checkEligibility(input('Python required.'));
    expect(e.checks.map((c) => c.rule)).toEqual(['term', 'degree', 'student_status', 'grad_window', 'citizenship', 'export_control', 'clearance', 'sponsorship', 'location']);
    expect(e.checks.find((c) => c.rule === 'citizenship')!.status).toBe('not_mentioned');
    expect(e.checks.find((c) => c.rule === 'term')!.status).toBe('pass');
    expect(e.checks.every((c) => c.source === 'rule')).toBe(true);
  });

  it('works on listing fields alone when there is no description', () => {
    const e = checkEligibility({ ...input('', { sponsorship: 'U.S. Citizenship is Required' }), description: null });
    expect(e.blockers.map((b) => b.rule)).toEqual(['citizenship']);
    expect(e.checks.find((c) => c.rule === 'citizenship')!.quote).toBe('U.S. Citizenship is Required');
  });
});

describe('term and returning-to-school phrases', () => {
  it('parses listing terms into month ranges', () => {
    expect(parseTerm('Summer 2027')).toEqual({ start: 2027 * 12 + 4, end: 2027 * 12 + 7 });
    expect(parseTerm('Fall 2026')).toEqual({ start: 2026 * 12 + 8, end: 2026 * 12 + 11 });
    expect(parseTerm('N/A')).toBeNull();
  });

  it.each([
    ['Must be returning to school after the internship.', true],
    ['Must be enrolled in a degree program following the internship.', true],
    ['Students must continue their education after the co-op.', true],
    ['At least one semester remaining after the internship.', true],
    ['Must be enrolled in a Bachelor’s program.', false],
    ['We welcome students from all schools.', false],
  ])('%s → %s', (text, hit) => expect(Boolean(matchesAny(text, RETURNING_TO_SCHOOL))).toBe(hit));

  it.each([
    ['Applicants must be a U.S. person as defined by ITAR.', true],
    ['U.S. person status is required.', true],
    ['This position is open only to U.S. persons.', true],
    ['If you are not a U.S. person, we may apply for an export license.', false],
  ])('U.S. person: %s → %s', (text, hit) => expect(Boolean(matchesAny(text, US_PERSON_REQUIRED))).toBe(hit));
});
