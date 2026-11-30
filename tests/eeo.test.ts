import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { answerField, eeoMeaning } from '../src/apply/answers';
import { parseGreenhouseForm } from '../src/apply/forms';
import type { FormField } from '../src/shared/apply';
import { fakeProfile } from './helpers';

// The EEOC block as served live (2026-11-29), labels and options only.
const COMPLIANCE = JSON.parse(readFileSync('fixtures/apply/greenhouse-compliance.json', 'utf8'));
const fields = parseGreenhouseForm({ questions: [], compliance: COMPLIANCE });
const byKey = (k: string) => fields.find((f) => f.key === k)!;

const DISABILITY: FormField = {
  key: 'disability_status',
  label: 'Disability Status',
  type: 'select',
  required: false,
  section: 'demographic',
  options: ['I do not want to answer', 'No, I do not have a disability and have not had one in the past', 'Yes, I have a disability, or have had one in the past'].map((l) => ({ label: l, value: l })),
};

const withAnswers = (sa: Partial<ReturnType<typeof fakeProfile>['standardAnswers']>) => {
  const p = fakeProfile();
  return { profile: { ...p, standardAnswers: { ...p.standardAnswers, ...sa } }, company: 'Acme', hasResume: true, memory: null };
};

describe('reading the EEOC block', () => {
  it('adds gender, race and veteran fields, plus the page-only Hispanic/Latino question before race', () => {
    expect(fields.map((f) => f.key)).toEqual(['veteran_status', 'hispanic_ethnicity', 'race', 'gender']);
    expect(fields.every((f) => f.section === 'demographic' && !f.required)).toBe(true);
    expect(byKey('veteran_status').label).toBe('Veteran Status');
    expect(byKey('hispanic_ethnicity').options.map((o) => o.label)).toEqual(['Yes', 'No', 'Decline To Self Identify']);
  });
});

describe('EEO answers from your profile', () => {
  it('sorts differently worded options into the same meaning', () => {
    expect(eeoMeaning('veteran', 'I identify as a protected veteran')).toBe('yes');
    expect(eeoMeaning('veteran', 'I identify as one or more of the classifications of a protected veteran')).toBe('yes');
    expect(eeoMeaning('veteran', 'I am not a protected veteran')).toBe('no');
    expect(eeoMeaning('disability', 'No, I do not have a disability')).toBe('no');
    expect(eeoMeaning('disability', 'Yes, I have a disability, or have had one in the past')).toBe('yes');
    expect(eeoMeaning('gender', "I don't wish to answer")).toBe('decline');
    expect(eeoMeaning('race', 'Decline To Self Identify')).toBe('decline');
    expect(eeoMeaning('race', 'Asian')).toBeNull(); // race values are matched as text, never by guesswork
  });

  it("picks the form's own wording for your answer", () => {
    const ctx = withAnswers({ veteran: 'I identify as a protected veteran', disability: 'No, I do not have a disability', gender: 'Decline to answer', race: 'Asian', hispanic: 'No' });
    expect(answerField(byKey('veteran_status'), ctx)).toMatchObject({ value: 'I identify as one or more of the classifications of a protected veteran', source: 'profile', sensitive: true });
    expect(answerField(DISABILITY, ctx).value).toBe('No, I do not have a disability and have not had one in the past');
    expect(answerField(byKey('gender'), ctx).value).toBe('Decline To Self Identify');
    expect(answerField(byKey('race'), ctx).value).toBe('Asian');
    expect(answerField(byKey('hispanic_ethnicity'), ctx).value).toBe('No');
  });

  it('answers Hispanic/Latino from your race answer when you left it empty, and otherwise leaves it', () => {
    expect(answerField(byKey('hispanic_ethnicity'), withAnswers({ hispanic: '', race: 'Hispanic or Latino' })).value).toBe('Yes');
    expect(answerField(byKey('hispanic_ethnicity'), withAnswers({ hispanic: '', race: 'Asian' }))).toMatchObject({ value: null, status: 'blank' });
  });
});
