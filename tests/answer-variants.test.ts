import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { answerField, fieldFlags, normalizeLabel } from '../src/apply/answers';
import { CATALOG, derivedCountry, matchCatalog, usJob } from '../src/apply/catalog';
import { findBankEntry, upsertBank } from '../src/apply/bank';
import { normalizeQuestion } from '../src/apply/normalize';
import { degreeMeaning, gpaRange, pickByMeaning, yearRange, yesNoMeaning } from '../src/apply/options';
import type { FieldType, FormField } from '../src/shared/apply';
import type { Profile } from '../src/shared/profile';
import { fakeProfile } from './helpers';

type Item = { label: string; company?: string; type: FieldType; expect: string | null; split?: string };
const VARIANTS = JSON.parse(readFileSync('fixtures/apply/question-variants.json', 'utf8')) as { items: Item[] };

const opts = (...labels: string[]) => labels.map((l) => ({ label: l, value: l }));
const yesNo = opts('Yes', 'No');
const field = (over: Partial<FormField>): FormField => ({ key: 'k', label: 'L', type: 'select', required: true, options: yesNo, section: 'main', ...over });
const ctx = (p: Profile = fakeProfile(), over: Record<string, unknown> = {}) => ({ profile: p, company: 'Acme', hasResume: true, memory: null, ...over });
const withSA = (sa: Partial<Profile['standardAnswers']>) => {
  const p = fakeProfile();
  return { ...p, standardAnswers: { ...p.standardAnswers, ...sa } };
};

describe('the catalog recognizes real wordings (fixtures/apply/question-variants.json)', () => {
  it('matches 266 hand-labeled real wordings with precision and recall of at least 0.97', () => {
    let tp = 0;
    let fp = 0;
    const wrong: string[] = [];
    for (const it of VARIANTS.items) {
      const got = matchCatalog(normalizeLabel(it.label, it.company ?? ''), it.type)?.entry.id ?? null;
      if (got && got === it.expect) tp++;
      else if (got) fp++;
      if (got !== it.expect) wrong.push(`${it.expect} <- ${got}: ${it.label}`);
    }
    const positives = VARIANTS.items.filter((i) => i.expect).length;
    expect(VARIANTS.items.length).toBeGreaterThanOrEqual(260);
    expect(tp / (tp + fp)).toBeGreaterThanOrEqual(0.97);
    expect(tp / positives).toBeGreaterThanOrEqual(0.97);
    expect(wrong).toEqual([]);
  });

  it('keeps each phrasing on its entry under small changes: "please", "?", "(optional)", the company name, capitals', () => {
    for (const e of CATALOG) {
      for (const p of e.phrasings) {
        const type = e.types?.[0] ?? 'select';
        const base = matchCatalog(normalizeLabel(p, 'Acme'), type)?.entry.id;
        if (base !== e.id) continue; // a phrasing another entry claims first (e.g. "name"): covered by the table above
        for (const variant of [`Please answer: ${p}`, `${p}?`, `${p} (optional)`, p.toUpperCase(), `${p.replace('{company}', 'Acme')} *`]) {
          expect(matchCatalog(normalizeLabel(variant, 'Acme'), type)?.entry.id, `${variant}`).toBe(e.id);
        }
      }
    }
  });

  it('never collapses a polarity flip, and never routes a sensitive wording by similarity', () => {
    const id = (l: string) => matchCatalog(normalizeLabel(l), 'select')?.entry.id ?? null;
    expect(id('Are you authorized to work in the US without sponsorship?')).toBe('authorized_without_sponsorship');
    expect(id('Will you require sponsorship?')).toBe('sponsorship');
    expect(id('Are you legally authorized to work in the United Kingdom?')).toBeNull();
    expect(id('Do you require sponsorship to work in Canada?')).toBeNull();
    expect(id('Are you a current WPP employee?')).toBeNull(); // not "former employee"
    // Tier 3 is for non-sensitive entries only.
    for (const it of VARIANTS.items) {
      const m = matchCatalog(normalizeLabel(it.label, it.company ?? ''), it.type);
      if (m?.tier === 3) expect(m.entry.sensitivity).toBe('none');
    }
  });
});

