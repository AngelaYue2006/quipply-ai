import type { CheckedFit, FitChecklist, MatchResult } from '../shared/match';
import type { Fact } from './facts';

export type IgnoredItem = NonNullable<MatchResult['ignored']>[number];

export function normalizeForQuote(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/[•·▪●]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A quote is found when every part between "..." ellipses appears in the haystack. */
function found(quote: string, haystack: string): boolean {
  const parts = quote
    .split(/\.\.\.|…/)
    .map(normalizeForQuote)
    .map((p) => p.replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => haystack.includes(p));
}

/** "[X1.b2]" or " x1.B2 " -> "X1.b2", the form buildFacts uses. */
const normalizeId = (id: string) => id.trim().replace(/^\[|\]$/g, '').replace(/^([a-z])/, (c) => c.toUpperCase()).replace(/\.([A-Z])/g, (_, c: string) => `.${c.toLowerCase()}`);

/**
 * Every jobQuote must appear word for word in the description, and every yes/partial item must cite at least
 * one profile fact ID that exists. Cited IDs are replaced with the profile's own text, so evidence shown to you
 * is never the model's wording. Items that fail are downgraded to "unclear", so they can't move the score.
 * Unknown IDs next to valid ones are dropped silently.
 */
export function verifyQuotes(fit: FitChecklist, description: string, facts: Fact[]): { fit: CheckedFit; failed: number; ignored: IgnoredItem[] } {
  const desc = normalizeForQuote(description);
  const byId = new Map(facts.map((f) => [f.id, f]));
  let failed = 0;
  const ignored: IgnoredItem[] = [];
  const requirements = fit.requirements.map(({ evidence, ...r }) => {
    if (r.met === 'unclear') return { ...r, evidenceIds: [], profileEvidence: null };
    const cited = [...new Set(evidence.map(normalizeId))].filter((id) => byId.has(id));
    const jobOk = found(r.jobQuote, desc);
    const needsEvidence = r.met === 'yes' || r.met === 'partial';
    const evidenceOk = !needsEvidence || cited.length > 0;
    if (jobOk && evidenceOk) {
      return needsEvidence
        ? { ...r, evidenceIds: cited, profileEvidence: cited.map((id) => byId.get(id)!.text).join(' · ') }
        : { ...r, evidenceIds: [], profileEvidence: null };
    }
    failed++;
    ignored.push({
      point: r.text,
      kind: r.kind,
      claimed: r.met,
      jobQuote: r.jobQuote,
      profileEvidence: evidence.length ? `cited ${evidence.join(', ')}` : null,
      reasons: [...(jobOk ? [] : ['job_quote_not_found' as const]), ...(evidenceOk ? [] : ['evidence_not_found' as const])],
    });
    return { ...r, met: 'unclear' as const, evidenceIds: [], profileEvidence: null };
  });
  // Hard requirements are only shown for you to check, but an invented quote still shouldn't be.
  const hardRequirements = fit.hardRequirements.filter((h) => h.jobQuote.trim() !== '' && found(h.jobQuote, desc));
  return { fit: { ...fit, requirements, hardRequirements }, failed, ignored };
}
