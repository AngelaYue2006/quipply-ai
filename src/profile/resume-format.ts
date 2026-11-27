import type { Db } from '../db/client';
import type { AppConfig } from '../config';
import type { LlmClient } from '../llm/client';
import { loadPrompt, structured } from '../llm/structured';
import { ResumeDraft, normalizeDraft } from './resume-draft';

export const FORMAT_PROMPT_VERSION = 'resume-format@1';

export type FormatChange = { label: string; before: string; after: string };
export type FormatReport = {
  model: string;
  promptVersion: string;
  /** Formatting changes that kept the content identical, so they were applied. */
  changed: FormatChange[];
  /** Changes that altered content (words, numbers or symbols), so the original was kept. */
  rejected: FormatChange[];
  /** Set when the formatting call failed; the draft is then the unformatted import. */
  error: string | null;
};

/**
 * The content of a string with formatting removed: lowercase letters and digits from any script,
 * the symbols that carry meaning (% ~ + $ # & @) and decimal points between digits.
 * Two strings with the same key differ only in formatting: spacing, case, dashes, bullets,
 * quotes, commas or periods.
 */
export function contentKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/(\d)\.(?=\d)/g, '$1·')
    .replace(/[^\p{L}\p{N}%~+$#&@·]/gu, '');
}

/**
 * Take the model's formatted draft only where it kept the content identical.
 * Starts from the original, so locked fields (dates, URLs, email, phone, GPA, degree and employment
 * type, current) are never taken from the model, and a section whose entry count changed is kept as is.
 */
export function mergeFormatted(original: ResumeDraft, formatted: ResumeDraft): { draft: ResumeDraft; changed: FormatChange[]; rejected: FormatChange[] } {
  const draft: ResumeDraft = structuredClone(original);
  const changed: FormatChange[] = [];
  const rejected: FormatChange[] = [];

  const field = (label: string, before: string, after: string | undefined, apply: (v: string) => void) => {
    if (after === undefined) return;
    const next = after.trim();
    if (next === before) return;
    if (contentKey(next) === contentKey(before)) {
      apply(next);
      changed.push({ label, before, after: next });
    } else rejected.push({ label, before, after: next });
  };

  // Same length: check item by item, so one reworded bullet doesn't block the others.
  // Different length: bullets were split or joined, so compare the whole list.
  const list = (label: string, itemLabel: string, before: string[], after: string[] | undefined, apply: (v: string[]) => void) => {
    if (!after) return;
    const next = after.map((s) => s.trim()).filter(Boolean);
    if (next.length === before.length) {
      const out = [...before];
      next.forEach((v, i) => field(`${label} · ${itemLabel} ${i + 1}`, before[i]!, v, (x) => (out[i] = x)));
      apply(out);
      return;
    }
    const b = before.join('\n');
    const a = next.join('\n');
    if (contentKey(a) === contentKey(b)) {
      apply(next);
      changed.push({ label: `${label} · ${itemLabel}s (split or joined)`, before: b, after: a });
    } else rejected.push({ label: `${label} · ${itemLabel}s`, before: b, after: a });
  };

  const entries = <T>(section: string, before: T[], after: T[] | undefined, each: (b: T, a: T, i: number) => void) => {
    if (!after) return;
    if (after.length !== before.length) {
      rejected.push({
        label: section,
        before: `${before.length} entries`,
        after: `${after.length} entries (the model added or removed entries, so this section was left as imported)`,
      });
      return;
    }
    before.forEach((b, i) => each(b, after[i]!, i));
  };

  for (const k of ['firstName', 'middleName', 'lastName', 'preferredName'] as const) {
    field(`Name · ${k}`, original.identity[k], formatted.identity?.[k], (v) => (draft.identity[k] = v));
  }
  for (const k of ['street', 'city', 'state', 'country'] as const) {
    field(`Contact · ${k}`, original.contact[k], formatted.contact?.[k], (v) => (draft.contact[k] = v));
  }
  entries('Links', original.links.other, formatted.links?.other, (b, a, i) =>
    field(`Link ${i + 1} · label`, b.label, a.label, (v) => (draft.links.other[i]!.label = v)),
  );

  entries('Education', original.education, formatted.education, (b, a, i) => {
    const name = b.school || `Education ${i + 1}`;
    const d = draft.education[i]!;
    field(`${name} · school`, b.school, a.school, (v) => (d.school = v));
    for (const k of ['majors', 'minors', 'coursework', 'honors'] as const) list(name, k.replace(/s$/, ''), b[k], a[k], (v) => (d[k] = v));
  });

  entries('Experience', original.experience, formatted.experience, (b, a, i) => {
    const name = b.company || b.title || `Experience ${i + 1}`;
    const d = draft.experience[i]!;
    field(`${name} · company`, b.company, a.company, (v) => (d.company = v));
    field(`${name} · title`, b.title, a.title, (v) => (d.title = v));
    field(`${name} · location`, b.location, a.location, (v) => (d.location = v));
    list(name, 'bullet', b.bullets, a.bullets, (v) => (d.bullets = v));
    list(name, 'skill', b.skills, a.skills, (v) => (d.skills = v));
  });

  entries('Projects', original.projects, formatted.projects, (b, a, i) => {
    const name = b.name || `Project ${i + 1}`;
    const d = draft.projects[i]!;
    field(`${name} · name`, b.name, a.name, (v) => (d.name = v));
    field(`${name} · role`, b.role, a.role, (v) => (d.role = v));
    list(name, 'bullet', b.bullets, a.bullets, (v) => (d.bullets = v));
    list(name, 'skill', b.skills, a.skills, (v) => (d.skills = v));
  });

  for (const k of ['languages', 'frameworks', 'tools', 'domains'] as const) {
    list('Skills', k.replace(/s$/, ''), original.skills[k], formatted.skills?.[k], (v) => (draft.skills[k] = v));
  }

  return { draft, changed, rejected };
}

/**
 * Second pass after a resume import: a model reformats the draft by the rubric in
 * src/llm/prompts/resume-format@1.md, then code keeps only changes that left the content identical.
 * Never throws: on failure the original draft comes back with the error in the report.
 */
export async function formatDraft(db: Db, cfg: AppConfig, client: LlmClient, draft: ResumeDraft): Promise<{ draft: ResumeDraft; report: FormatReport }> {
  const base = { model: cfg.formatModel, promptVersion: FORMAT_PROMPT_VERSION };
  try {
    const result = await structured({
      db,
      client,
      action: 'resume_format',
      model: cfg.formatModel,
      promptVersion: FORMAT_PROMPT_VERSION,
      system: loadPrompt(FORMAT_PROMPT_VERSION),
      userText: `Reformat this resume JSON:\n${JSON.stringify(draft, null, 2)}`,
      schema: ResumeDraft,
    });
    const merged = mergeFormatted(draft, result.data);
    return { draft: normalizeDraft(merged.draft), report: { ...base, model: result.model, changed: merged.changed, rejected: merged.rejected, error: null } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { draft, report: { ...base, changed: [], rejected: [], error: message } };
  }
}