describe('brief 05 gaps, answered from the profile', () => {
  it('transgender and LGBTQ never get the gender answer; race-if-not-Hispanic gets race', () => {
    const p = withSA({ gender: 'Male', race: 'Asian', hispanic: 'No', transgender: '', sexualOrientation: '' });
    const trans = answerField(field({ label: 'Do you identify as transgender?', options: opts('Yes', 'No', 'I prefer not to say') }), ctx(p));
    expect(trans).toMatchObject({ value: null, canonicalId: 'transgender', sensitive: true });
    expect(answerField(field({ label: 'Do you identify as transgender?', options: opts('Yes', 'No', 'I prefer not to say') }), ctx(withSA({ transgender: 'Decline to answer' }))).value).toBe('I prefer not to say');
    const lgbt = answerField(field({ label: 'Do you consider yourself a member of the LGBTQ community?' }), ctx(p));
    expect(lgbt).toMatchObject({ value: null, canonicalId: 'lgbtq' });
    const orient = answerField(field({ label: 'How would you describe your sexual orientation?', options: opts('Heterosexual', 'Gay', 'Bisexual and/or pansexual', "I don't wish to answer") }), ctx(withSA({ sexualOrientation: 'Bisexual' })));
    expect(orient.value).toBe('Bisexual and/or pansexual');
    const race = answerField(field({ label: 'Voluntary Self-Identification: Please identify your race if not Hispanic / Latino', options: opts('Asian', 'White', 'Decline') }), ctx(p));
    expect(race).toMatchObject({ value: 'Asian', canonicalId: 'race' });
    expect(answerField(field({ label: 'Are you Hispanic/Latino?' }), ctx(p))).toMatchObject({ value: 'No', canonicalId: 'hispanic' });
  });

  it('work-authorization wordings route to the right rule, and job-country questions only for US jobs', () => {
    const p = fakeProfile(); // authorized, needs sponsorship in the future, visa holder
    expect(answerField(field({ label: 'Are you legally eligible to work in the U.S.?' }), ctx(p)).value).toBe('Yes');
    expect(answerField(field({ label: 'Do you have the unrestricted right to work in the United States?' }), ctx(p)).value).toBe('Yes');
    expect(answerField(field({ label: 'Are you a US citizen or green card holder?' }), ctx(p)).value).toBe('No');
    expect(answerField(field({ label: 'Do you have the legal right to work without a visa sponsorship in the chosen location?' }), ctx(p, { jobLocations: ['Austin, TX'] })).value).toBe('No');
    const jc = field({ label: 'Are you legally authorized to work in the country in which you are applying?' });
    expect(answerField(jc, ctx(p, { jobLocations: ['Austin, TX', 'Remote in USA'] }))).toMatchObject({ value: 'Yes', canonicalId: 'authorized_job_country' });
    expect(answerField(jc, ctx(p, { jobLocations: ['London, UK'] }))).toMatchObject({ value: null, status: 'needs_input' });
    // F-1 / CPT / export control / sanctioned countries: sensitive, no profile field, wait for you.
    for (const l of ['Are you currently in student (F-1) or Trainee (J1) status and/or have work authorization under CPT, OPT or STEM OPT?', 'Are you a US Person under ITAR?', 'Are you a national of Cuba, Iran, North Korea or Syria?']) {
      expect(answerField(field({ label: l }), ctx(p)), l).toMatchObject({ value: null, status: 'needs_input', sensitive: true });
    }
    expect(usJob(['San Francisco, CA'])).toBe(true);
    expect(usJob(['London, UK'])).toBe(false);
    expect(usJob([])).toBe(false);
  });

  it('logistics, address, links and employment history come from the profile; empty means it waits', () => {
    const p = { ...withSA({ relocate: 'yes', onsite: 'no', commute: 'yes', desiredCompensation: '$30/hour', relativesEmployed: 'no', restrictiveCovenants: 'no', internshipStart: '2027-05-24', internshipEnd: '2027-08-13' }) };
    p.contact = { ...p.contact, street: '1 Example Way', postalCode: '00000', state: 'TX', country: '' };
    p.links = { ...p.links, twitter: 'https://x.com/example-testy', other: [{ label: 'Blog', url: 'https://example.com/blog' }] };
    const a = (label: string, over: Partial<FormField> = {}) => answerField(field({ label, ...over }), ctx(p, { company: 'Acme Widgets' })).value;
    expect(a('Are you willing to relocate?')).toBe('Yes');
    expect(a('This role requires 3 days per week on site. Are you able to meet this requirement?')).toBe('No');
    expect(a('Are you based within commutable distance of the work location?')).toBe('Yes');
    expect(a('What are your salary expectations?', { type: 'text', options: [] })).toBe('$30/hour');
    expect(a('Do you have any relatives employed by Acme Widgets?')).toBe('No');
    expect(a('Are you subject to any restrictive covenants (e.g., non-compete)?')).toBe('No');
    expect(a('What dates are you available for an internship?', { type: 'text', options: [] })).toBe('Available from 2027-05-24 to 2027-08-13');
    expect(a('Address Line 1', { type: 'text', options: [] })).toBe('1 Example Way');
    expect(a('Zip Code', { type: 'text', options: [] })).toBe('00000');
    expect(a('Country', { type: 'text', options: [] })).toBe('United States'); // derived from TX
    expect(a('State', { options: opts('Texas', 'Ohio') })).toBe('Texas');
    expect(a('Twitter URL', { type: 'url', options: [] })).toBe('https://x.com/example-testy');
    expect(a('Other URL', { type: 'url', options: [] })).toBe('https://example.com/blog');
    expect(a('Website/Portfolio', { type: 'text', options: [] })).toBe(null);
    expect(a('Github Link', { type: 'text', options: [] })).toBe('https://github.com/example-testy');
    expect(a('What is your full legal name?', { type: 'text', options: [] })).toBe('Testy McTestface');
    expect(a('Have you previously worked at Acme Widgets?')).toBe('Yes'); // Experience lists "Acme Widgets"
    expect(answerField(field({ label: 'Have you previously worked at {company}?'.replace('{company}', 'Globex') }), ctx(p, { company: 'Globex' })).value).toBe('No');
    // Not answered in the profile: waits for you.
    expect(answerField(field({ label: 'Are you willing to relocate?' }), ctx()).status).toBe('needs_input');
  });

  it('matches options by meaning: degree status, graduation year ranges, GPA buckets, yes/no wordings', () => {
    const p = fakeProfile(); // BS, graduating 2027-05, GPA 3.70
    expect(answerField(field({ label: 'Degree Status', options: opts("Bachelor's (completed)", "Bachelor's (in progress)", "Master's") }), ctx(p)).value).toBe("Bachelor's (in progress)");
    expect(answerField(field({ label: 'What degree are you pursuing?', options: opts("Bachelor's", "Master's") }), ctx(p)).value).toBe("Bachelor's");
    expect(answerField(field({ label: 'What is your anticipated graduation year?', options: opts('2025 or earlier', '2026', '2027', '2028 or later') }), ctx(p)).value).toBe('2027');
    expect(answerField(field({ label: 'Expected Graduation', options: opts('Before 2027', '2027-2028', 'After 2028') }), ctx(p)).value).toBe('2027-2028');
    expect(answerField(field({ label: 'Cumulative GPA', options: opts('Below 3.0', '3.0 - 3.49', '3.5 - 4.0') }), ctx(p)).value).toBe('3.5 - 4.0');
    expect(answerField(field({ label: 'Are you legally authorized to work in the United States?', options: opts('Yes, I am', 'No, I am not') }), ctx(p)).value).toBe('Yes, I am');
    expect(yesNoMeaning('Yes - I will require sponsorship')).toBe('yes');
    expect(yesNoMeaning('Decline to self-identify')).toBe('decline');
    expect(degreeMeaning('Currently pursuing a bachelor’s')).toEqual({ level: 'bachelor', status: 'in_progress' });
    expect(yearRange('Class of 2027')).toEqual({ lo: 2027, hi: 2027 });
    expect(gpaRange('3.5+')).toEqual({ lo: 3.5, hi: 4 });
    expect(pickByMeaning('gpa', '3.7', opts('3.0 and above', '3.5 and above'))).toBeNull(); // overlapping buckets: never a guess
    expect(pickByMeaning('country', 'United States', opts('United States of America', 'Other (International)'))?.label).toBe('United States of America');
  });

  it('derives the country from a US state or a +1 phone, never overwriting yours', () => {
    const p = fakeProfile();
    expect(derivedCountry({ ...p, contact: { ...p.contact, state: 'TX', country: '' } })).toEqual({ value: 'United States', derived: true });
    expect(derivedCountry({ ...p, contact: { ...p.contact, state: '', phone: '+1 555 0100', country: '' } })).toEqual({ value: 'United States', derived: true });
    expect(derivedCountry({ ...p, contact: { ...p.contact, state: 'Ontario', phone: '+44 20 0000', country: '' } })).toBeNull();
    expect(derivedCountry({ ...p, contact: { ...p.contact, state: 'TX', country: 'Testland' } })).toEqual({ value: 'Testland', derived: false });
  });
});

