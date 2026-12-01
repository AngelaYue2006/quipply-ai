import { describe, expect, it } from 'vitest';
import { canonicalSkill, extractSkillMentions, hasSkill, keywordProfile, profileSkillSet, skillsIn } from '../src/jobs/skills';
import { buildCard, keywordCacheStats, keywordMatch, KEYWORD_WEIGHTS } from '../src/jobs/cards';
import { fakeProfile } from './helpers';

/** The tech and skills dictionary, read by code: whole words, aliases, context-only words, sections. Offline. */

const names = (text: string) => skillsIn(text);

describe('skill extraction', () => {
  it('matches whole words only', () => {
    expect(names('Experience with JavaScript')).toEqual(['JavaScript']);
    expect(names('Experience with JavaScript')).not.toContain('Java');
    expect(names('Our goal is to go further at Google')).toEqual([]);
    expect(names('Experience with Java and Python')).toEqual(['Java', 'Python']);
  });

  it('keeps punctuation inside C++, C#, .NET and Node.js', () => {
    expect(names('Strong C++/Python skills')).toEqual(['C++', 'Python']);
    expect(names('Some (C#) and .NET work')).toEqual(['C#', '.NET']);
    expect(names('We use Node.js and node.js daily')).toEqual(['Node.js']);
    expect(names('ASP.NET Core')).toEqual(['.NET']);
  });

  it('maps aliases to one name (JS = JavaScript, Postgres = PostgreSQL, k8s = Kubernetes)', () => {
    expect(names('JS, Postgres and k8s')).toEqual(['JavaScript', 'PostgreSQL', 'Kubernetes']);
    expect(names('CI/CD pipelines, golang')).toEqual(['CI/CD', 'Go']);
    expect(names('scikit-learn and PyTorch')).toEqual(['scikit-learn', 'PyTorch']);
  });

  it('takes Go, R and C only with the exact case and in a skills context', () => {
    expect(names('Programming in Go or Rust')).toEqual(['Go', 'Rust']);
    expect(names('Ready to go the extra mile')).toEqual([]);
    expect(names('Series C funded, Go team!')).toEqual([]);
    expect(names('Languages such as C and R')).toEqual(['C', 'R']);
    expect(names('Experience with C/C++')).toEqual(['C', 'C++']);
    // lowercase "go" is the verb even next to a skill
    expect(names('Python devs go fast')).toEqual(['Python']);
  });

  it('never matches inside a word or across a line break', () => {
    expect(names('Reactive programming')).toEqual([]);
    expect(names('machine\nlearning')).toEqual([]);
    expect(names('machine learning')).toEqual(['Machine learning']);
  });

  it('reads required and preferred from the sections, and inline "preferred"', () => {
    const text = ['About the role', 'You will use Docker daily.', '', 'Requirements', '- Python and SQL', '- Kafka experience preferred', '', 'Nice to have', '- Terraform', '- Python again'].join('\n');
    const m = extractSkillMentions(text);
    expect(m.filter((x) => x.kind === 'required').map((x) => x.name)).toEqual(['Python', 'SQL']);
    expect(m.filter((x) => x.kind === 'preferred').map((x) => x.name)).toEqual(['Kafka', 'Terraform']);
    expect(m.filter((x) => x.kind === 'mentioned').map((x) => x.name)).toEqual(['Docker']);
  });

  it('a 50 KB description is read quickly (no backtracking)', () => {
    const big = 'Experience with Python, C++, k8s and machine learning; strong communication. '.repeat(700);
    const t = performance.now();
    extractSkillMentions(big);
    expect(performance.now() - t).toBeLessThan(250);
  });
});

describe('your skills', () => {
  it('collects profile skills, experience and project skills, canonicalized', () => {
    const set = profileSkillSet(fakeProfile());
    expect(hasSkill(set, 'PostgreSQL')).toBe(true);
    expect(hasSkill(set, 'Node.js')).toBe(true); // from an experience entry
    expect(hasSkill(set, 'Rust')).toBe(true); // from a project
    expect(hasSkill(set, 'Kubernetes')).toBe(false);
    expect(canonicalSkill('postgres')).toBe('postgresql');
    expect(canonicalSkill('Golang')).toBe('go');
  });

  it('the keyword profile adds degrees, majors and the resume text', () => {
    const { set } = keywordProfile(fakeProfile(), 'Built dashboards in Tableau. Comfortable with Excel.');
    expect(hasSkill(set, "Bachelor's")).toBe(true);
    expect(hasSkill(set, 'Computer Science')).toBe(true);
    expect(hasSkill(set, 'Tableau')).toBe(true);
    expect(hasSkill(set, 'Excel')).toBe(true);
  });
});

