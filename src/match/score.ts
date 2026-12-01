import { SCORE_CONFIG } from '../config';
import type { EligibilityCheck, FitChecklist, MatchResult, Verdict } from '../shared/match';
import { hardKind, RULE_LABELS, type Eligibility } from './eligibility';

type ScoreConfig = typeof SCORE_CONFIG;

export function verdictFor(score: number, cfg: ScoreConfig = SCORE_CONFIG): Exclude<Verdict, 'ineligible'> {
  if (score >= cfg.verdicts.strong) return 'strong';
  if (score >= cfg.verdicts.good) return 'good';
  if (score >= cfg.verdicts.stretch) return 'stretch';
  return 'weak';
}

type Cap = NonNullable<MatchResult['cap']>;

/**
 * Weighted share of met requirements, 0-100. Unclear items are left out. Null when nothing could be judged.
 * cap is set only when the required-items cap actually lowered the score.
 */
export function computeScore(fit: FitChecklist, cfg: ScoreConfig = SCORE_CONFIG): { score: number | null; judged: number; cap: Cap | null } {
  const judged = fit.requirements.filter((r) => r.met !== 'unclear');
  if (judged.length === 0) return { score: null, judged: 0, cap: null };
  let earned = 0;
  let total = 0;
  for (const r of judged) {
    const w = cfg.weights[r.kind];
    total += w;
    earned += w * cfg.values[r.met as 'yes' | 'partial' | 'no'];
  }
  const uncapped = Math.round((100 * earned) / total);
  const requiredNo = judged.filter((r) => r.kind === 'required' && r.met === 'no').length;
  if (requiredNo >= cfg.requiredNoCapCount && uncapped > cfg.requiredNoCap) {
    return { score: cfg.requiredNoCap, judged: judged.length, cap: { limit: cfg.requiredNoCap, requiredMissing: requiredNo, uncapped } };
  }
  return { score: uncapped, judged: judged.length, cap: null };
}

const skillChip = (r: FitChecklist['requirements'][number]) =>
  r.met === 'partial' ? { skill: r.text, have: false, partial: true } : { skill: r.text, have: r.met === 'yes' };

const modelCheck = (rule: string, status: EligibilityCheck['status'], detail: string, quote: string | null, label = RULE_LABELS[rule] ?? rule): EligibilityCheck => ({
  rule,
  label,
  status,
  detail,
  quote,
  source: 'model',
});

/**
 * Checks the model judged. Field of study is fuzzy ("CS or a related field"), so the model decides it and it
 * counts toward the score like any requirement, but it never makes a job ineligible. Hard requirements the
 * model found that no code rule handled are listed for you to check yourself.
 */
export function modelChecks(elig: Eligibility, fit: FitChecklist): EligibilityCheck[] {
  const out: EligibilityCheck[] = [];
  const fields = fit.requirements.filter((r) => r.category === 'field_of_study');
  if (!fields.length) out.push(modelCheck('field_of_study', 'not_mentioned', 'The posting doesn’t name a field of study.', null));
  for (const r of fields) {
    const you = r.profileEvidence ? ` You: “${r.profileEvidence}”.` : '';
    if (r.met === 'yes') out.push(modelCheck('field_of_study', 'pass', `${r.text}.${you}`, r.jobQuote));
    else if (r.met === 'partial') out.push(modelCheck('field_of_study', 'warn', `${r.text}: partly matches your major.${you} Lowers the score; never blocks.`, r.jobQuote));
    else if (r.met === 'no') out.push(modelCheck('field_of_study', 'warn', `${r.text}: your major doesn't look like a match. Lowers the score; never blocks.`, r.jobQuote));
    else out.push(modelCheck('field_of_study', 'unknown', `${r.text}: couldn't be judged from your profile, so it doesn't count.`, r.jobQuote));
  }
  for (const h of fit.hardRequirements) {
    const kind = hardKind(`${h.text} ${h.jobQuote}`);
    if (kind && elig.handled.has(kind)) continue;
    out.push(modelCheck('model_flag', 'warn', `${h.text}. No rule checks this; read it yourself.`, h.jobQuote || null, kind ? RULE_LABELS[kind] ?? 'Other requirement' : 'Other requirement'));
  }
  return out;
}

/** Turn eligibility + a quote-checked checklist into the result the dashboard shows. */
export function assemble(
  elig: Eligibility,
  fit: FitChecklist,
  extra: { quoteFailures: number; truncated: boolean; ignored?: MatchResult['ignored'] },
  cfg: ScoreConfig = SCORE_CONFIG,
): MatchResult {
  const { score, judged, cap } = computeScore(fit, cfg);
  // Eligibility warnings live in the checklist rows now, so they aren't repeated here.
  const warnings: string[] = [];
  if (extra.truncated) warnings.push(`Description was longer than ${cfg.descriptionCharLimit.toLocaleString()} characters and was cut.`);
  if (extra.quoteFailures > 0)
    warnings.push(`${extra.quoteFailures} item(s) quoted text that isn't in the posting or your profile, so they were ignored.`);
  if (judged < cfg.lowConfidenceBelow) warnings.push('low confidence');

  const order = { required: 0, preferred: 1 } as const;
  const skillItems = fit.requirements.filter((r) => r.category === 'skill' && r.met !== 'unclear');
  return {
    status: 'scored',
    score,
    verdict: score === null ? null : verdictFor(score, cfg),
    eligibility: { eligible: true, blockers: [], checks: elig.checks, ...(elig.overridden.length ? { overridden: elig.overridden } : {}) },
    modelChecks: modelChecks(elig, fit),
    cap,
    strengths: fit.requirements
      .filter((r) => r.met === 'yes')
      .map((r) => ({ point: r.text, evidence: { job: r.jobQuote, profile: r.profileEvidence ?? '' } })),
    gaps: fit.requirements
      .filter((r) => r.met === 'no' || r.met === 'partial')
      .sort((a, b) => order[a.kind] - order[b.kind])
      .map((r) => ({ point: r.met === 'partial' ? `${r.text} (partly)` : r.text, severity: r.kind })),
    skills: {
      required: skillItems.filter((r) => r.kind === 'required').map(skillChip),
      preferred: skillItems.filter((r) => r.kind === 'preferred').map(skillChip),
    },
    summary: fit.summary || null,
    warnings,
    basis: { judged, total: fit.requirements.length },
    ignored: extra.ignored ?? [],
  };
}
