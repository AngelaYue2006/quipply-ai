import { describe, expect, it } from 'vitest';
import { llmCalls, resumeImports } from '../src/db/schema';
import { FakeLlmClient } from '../src/llm/client';
import { ResumeDraft, normalizeDraft } from '../src/profile/resume-draft';
import { contentKey, formatDraft, mergeFormatted } from '../src/profile/resume-format';
import { getImportReview, importFromResume, saveResume } from '../src/profile/resumes';
import { writeProfile } from '../src/profile/service';
import { fakeProfile, fixture, testConfig, testDb } from './helpers';

const RECORDED = fixture('resume-import/recorded-response.json');
const FAKE_PDF = Buffer.from('%PDF-1.4\n% fake resume for tests\n%%EOF\n');
const draft = () => normalizeDraft(ResumeDraft.parse(JSON.parse(RECORDED)));

/** A clearly fake draft with the kind of damage PDF extraction leaves behind. */
function messy(): ResumeDraft {
  const d = draft();
  d.experience[0]!.company = 'Acme Widgets';
  d.experience[0]!.bullets = ['• Built REST APIs in TypeScript serving 2k requests per minute.', '- Wrote Python scripts to clean sen- sor data', 'Cut p95 latency ~40%'];
  d.projects = [{ name: 'Tiny Compiler–Toy Language', role: '', start: '', end: '', bullets: ['Wrote a compiler in Rust'], skills: ['Rust'], link: '' }];
  return d;
}

describe('contentKey', () => {
  it('ignores formatting: bullets, dashes, case, spacing, quotes, trailing periods and broken words', () => {
    expect(contentKey('• Built REST APIs.')).toBe(contentKey('Built REST APIs'));
    expect(contentKey('clean sen- sor data')).toBe(contentKey('clean sensor data'));
    expect(contentKey('AggieMatch–Roommate')).toBe(contentKey('AggieMatch – Roommate'));
    expect(contentKey('Texas’s')).toBe(contentKey("Texas's"));
  });

  it('keeps content: decimal points, meaningful symbols and every letter or digit', () => {
    expect(contentKey('GPA 3.91')).not.toBe(contentKey('GPA 391'));
    expect(contentKey('~90 days')).not.toBe(contentKey('90 days'));
    expect(contentKey('C++')).not.toBe(contentKey('C'));
    expect(contentKey('600+ students')).not.toBe(contentKey('600 students'));
    expect(contentKey('Built APIs')).not.toBe(contentKey('Developed APIs'));
  });
});

describe('mergeFormatted', () => {
  it('applies formatting-only changes and reports them', () => {
    const original = messy();
    const formatted = structuredClone(original);
    formatted.experience[0]!.bullets = ['Built REST APIs in TypeScript serving 2k requests per minute', 'Wrote Python scripts to clean sensor data', 'Cut p95 latency ~40%'];
    formatted.projects[0]!.name = 'Tiny Compiler – Toy Language';
    const { draft: out, changed, rejected } = mergeFormatted(original, formatted);
    expect(out.experience[0]!.bullets).toEqual(formatted.experience[0]!.bullets);
    expect(out.projects[0]!.name).toBe('Tiny Compiler – Toy Language');
    expect(changed.map((c) => c.label)).toEqual(['Acme Widgets · bullet 1', 'Acme Widgets · bullet 2', 'Tiny Compiler–Toy Language · name']);
    expect(rejected).toEqual([]);
  });

  it('rejects any field whose words, numbers or symbols changed, and keeps the original', () => {
    const original = messy();
    const formatted = structuredClone(original);
    formatted.experience[0]!.bullets[0] = 'Developed REST APIs in TypeScript serving 2,000 requests per minute';
    formatted.experience[0]!.bullets[2] = 'Cut p95 latency 40%'; // dropped "~"
    formatted.experience[0]!.bullets[1] = 'Wrote Python scripts to clean sensor data'; // fine
    const { draft: out, changed, rejected } = mergeFormatted(original, formatted);
    expect(out.experience[0]!.bullets).toEqual([original.experience[0]!.bullets[0], 'Wrote Python scripts to clean sensor data', 'Cut p95 latency ~40%']);
    expect(changed).toHaveLength(1);
    expect(rejected.map((r) => r.label)).toEqual(['Acme Widgets · bullet 1', 'Acme Widgets · bullet 3']);
  });

  it('never takes locked fields from the model', () => {
    const original = messy();
    const formatted = structuredClone(original);
    formatted.experience[0]!.start = '1999-01';
    formatted.contact.email = 'someone-else@example.com';
    formatted.education[0]!.gpa = '4.0';
    const { draft: out } = mergeFormatted(original, formatted);
    expect(out.experience[0]!.start).toBe(original.experience[0]!.start);
    expect(out.contact.email).toBe(original.contact.email);
    expect(out.education[0]!.gpa).toBe(original.education[0]!.gpa);
  });

  it('accepts bullets split or joined when the content is identical', () => {
    const original = draft();
    original.experience[0]!.bullets = ['Built REST APIs in TypeScript • Wrote Python scripts'];
    const formatted = structuredClone(original);
    formatted.experience[0]!.bullets = ['Built REST APIs in TypeScript', 'Wrote Python scripts'];
    const { draft: out, changed } = mergeFormatted(original, formatted);
    expect(out.experience[0]!.bullets).toEqual(['Built REST APIs in TypeScript', 'Wrote Python scripts']);
    expect(changed[0]!.label).toMatch(/split or joined/);
  });

  it('leaves a section untouched when the model adds or removes entries', () => {
    const original = draft();
    const formatted = structuredClone(original);
    formatted.experience.pop();
    const { draft: out, rejected } = mergeFormatted(original, formatted);
    expect(out.experience).toEqual(original.experience);
    expect(rejected[0]!.label).toBe('Experience');
  });
});

describe('formatDraft and the import flow', () => {
  it('keeps the unformatted draft and records the error when the formatting call fails', async () => {
    const db = testDb();
    const original = messy();
    const { draft: out, report } = await formatDraft(db, testConfig(), new FakeLlmClient([new Error('rate limited')]), original);
    expect(out).toEqual(original);
    expect(report.error).toBe('rate limited');
  });

  it('runs after the import call, uses the format model, and stores the report for review', async () => {
    const db = testDb();
    const cfg = testConfig();
    writeProfile(db, fakeProfile());
    const { id: resumeId } = await saveResume(db, cfg, { filename: 'resume.pdf', bytes: FAKE_PDF });
    const imported = draft();
    const formatted = structuredClone(imported);
    formatted.experience[0]!.bullets = formatted.experience[0]!.bullets.map((b) => b.replace(/\.$/, '') + '.'); // add periods: formatting only
    formatted.experience[0]!.bullets[0] = 'Invented a new claim';
    const client = new FakeLlmClient([RECORDED, JSON.stringify(formatted)]);

    const { id } = await importFromResume(db, cfg, client, resumeId);
    expect(client.requests[1]!.model).toBe(cfg.formatModel);
    expect(client.requests[1]!.documents ?? []).toHaveLength(0);
    expect(db.select().from(llmCalls).all().map((c) => c.action)).toEqual(['resume_import', 'resume_format']);

    const stored = db.select().from(resumeImports).get()!;
    expect(stored.draft.experience[0]!.bullets[0]).toBe(imported.experience[0]!.bullets[0]); // invented claim rejected
    const review = getImportReview(db, id);
    expect(review.formatReport!.rejected.map((r) => r.after)).toContain('Invented a new claim');
    expect(review.formatReport!.changed.length).toBeGreaterThan(0);
  });
});