describe('Application answers (the question bank)', () => {
  it('one answer covers every wording: catalog id, exact wording, or a close non-sensitive variant', () => {
    let bank = upsertBank([], { key: 'q:are you a collector', question: 'Are you a collector?', answer: 'No', wordings: ['are you a collector'], sensitive: false });
    bank = upsertBank(bank, { key: 'student_visa', question: 'F-1 status', answer: 'Yes', wordings: [], sensitive: true });
    const p = { ...fakeProfile(), answerBank: bank };
    expect(findBankEntry(p, normalizeLabel('Are you a collector?'), null, false)?.how).toBe('exact');
    const rate = upsertBank(bank, { key: 'q:are you comfortable with a paid internship at this hourly rate', question: 'Hourly rate OK?', answer: 'Yes', wordings: [], sensitive: false });
    const similar = findBankEntry({ ...p, answerBank: rate }, normalizeLabel('Are you comfortable with the hourly rate for this paid internship?'), null, false);
    expect(similar).toMatchObject({ how: 'similar', entry: { key: 'q:are you comfortable with a paid internship at this hourly rate' } });
    const visa = answerField(field({ label: 'Are you on an F-1 visa?' }), ctx(p));
    expect(visa).toMatchObject({ value: 'Yes', source: 'memory', canonicalId: 'student_visa' });
    // Sensitive wordings never match a bank entry by similarity.
    const sens = upsertBank([], { key: 'q:do you hold dual citizenship', question: 'Dual citizenship?', answer: 'No', wordings: [], sensitive: true });
    expect(findBankEntry({ ...fakeProfile(), answerBank: sens }, normalizeLabel('Do you currently hold dual citizenship?'), null, true)).toBeNull();
  });

  it('flags sensitive catalog questions even when the old regex list misses them', () => {
    expect(fieldFlags({ label: 'Are you a US Person under ITAR?', options: yesNo, section: 'main', type: 'select' })).toMatchObject({ sensitive: true });
    expect(fieldFlags({ label: 'DEPT® Privacy Statement', options: opts('I hereby agree and accept'), section: 'main' })).toMatchObject({ attestation: true });
    expect(normalizeQuestion('Please select your gender (optional)*').norm).toBe('gender');
  });
});
