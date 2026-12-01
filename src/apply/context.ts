import { z } from 'zod';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applyContextAnswers } from '../db/schema';
import type { LlmClient } from '../llm/client';
import { loadPrompt, structured } from '../llm/structured';
import type { FormField, PlannedField } from '../shared/apply';
import type { Profile } from '../shared/profile';
import { derivedCountry } from './catalog';
import { contextKey } from './context-key';

/**
 * Contextual answers (brief 05, decision 10): for situational multiple-choice questions the catalog can't answer
 * from your profile ("In which of the mentioned locations are you currently located?" with London / Amsterdam), one
 * model call, started by your click, picks one of the field's own options or "not applicable", from a WHITELIST of
 * non-sensitive facts only. Code checks the option exists word for word; the answer is marked "AI-chosen, review",
 * and automatic submit refuses it unless Settings › Applying allows AI-chosen answers. Never for sensitive or
 * attestation questions, and never for free text.
 */

export const CONTEXT_PROMPT_VERSION = 'apply-context@1';
/** Questions per call: one click, one call. */
export const MAX_CONTEXT_QUESTIONS = 30;
const MAX_OPTIONS = 40;

/** Catalog questions whose answer is situational: when your profile value fits none of the options, the model may pick. */
const CONTEXTUAL_CATALOG = new Set(['location', 'city', 'state', 'country']);
const OPTION_TYPES = new Set(['select', 'multiselect', 'radio', 'checkbox']);

export const ContextResponse = z.object({
  answers: z.array(
    z.object({
      ref: z.string(),
      option: z.string().nullable(),
      notApplicable: z.boolean(),
      notAFit: z.boolean(),
      reason: z.string(),
    }),
  ),
});
export type ContextResponse = z.infer<typeof ContextResponse>;

/** The only profile values that ever reach the model in the apply path. Nothing else: no name, contact, links, school, GPA, work authorization or EEO. */
export type ContextFacts = {
  city: string;
  state: string;
  country: string;
  relocate: string;
  remotePreference: string;
  graduationDate: string;
  earliestStart: string;
  targetTerms: string[];
  currentStudent: string;
};

export function contextFacts(p: Profile, now = Date.now()): ContextFacts {
  const grad = p.education[0]?.graduation ?? '';
  const [y, m] = grad.split('-').map(Number);
  const student = grad ? (new Date(y!, (m ?? 6) - 1, 28).getTime() >= now ? 'yes' : 'no') : '';
  const relocate = p.standardAnswers.relocate || (p.preferences.relocate === 'some' ? 'depends on the location' : p.preferences.relocate);
  return {
    city: p.contact.city.trim(),
    state: p.contact.state.trim(),
    country: derivedCountry(p)?.value ?? '',
    relocate,
    remotePreference: p.preferences.remoteOk ? 'open to remote work' : '',
    graduationDate: grad,
    earliestStart: p.standardAnswers.earliestStart || p.standardAnswers.internshipStart,
    targetTerms: p.preferences.terms,
    currentStudent: student,
  };
}

/** Whether a planned field may get a contextual answer. */
export function contextEligible(f: Pick<PlannedField, 'type' | 'options' | 'sensitive' | 'attestation' | 'status' | 'canonicalId' | 'source'>): boolean {
  if (f.sensitive || f.attestation || !OPTION_TYPES.has(f.type) || f.options.length === 0) return false;
  if (f.status === 'answered' && f.source !== 'agent') return false;
  if (f.status !== 'needs_input' && f.status !== 'answered') return false;
  return !f.canonicalId || CONTEXTUAL_CATALOG.has(f.canonicalId);
}

/** Text from a job site, fenced as data; fence markers inside it are removed so it can't close the fence. */
const fence = (s: string) => `<data>\n${s.replace(/<\/?data>/gi, '')}\n</data>`;

export type ContextItem = { ref: string; label: string; norm: string; options: FormField['options'] };

export function buildContextRequest(items: ContextItem[], facts: ContextFacts): string {
  const qs = items.map((i) => ({ ref: i.ref, question: i.label, options: i.options.slice(0, MAX_OPTIONS).map((o) => o.label) }));
  return [
    'Facts about the applicant (the only facts you have):',
    JSON.stringify(facts),
    '',
    'Questions (ref, question, options):',
    fence(JSON.stringify(qs)),
  ].join('\n');
}

export type ContextOutcome = { asked: number; chosen: number; notApplicable: number; rejected: number; notAFit: number };

/**
 * One model call for these questions (deduplicated by question + options). Each validated answer is stored by
 * question + options, so every job with the same question picks it up on its next plan. Your click starts it.
 */
export async function suggestContextAnswers(db: Db, llm: { client: LlmClient; model: string }, profile: Profile, all: ContextItem[]): Promise<ContextOutcome> {
  const byKey = new Map<string, ContextItem>();
  for (const i of all) {
    const k = contextKey(i.norm, i.options);
    if (!byKey.has(k)) byKey.set(k, { ...i, ref: `q${byKey.size + 1}` });
  }
  const items = [...byKey.entries()].slice(0, MAX_CONTEXT_QUESTIONS);
  const out: ContextOutcome = { asked: items.length, chosen: 0, notApplicable: 0, rejected: 0, notAFit: 0 };
  if (items.length === 0) return out;
  const res = await structured({
    db,
    client: llm.client,
    action: 'apply_context',
    model: llm.model,
    promptVersion: CONTEXT_PROMPT_VERSION,
    system: loadPrompt(CONTEXT_PROMPT_VERSION),
    userText: buildContextRequest(
      items.map(([, i]) => i),
      contextFacts(profile),
    ),
    schema: ContextResponse,
    maxTokens: 3000,
  });
  for (const [key, item] of items) {
    const a = res.data.answers.find((x) => x.ref === item.ref);
    if (!a) continue;
    // Code decides: the option must be one of this field's own options, word for word.
    const option = a.option === null || a.notApplicable ? null : (item.options.find((o) => o.label.trim() === a.option!.trim())?.label ?? undefined);
    if (option === undefined) {
      out.rejected++;
      continue;
    }
    if (option === null) out.notApplicable++;
    else out.chosen++;
    if (a.notAFit) out.notAFit++;
    const values = { contextKey: key, label: item.label, option, reason: a.reason.trim().slice(0, 200) || 'no reason given', notAFit: a.notAFit, model: res.model, promptVersion: CONTEXT_PROMPT_VERSION };
    db.insert(applyContextAnswers).values(values).onConflictDoUpdate({ target: applyContextAnswers.contextKey, set: { ...values, updatedAt: Date.now() } }).run();
  }
  return out;
}

/** Forget an AI-chosen answer (you answered it yourself, or want it asked again). */
export function clearContextAnswer(db: Db, key: string) {
  db.delete(applyContextAnswers).where(eq(applyContextAnswers.contextKey, key)).run();
}
