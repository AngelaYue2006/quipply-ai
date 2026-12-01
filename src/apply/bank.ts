import type { AnswerValue } from '../shared/apply';
import type { BankEntry, Profile } from '../shared/profile';
import { bestSimilar } from './catalog';
import { normalizeQuestion } from './normalize';

/**
 * Application answers (the question bank, Profile › Application answers): your answer to a question, kept once and
 * used for every wording of it. Catalog questions are keyed by their catalog id; other questions by "q:" plus the
 * v2-normalized question. A question matches an entry by its catalog id, by an exact wording, or (non-sensitive
 * questions only) by token-set similarity with a margin. Pure code.
 */

export const bankKeyFor = (v1norm: string) => `q:${normalizeQuestion(v1norm).norm}`;

type Indexed = { entry: BankEntry; phrasings: { norm: string; tokens: Set<string> }[] };
const indexCache = new WeakMap<BankEntry[], Indexed[]>();

function index(bank: BankEntry[]): Indexed[] {
  const hit = indexCache.get(bank);
  if (hit) return hit;
  const out = bank.map((entry) => ({
    entry,
    phrasings: [entry.key.startsWith('q:') ? normalizeQuestion(entry.key.slice(2)) : null, ...entry.wordings.map((w) => normalizeQuestion(w))].filter(
      (x): x is { norm: string; tokens: Set<string> } => x !== null,
    ),
  }));
  indexCache.set(bank, out);
  return out;
}

export type BankMatch = { entry: BankEntry; how: 'catalog' | 'exact' | 'similar'; score?: number };

/**
 * The bank entry for a question. `canonicalId`: the catalog's answer for which question it is (then only that
 * entry counts). Sensitive questions match only by catalog id or exact wording, never by similarity.
 */
export function findBankEntry(profile: Profile, v1norm: string, canonicalId: string | null, sensitive: boolean): BankMatch | null {
  const bank = profile.answerBank;
  if (bank.length === 0) return null;
  if (canonicalId) {
    const e = bank.find((b) => b.key === canonicalId);
    return e ? { entry: e, how: 'catalog' } : null;
  }
  const q = normalizeQuestion(v1norm);
  const idx = index(bank).filter((i) => i.entry.key.startsWith('q:'));
  const exact = idx.find((i) => i.phrasings.some((p) => p.norm === q.norm));
  if (exact) return { entry: exact.entry, how: 'exact' };
  if (sensitive) return null;
  const sim = bestSimilar(q.tokens, idx.filter((i) => !i.entry.sensitive));
  return sim ? { entry: sim.item.entry, how: 'similar', score: sim.score } : null;
}

/** Add or replace an entry (by key), merging wordings. Returns the new bank; never mutates. */
export function upsertBank(bank: BankEntry[], next: { key: string; question: string; answer: AnswerValue; wordings: string[]; sensitive: boolean }, now = Date.now()): BankEntry[] {
  const old = bank.find((b) => b.key === next.key);
  const wordings = [...new Set([...(old?.wordings ?? []), ...next.wordings].map((w) => w.trim()).filter(Boolean))].slice(0, 100);
  const entry: BankEntry = { key: next.key, question: old?.question || next.question, answer: next.answer, wordings, sensitive: next.sensitive || Boolean(old?.sensitive), updatedAt: now };
  return old ? bank.map((b) => (b.key === next.key ? entry : b)) : [...bank, entry];
}
