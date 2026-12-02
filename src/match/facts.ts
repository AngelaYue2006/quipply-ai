import type { Profile } from '../shared/profile';

/** One citable piece of the profile. The text is built by code from profile values only. */
export type Fact = { id: string; text: string };

const range = (start: string, end: string, current = false) => {
  const to = current ? 'present' : end;
  return start || to ? `${start || '?'} – ${to || '?'}` : '';
};
const join = (parts: (string | false | null | undefined)[], sep = ', ') => parts.filter(Boolean).join(sep);

/**
 * The profile as a numbered list of facts the model cites by ID ("X1.b2", "S4") instead of quoting text.
 * Paraphrased or invented evidence can't pass: an ID either exists or it doesn't, and the text shown as
 * evidence is always the profile's own.
 *
 * IDs: E<n> education, E<n>.c<k> coursework, E<n>.h<k> honors; X<n> experience, X<n>.b<k> bullet,
 * X<n>.s its skills; P<n> project, P<n>.b<k> bullet, P<n>.s its skills; S<n> a skill.
 */
export function buildFacts(p: Pick<Profile, 'education' | 'experience' | 'projects' | 'skills'>): Fact[] {
  const out: Fact[] = [];
  p.education.forEach((e, i) => {
    const id = `E${i + 1}`;
    const degree = join([e.degreeType, e.majors.length ? `in ${e.majors.join(' and ')}` : ''], ' ');
    const minors = e.minors.length ? `minor in ${e.minors.join(' and ')}` : '';
    const gpa = e.gpa ? `GPA ${e.gpa}${e.gpaScale ? `/${e.gpaScale}` : ''}` : '';
    const dates = e.graduation ? `graduation ${e.graduation}` : '';
    out.push({ id, text: join([degree, minors, e.school && `at ${e.school}`, dates, gpa]) });
    e.coursework.forEach((c, k) => out.push({ id: `${id}.c${k + 1}`, text: `Coursework: ${c}` }));
    e.honors.forEach((h, k) => out.push({ id: `${id}.h${k + 1}`, text: `Honor: ${h}` }));
  });
  p.experience.forEach((x, i) => {
    const id = `X${i + 1}`;
    const role = join([x.title, x.company && `at ${x.company}`], ' ');
    out.push({ id, text: join([role, x.employmentType, x.location, range(x.start, x.end, x.current)]) });
    x.bullets.forEach((b, k) => out.push({ id: `${id}.b${k + 1}`, text: b }));
    if (x.skills.length) out.push({ id: `${id}.s`, text: `Skills used at ${x.company || x.title}: ${x.skills.join(', ')}` });
  });
  p.projects.forEach((pr, i) => {
    const id = `P${i + 1}`;
    out.push({ id, text: join([`Project: ${pr.name}`, pr.role, range(pr.start, pr.end)]) });
    pr.bullets.forEach((b, k) => out.push({ id: `${id}.b${k + 1}`, text: b }));
    if (pr.skills.length) out.push({ id: `${id}.s`, text: `Skills used in ${pr.name}: ${pr.skills.join(', ')}` });
  });
  let n = 0;
  for (const [category, items] of Object.entries(p.skills)) {
    for (const s of items) {
      n++;
      out.push({ id: `S${n}`, text: `Skill (${category.replace(/s$/, '')}): ${s.name}${s.level ? `, ${s.level}` : ''}` });
    }
  }
  return out;
}

/** How the facts appear in the prompt: one per line, ID in square brackets. */
export function renderFacts(facts: Fact[]): string {
  return facts.map((f) => `[${f.id}] ${f.text}`).join('\n');
}
