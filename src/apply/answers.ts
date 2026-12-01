import type { AnswerSource, AnswerValue, FieldStatus, FieldType, FormField, FormOption } from '../shared/apply';
import { DECLINE } from '../shared/profile';
import { findBankEntry, bankKeyFor } from './bank';
import { CATALOG, matchCatalog, type CanonicalQuestion, type CatalogMatch, type RuleAnswer, type RuleCtx } from './catalog';
import { isDecline, pickByMeaning, type OptionKind } from './options';

export { eeoMeaning, type EeoKind } from './options';
export type { RuleCtx, RuleAnswer } from './catalog';

/**
 * The answer ladder (no model): the catalog's profile rules, then your Application answers (one answer per unique
 * question, every wording), then an answer you saved for the exact same question, then an AI-chosen option you asked
 * for (non-sensitive questions with options only, marked for review); anything left is blank (optional) or waits for
 * you (required). Work authorization, sponsorship and EEO answers come only from your profile or from you.
 */

/** Lowercase, collapse spaces, drop required marks and trailing punctuation, and swap the company name for {company}. */
export function normalizeLabel(label: string, company = ''): string {
  // Unchanged since ladder@1: it's the storage key of saved answers and question rows.
  let s = label.toLowerCase().replace(/[✱*]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const c = company.trim().toLowerCase();
  if (c.length >= 2) s = s.split(c).join('{company}');
  return s.replace(/\s+/g, ' ').replace(/[\s:?.!]+$/g, '').trim();
}

const SENSITIVE =
  /authori[sz]ed to work|work authori[sz]ation|legally (?:eligible|authori[sz]ed|able|permitted)|right to work|eligib\w* (?:to|for) (?:work|employment)|employment eligibility|work permit|sponsor|visa|citizen|green card|permanent resident|asylee|refugee|\bcpt\b|\bopt\b|\bead\b|\bf-?1\b|\bj-?1\b|h-?1b|clearance|export control|itar\b|embargo|sanction|national of|u\.?s\.? person|gender|race|racial|ethnic|hispanic|latin|veteran|disab|transgender|\btrans\b|sexual orientation|lgbt|queer|pronoun|criminal|convict|felon|misdemeanor/;
/**
 * Statements made on your behalf: certifications, signatures, consents (background checks, texts, marketing),
 * policies (privacy, AI use) and "I am at least 18" worded as a statement. The app never answers or ticks these.
 */
const ATTESTATION =
  /\bi (?:certify|attest|acknowledge|agree|consent|understand|confirm|affirm|authori[sz]e|have read)\b|\bi hereby\b|\bi(?: am|'m) (?:at least|over) (?:18|eighteen)\b|signature|\bsign(?:ed)? (?:here|below)|electronic(?:ally)? sign|privacy (?:policy|notice|statement)|terms (?:and|&) conditions|\bconsent\b|\backnowledg(?:e|ement)\b|background (?:check|screening|investigation)|(?:\bsms\b|text messag\w*)[^.]{0,60}\b(?:consent|agree|opt|receive|updates?)\b|\b(?:consent|agree|opt|receive)\b[^.]{0,60}(?:\bsms\b|text messag)|marketing (?:communication|email|message)|\bopt[- ]in\b|by (?:checking|clicking|submitting|signing)\b|true(?:,)? (?:and|&) (?:correct|accurate|complete)|accurate (?:and|&) complete|did you use (?:ai|artificial)|\bai tools?\b.*(?:application|resume)|(?:\bai\b|artificial intelligence)[^.]{0,40}\bpolicy\b/;
/** Options that make a vague question ("Please select one") a work-authorization question. */
const OPTION_SENSITIVE = /sponsor|\bvisa\b|citizen|green card|permanent resident|authori[sz]ed to work|work authori[sz]ation|h-?1b|security clearance/;
/** Options that are statements ("I understand…", "I consent"). Narrower than labels: "Text message" as a referral source isn't one. */
const OPTION_ATTESTATION = /\bi (?:certify|attest|acknowledge|agree|consent|understand|confirm|affirm|authori[sz]e|have read)\b|\bi hereby\b|\bconsent\b|\bopt[- ]in\b/;

export const isSensitive = (norm: string) => SENSITIVE.test(norm);
export const isAttestation = (norm: string) => ATTESTATION.test(norm);

/**
 * Whether a field is sensitive or an attestation, judged from its question AND its options: a generic label whose
 * options mention sponsorship is a work-authorization question, and an option like "I consent" is an attestation.
 * A question the catalog files as sensitive (F-1 status, export control) is sensitive too.
 */
export function fieldFlags(f: Pick<FormField, 'label' | 'options' | 'section'> & { type?: FieldType }, company = ''): { sensitive: boolean; attestation: boolean } {
  const norm = normalizeLabel(f.label, company);
  const opts = f.options.map((o) => normalizeLabel(o.label, company));
  const attestation = isAttestation(norm) || opts.some((o) => OPTION_ATTESTATION.test(o));
  const catalogSensitive = !attestation && matchCatalog(norm, f.type ?? 'text')?.entry.sensitivity === 'sensitive';
  return {
    sensitive: isSensitive(norm) || catalogSensitive || f.section === 'demographic' || opts.some((o) => OPTION_SENSITIVE.test(o)),
    attestation,
  };
}

// ---------- option matching ----------

const DECLINE_GROUP = [
  DECLINE.toLowerCase(),
  'decline to self-identify',
  'decline to self identify',
  "i don't wish to answer",
  'i do not wish to answer',
  'prefer not to say',
  'prefer not to answer',
  'i prefer not to answer',
  'i prefer not to say',
  'decline',
];
const SYNONYMS: string[][] = [
  ['yes', 'y', 'true'],
  ['no', 'n', 'false'],
  ['male', 'man'],
  ['female', 'woman'],
  DECLINE_GROUP,
];

const low = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDeclineWord = (s: string) => DECLINE_GROUP.includes(low(s)) || /\b(decline|prefer not|don't wish|do not wish)\b/.test(low(s)) || isDecline(s);

/**
 * Map a stored value onto a field's options: exact, case-insensitive, synonyms, then whole-word
 * "starts with" / "contains". More than one candidate, or none, is no match: never a guess.
 */
export function matchOption(value: string, options: FormOption[]): FormOption | null {
  const v = low(value);
  if (!v) return null;
  const exact = options.filter((o) => o.label === value);
  if (exact.length === 1) return exact[0]!;
  const ci = options.filter((o) => low(o.label) === v);
  if (ci.length === 1) return ci[0]!;
  const group = SYNONYMS.find((g) => g.includes(v)) ?? (isDeclineWord(v) ? DECLINE_GROUP : undefined);
  if (group) {
    const syn = options.filter((o) => group.includes(low(o.label)) || (group === DECLINE_GROUP && isDeclineWord(o.label)));
    if (syn.length === 1) return syn[0]!;
    if (syn.length > 1) return null;
  }
  const word = new RegExp(`(^|[^a-z0-9])${escapeRe(v)}($|[^a-z0-9])`);
  const starts = options.filter((o) => low(o.label).startsWith(v) && word.test(low(o.label)));
  if (starts.length === 1) return starts[0]!;
  if (starts.length > 1) return null;
  const contains = options.filter((o) => word.test(low(o.label)));
  return contains.length === 1 ? contains[0]! : null;
}

// ---------- profile rules (generated from the catalog) ----------

type Rule = { id: string; types?: FieldType[]; answer: CanonicalQuestion['answer'] };

/** Every catalog entry as a rule, by id (the agent names rules by these ids). */
export const PROFILE_RULES: Rule[] = CATALOG.map((e) => ({ id: e.id, types: e.types, answer: e.answer }));

/** The catalog entry a question is (tiers 1-3), from its v1-normalized label. */
export function findRule(norm: string, f: Pick<FormField, 'type'>): Rule | null {
  return matchCatalog(norm, f.type)?.entry ?? null;
}

// ---------- the ladder ----------

/** canonicalId: the catalog question it is. groupKey: what "one unique question" means (catalog id, bank key or wording). */
export type FieldAnswer = { value: AnswerValue | null; source: AnswerSource; status: FieldStatus; note: string; canonicalId?: string; groupKey?: string; aiChosen?: boolean };

const OPTION_TYPES = new Set(['select', 'multiselect', 'radio', 'checkbox']);
/** "If you selected other, please specify" — only shown by the page when needed. */
const FOLLOW_UP = /^if (you )?(selected|chose|answered|picked) ['"]?(other|yes)|please specify$|^if (other|yes)\b/;

export function fitToField(value: AnswerValue, f: FormField, candidates: string[] = [], kind?: OptionKind, meaningOf?: string): { value: AnswerValue | null; note?: string } {
  if (!OPTION_TYPES.has(f.type) || f.options.length === 0) return { value: Array.isArray(value) ? value.join(', ') : value };
  if (Array.isArray(value)) {
    const picked = value.map((v) => matchOption(v, f.options));
    if (picked.some((p) => !p)) return { value: null, note: `no option matches "${value[picked.findIndex((p) => !p)]}"` };
    return { value: picked.map((p) => p!.label) };
  }
  const wrap = (m: FormOption) => ({ value: f.type === 'multiselect' ? [m.label] : m.label });
  // By meaning first when the rule says what kind of answer it is (degree status, year ranges, GPA buckets, yes/no).
  if (kind) {
    const m = pickByMeaning(kind, meaningOf ?? value, f.options);
    if (m) return wrap(m);
  }
  for (const w of [value, ...candidates]) {
    const m = matchOption(w, f.options);
    if (m) return wrap(m);
  }
  return { value: null, note: `no option matches "${value}"` };
}

/** An option the model chose for this exact question and options, when you asked it to (see context.ts). */
export type ContextChoice = { option: string | null; reason: string; notAFit: boolean };

export type LadderCtx = RuleCtx & { memory: AnswerValue | null; context?: ContextChoice | null };

/** Which unique question a field is: its catalog entry (tiers 1-3), else its bank entry, else its own wording. */
export function classifyField(f: Pick<FormField, 'label' | 'type'>, ctx: Pick<RuleCtx, 'profile' | 'company'>, sensitive: boolean): { match: CatalogMatch | null; groupKey: string; bankKey: string | null } {
  const norm = normalizeLabel(f.label, ctx.company);
  const match = matchCatalog(norm, f.type);
  if (match) return { match, groupKey: match.entry.id, bankKey: match.entry.id };
  const bank = findBankEntry(ctx.profile, norm, null, sensitive);
  const key = bank?.entry.key ?? bankKeyFor(norm);
  return { match: null, groupKey: key, bankKey: key };
}

export function answerField(f: FormField, ctx: LadderCtx): FieldAnswer & { sensitive: boolean; attestation: boolean } {
  const norm = normalizeLabel(f.label, ctx.company);
  const { sensitive, attestation } = fieldFlags(f, ctx.company);
  const { match, groupKey } = classifyField(f, ctx, sensitive);
  const ids = { ...(match ? { canonicalId: match.entry.id } : {}), groupKey };
  const unanswered = (note: string): FieldAnswer => ({ value: null, source: 'none', status: f.required ? 'needs_input' : 'blank', note, ...ids });
  const done = (a: FieldAnswer) => ({ ...a, ...ids, sensitive, attestation });

  if (f.type === 'hidden') return done({ value: null, source: 'none', status: 'auto', note: 'set by the page' });
  if (FOLLOW_UP.test(norm)) return done({ value: null, source: 'none', status: 'blank', note: 'follow-up; filled only if the page shows it' });
  // Certifications, consents and policies are statements only you make: never answered, not even from a saved answer.
  if (attestation) return done(unanswered('attestation (a statement, consent or policy); you tick or answer it yourself on the form'));

  // 1. The catalog's profile rule.
  let ruleNote = '';
  const rule = match?.entry ?? null;
  if (rule && (!rule.types || rule.types.includes(f.type))) {
    const r: RuleAnswer = rule.answer(ctx, f, norm);
    if (r.value !== null) {
      const fit = fitToField(r.value, f, r.candidates, r.kind, r.meaningOf);
      if (fit.value !== null) return done({ value: fit.value, source: 'profile', status: 'answered', note: `from ${r.note}` });
      ruleNote = fit.note ?? '';
    } else ruleNote = r.note;
  }

  // 2. Your Application answers: one answer for every wording of this question.
  const bank = findBankEntry(ctx.profile, norm, match?.entry.id ?? null, sensitive);
  if (bank) {
    const fit = fitToField(bank.entry.answer, f, [], 'yesno');
    if (fit.value !== null) {
      const how = bank.how === 'similar' ? ' (a close wording)' : '';
      return done({ value: fit.value, source: 'memory', status: 'answered', note: `from Application answers › ${bank.entry.question}${how}` });
    }
    ruleNote = fit.note ? `Application answers: ${fit.note}` : ruleNote;
  }

  // 3. An answer you saved for this exact question (before Application answers existed).
  if (ctx.memory !== null) {
    const fit = fitToField(ctx.memory, f);
    if (fit.value !== null) return done({ value: fit.value, source: 'memory', status: 'answered', note: 'your saved answer' });
    ruleNote = fit.note ? `saved answer: ${fit.note}` : ruleNote;
  }

  // 4. An option the model chose from a short list of non-sensitive facts, when you asked it to. Marked for review.
  if (ctx.context && !sensitive && OPTION_TYPES.has(f.type)) {
    const c = ctx.context;
    if (c.option) {
      const opt = f.options.find((o) => o.label === c.option);
      if (opt) {
        const fit = c.notAFit ? ' · this posting may not fit you' : '';
        return done({ value: f.type === 'multiselect' ? [opt.label] : opt.label, source: 'agent', status: 'answered', aiChosen: true, note: `AI-chosen, review: ${c.reason}${fit}` });
      }
    } else {
      ruleNote = `AI found no option that applies: ${c.reason}${c.notAFit ? ' · this posting may not fit you (a warning, not a blocker)' : ''}`;
    }
  }

  // 5. Nothing answers it. Long answers always wait for you (no model writes them).
  if (f.type === 'textarea' && !rule) return done(unanswered('written answer; needs you'));
  return done(unanswered(ruleNote || 'no profile field or saved answer for this question'));
}