describe('keyword match', () => {
  const kp = (resume = '') => keywordProfile(fakeProfile(), resume);
  const text = ['Requirements', '- Python and Kubernetes', '', 'Nice to have', '- Terraform', '- PostgreSQL'].join('\n');

  it('weights required terms above preferred ones', () => {
    // required: Python (have), Kubernetes (missing); preferred: Terraform (missing), PostgreSQL (have)
    const m = keywordMatch({ jobId: 9001, text, fetchedAt: 1, profile: kp() })!;
    const w = KEYWORD_WEIGHTS;
    expect(m.pct).toBe(Math.round((100 * (w.required + w.preferred)) / (2 * w.required + 2 * w.preferred)));
    expect(m.required).toEqual({ matched: 1, total: 2 });
    expect(m.preferred).toEqual({ matched: 1, total: 2 });
    expect(m.matched).toEqual(['Python', 'PostgreSQL']);
    expect(m.missing).toEqual(['Kubernetes', 'Terraform']);
    // Having the required one you lacked moves the match more than having a preferred one.
    const withReq = keywordMatch({ jobId: 9002, text, fetchedAt: 1, profile: kp('Kubernetes in production') })!;
    const withPref = keywordMatch({ jobId: 9003, text, fetchedAt: 1, profile: kp('Terraform modules') })!;
    expect(withReq.pct).toBeGreaterThan(withPref.pct);
  });

  it('is cached per description and keyword set, and recomputed when either changes', () => {
    const before = { ...keywordCacheStats };
    keywordMatch({ jobId: 9010, text, fetchedAt: 5, profile: kp() });
    keywordMatch({ jobId: 9010, text, fetchedAt: 5, profile: kp() });
    expect(keywordCacheStats.misses - before.misses).toBe(1);
    expect(keywordCacheStats.hits - before.hits).toBe(1);
    keywordMatch({ jobId: 9010, text, fetchedAt: 5, profile: kp('Terraform') }); // your resume changed
    keywordMatch({ jobId: 9010, text: `${text}\n- Go programming`, fetchedAt: 6, profile: kp('Terraform') }); // description changed
    expect(keywordCacheStats.misses - before.misses).toBe(3);
  });

  it('"BS or MS": with one degree level, the others are not counted missing', () => {
    const m = keywordMatch({ jobId: 9030, text: ['Requirements', '- Pursuing a BS or MS in Computer Science'].join('\n'), fetchedAt: 1, profile: kp() })!;
    expect(m.missing).toEqual([]);
    expect(m.pct).toBe(100);
  });

  it('is null without a description', () => {
    expect(keywordMatch({ jobId: 9020, text: null, fetchedAt: null, profile: kp() })).toBeNull();
  });
});

describe('card details', () => {
  it('has pay and the top requirements (eligibility boilerplate last); the stack chips wait for an AI score', () => {
    const text = ['Requirements', '- Currently pursuing a BS in Computer Science', '- Experience with React and TypeScript', '- Strong CSS', '', 'Nice to have', '- Figma', '', 'Pay: $30 - $35 per hour'].join('\n');
    const { card } = buildCard({ jobId: 9100, text, fetchedAt: 1, match: null, profileSkills: profileSkillSet(fakeProfile()) });
    expect(card!.salary).toBe('$30–35/hr');
    expect(card!.requirements[0]).toBe('Experience with React and TypeScript');
    expect(card!.requirements).toHaveLength(3);
    // Without an AI score the card shows the keyword match instead of stack chips.
    expect(card!.skills).toBeNull();
    const kw = keywordMatch({ jobId: 9103, text, fetchedAt: 1, profile: keywordProfile(fakeProfile(), '') })!;
    expect(kw.matched).toEqual(expect.arrayContaining(['React', 'TypeScript']));
    expect(kw.missing).toEqual(expect.arrayContaining(['CSS', 'Figma']));
    expect(kw.preferred).toEqual({ matched: 0, total: 1 });
  });

  it('uses the match checklist when the job is scored', () => {
    const match = {
      status: 'scored' as const, score: 70, verdict: 'good' as const, eligibility: { eligible: true, blockers: [] }, strengths: [], gaps: [], summary: null, warnings: [],
      skills: { required: [{ skill: 'Proficiency in Python', have: true }, { skill: 'Experience with ML frameworks such as PyTorch', have: false }], preferred: [{ skill: 'Agile/Scrum', have: false }] },
    };
    const { card } = buildCard({ jobId: 9101, text: 'Some description without sections.', fetchedAt: 1, match, profileSkills: profileSkillSet(fakeProfile()) });
    // "ML" counts here: the same item names PyTorch.
    expect(card!.skills).toMatchObject({ basis: 'match', required: ['Python', 'Machine learning', 'PyTorch'], preferred: ['Agile'] });
  });

  it('is null without a description', () => {
    expect(buildCard({ jobId: 9102, text: null, fetchedAt: null, match: null, profileSkills: new Set() }).card).toBeNull();
  });
});
