# Brief 05: A profile-based answer system that survives wording variations

## 1. Goal

The user's words: "form answer fixes should be on profile and try to systematically have a good system in order to be able to answer slight word variations".

Replace the growing pile of regexes in `PROFILE_RULES` with a **canonical question catalog** and a **tiered matcher**, move the answers to the Profile (so a missing answer is fixed once, in the Profile, not per form), and close the coverage gaps measured on Nov 30: 117 live Greenhouse and Lever forms, 2,445 fields, only **54% auto-answered**.

## 2. Current state

- **Answer ladder** (`src/apply/answers.ts`): `normalizeLabel(label, company)` (lowercase, collapse spaces, strip required marks and trailing punctuation, company -> `{company}`); `PROFILE_RULES` (first matching regex wins; each `{ id, test, types?, answer(ctx, f, norm) }`); `SENSITIVE`, `ATTESTATION` regexes and `fieldFlags()` (judges label **and** options); `matchOption()` (exact, case-insensitive, `SYNONYMS` for yes/no/male/female/decline, whole-word starts-with/contains; ambiguous = no match); `eeoMeaning(kind, text)` for gender/hispanic/veteran/disability; `fitToField()`; `answerField()` = rules, then an exact-question saved answer (`apply_answers` keyed by `apply_questions.normalizedLabel`), then blank/needs you. Planner version `ladder@3` in `src/apply/service.ts` (`PLANNER_VERSION`); plans recompute when profile, answers or version change (`refreshPlan`).
- **Model fallback** (`src/apply/agent.ts`, Lever agent; brief 07 generalizes it): `plainLadder()` sets `askModel` only for non-sensitive, non-attestation, non-file fields with no matching rule; the model returns only a **source** (profile rule id from `RULE_MEANING`, saved answer id, one of the field's options, or needs_you), never a value; `resolveMapping()` validates. `NOT_OFFERED` lists rules the model may never name. Prompt `src/llm/prompts/apply-map@3.md`. There is **no cache** of those mappings yet (design doc "AG4").
- **Profile model** (`src/shared/profile.ts`): `Contact` has `street, city, state, postalCode, country` (all empty for the user); `Links` has linkedin/github/portfolio/`other[]`; `StandardAnswers`: `over18, earliestStart, fullTerm, heardAbout, gender, hispanic, race, veteran, disability` (**no** sexual orientation, transgender, relocate/on-site/commute/desired compensation answers; `Preferences` has `relocate` and `minPay`); `Identity.pronouns`. UI: `web/src/pages/profile/sections.tsx` (`SectionForm`, `ContactSection`, `StandardAnswersSection`, ...) and `fields.tsx`.
- **Resume import** (`src/profile/resume-draft.ts`, prompt `src/llm/prompts/resume-import@1.md`): the schema has `contact.city/state/country`, but rule 2 says "Never guess ... addresses", and the recorded fixture (`fixtures/resume-import/recorded-response.json`) returns empty city/state. The user's real resume has city and state in the header; import didn't extract them (**bug**). `src/pdf.ts` exists (PDF text) and can feed a code-side fallback.
- **Coverage gaps measured Nov 30** (rule gaps and bugs to fix):
  - work-authorization wording variants (~35 fields): "US citizen or green card", "legally eligible", "proof of authorization", CPT/F-1, export compliance, sanctioned countries;
  - "Do you identify as transgender?" and LGBTQ questions match the **gender** rule (it tries "Male"); sexual orientation has no profile field;
  - "race if not Hispanic" gets the Hispanic answer (the `hispanic` rule's `/hispanic|latin[oax]/` comes before `race`);
  - logistics: relocate, on-site N days, commute, start dates / internship dates, desired compensation;
  - address fields (street, city, state, zip, country);
  - "previously employed at {company}" and "relatives employed";
  - option misses: graduation year select; degree status "Bachelor's" vs "Bachelor's (in progress)";
  - label variants: "What is your full legal name?", "Website/Portfolio", "Other URL", "Twitter URL", "Github Link";
  - restrictive covenants; cover letter (172 occurrences, 8 required); "resume text" and "cover letter text" textareas that are alternatives to a file upload.
  - Profile fields empty for the user: city/state/country/street/zip, GitHub, portfolio, heardAbout, pronouns.
- **Hard rules (unchanged):** sensitive questions (work auth, sponsorship, citizenship, EEO, attestations) are answered only by code rules from the profile, **never** by the model; profile values never go to a model, except the whitelist in section 4.F; attestations are never answered.

## 3. Design decisions

1. **Canonical question catalog in code, data-driven.** `src/apply/catalog/` with one file per area (`identity.ts`, `address.ts`, `links.ts`, `education.ts`, `work-auth.ts`, `eeo.ts`, `logistics.ts`, `employment-history.ts`, `documents.ts`). Each entry:
   ```ts
   type CanonicalQuestion = {
     id: string;                                // 'work_auth.us_authorized'
     sensitivity: 'none' | 'sensitive' | 'attestation';
     types?: FieldType[];
     phrasings: string[];                       // normalized example phrasings (also test fixtures)
     patterns: RegExp[];                        // regex families on the normalized label
     answer: (ctx: RuleCtx, f: FormField) => RuleAnswer; // profile field or standard answer
     optionKind?: OptionKind;                   // how to map the answer onto this field's options
     needs: string[];                           // profile paths it reads, for the coverage panel
   };
   ```
   `PROFILE_RULES` is generated from the catalog, so existing rule ids (`first_name`, `sponsorship`, ...) keep working in saved mappings and in `RULE_MEANING` (agent.ts keeps its guard that every rule is described or listed in `NOT_OFFERED`).
2. **Normalization pipeline v2** (`normalizeLabelV2`, pure, in `src/apply/normalize.ts`; `normalizeLabel` remains the storage key so saved answers keep working): lowercase; unify quotes/dashes; strip required marks; replace company with `{company}` and role titles with `{role}`; drop parenthetical help ("(select all that apply)", "(optional)"); strip leading politeness and question frames ("please", "kindly", "do you", "are you", "have you", "will you", "can you", "would you", "what is your", "your"); strip punctuation; remove stopwords; sort nothing yet. Output both `norm` (string) and `tokens` (set). Frames matter for **polarity**: "are you authorized without sponsorship" vs "will you require sponsorship" must stay distinct, so negation/polarity cue words (`without`, `not`, `require`, `need`, `no longer`) are **kept** as tokens and also recorded as `polarity` hints used by the answer functions.
3. **Tiered matching (first hit wins), cached per normalized label:**
   1. **Exact canonical** (norm equals a catalog phrasing, after pipeline v2).
   2. **Regex families** (`patterns`), ordered by specificity; a field with options also checks `optionsSignals` (as `fieldFlags` does) so "Please select one" with sponsorship options is work-auth.
   3. **Token-set similarity** against all phrasings of non-attestation entries: Jaccard on token sets, plus a required-token check per entry (`mustHave: ['sponsor']`). Accept only when top score >= 0.8 **and** the margin over the runner-up >= 0.15, otherwise treat as unmatched. For `sensitive` entries, tier 3 may only *route* to a code rule; it never answers an attestation, and a sensitive catch with two close candidates becomes needs-you (never a guess).
   4. **Existing LLM source-mapping** (`agent.ts`) only for `sensitivity: 'none'` fields that nothing above matched. Its result is cached (see 5).
4. **Sensitivity is decided by tiers 1-3 and `fieldFlags()`, never by the model.** The catalog marks classes. Add to `SENSITIVE`: `transgender|trans\b|lgbt|queer|sexual orientation|gender identity|cpt|f-?1|opt|stem opt|sanction|embargo|export` (check that `\bopt\b` does not collide with "opt-in", which is an attestation). Statements stay attestations.
5. **Mapping cache** (table `apply_mappings`: `normalized_label unique`, `canonical_id`, `source` ('rule' | 'agent'), `tier`, `plannerVersion`, `createdAt`, `confirmedByUser`). Only non-sensitive agent mappings are cached; rule/regex hits aren't cached (they're free). Bumping the catalog version invalidates agent-sourced rows. A cache hit skips the model call (the "AG4" item in `docs/general-applier.md`).
6. **Option matching by meaning** (`src/apply/options.ts`), extending `matchOption`/`eeoMeaning`:
   - kinds: `yesno`, `decline`, `gender`, `hispanic`, `race`, `veteran`, `disability`, `orientation`, `transgender`, `degree_level`, `degree_status`, `year`, `range`, `country`, `state`.
   - Each maps text -> a normalized meaning; the answer's meaning picks the single option with the same meaning, else no match (never a guess).
   - Degree: "Bachelor's" / "Bachelor of Science" / "BS" / "Bachelor's (in progress)" / "Currently pursuing a bachelor's" / "Undergraduate": use education `graduation` (future => `in_progress`, past => `completed`) to prefer the matching status option; if both exist and status is known, pick by status, otherwise no match.
   - Year selects: graduation year; and ranges ("2027", "2026-2027", "Class of 2027", "2027 or later") via numeric range parsing.
   - GPA buckets ("3.5-4.0", ">= 3.5", "3.0 and above"): numeric containment; ambiguous overlap -> no match.
   - Yes/no wording variants ("Yes, I am", "No, I am not", "Yes - I will require sponsorship").
7. **Answers live in the Profile.** New or extended fields (all optional; `''` = unanswered, so unanswered shows as "needs input" not a guess):
   - `contact`: reuse street/city/state/postalCode/country; add helper text; add `county`? (no; skip).
   - `links`: add `twitter`; `other[]` already exists (map "Other URL", "Website/Portfolio" to portfolio then other[0]).
   - `standardAnswers`: add `sexualOrientation` (free text + decline), `transgender` ('yes' | 'no' | 'decline' | ''), `relocate` ('yes' | 'no' | 'depends'), `onsiteDays` (string, e.g. "5"), `commute` ('yes'|'no'), `internshipStart`/`internshipEnd` (YYYY-MM-DD, separate from `earliestStart`), `desiredCompensation` (string), `relativesEmployed` ('yes'|'no'; "Are any relatives employed by {company}?" answered only when the list is the user's own answer; default empty means ask), `restrictiveCovenants` ('yes'|'no' for "subject to a non-compete/non-solicit"), `coverLetterPolicy` ('skip' | 'upload' | 'text'; see 4.E).
   - **Derived by code, not stored:** `previouslyEmployedAt(company)` from `experience[].company` fuzzy match on normalized company names ("Have you previously worked at {company}?"); `country` = "United States" when `contact.state` is a US state/DC/territory code or the phone starts with `+1` (applied at answer time and offered as a one-click fill in the Profile; never overwrite a user value).
   - Schema change: bump `Profile` zod defaults only (JSON-stored, no DB migration), but add `profileSchemaVersion` handling if one exists (check `src/profile/service.ts`). Profile edits already bump the profile `version` and re-plan locally.
8. **Resume import fix**: new prompt `resume-import@2.md` (version bump per the change recipe): state explicitly that a header line "City, ST" or "City, State" gives `contact.city` and `contact.state` (copy as written, expand nothing), and that a country is left empty unless written. Add a **code-side fallback** in `src/profile/resume-draft.ts`: if the model's city/state are empty, run a regex on the first 15 lines of `src/pdf.ts` extracted text for `^[A-Z][A-Za-z .'-]+,\s*([A-Z]{2})\b` with a US state table (`US_STATES` in `src/apply/greenhouse-fill.ts`), proposing the draft values flagged "from resume header (code)" in the review UI. The user still approves in the import review (the draft/diff UI, `ResumeImportPage.tsx`). Country is **not** read from the resume; it's derived (decision 7).
9. **Coverage panel (Profile page)**: "What your profile can answer". Source = every stored `application_forms.fields` (jobs the user prepared) plus recorded fixtures offline. For each **empty** profile field it lists the number of distinct questions (and top 3 example labels, and number of jobs) it would answer, sorted by impact, with a jump link to the field. A footer shows `answered / total` for the board. Code only; computed from `apply_questions` (`seenCount`) + `answerField` with a profile that has the field filled by a sample value (dry run).
10. **Contextual-answer step (later sub-part, behind a setting `contextualAnswers`, default off [default - user may change]):** for situational questions the catalog can't answer ("In which of the mentioned locations are you currently located?" with options like Amsterdam), one model call per form page, **only** for `sensitivity: 'none'` fields with options, **only after** all code tiers failed. The model receives the question, its options, and a **whitelist of non-sensitive facts**: `{ city, state, country, relocate, remotePreference, graduationDate, startWindow, targetTerms }` (and nothing else: no name, contact, links, work authorization, EEO, school, GPA). It must return one of the field's existing options or `not_applicable`, plus an optional `notAFit: boolean` and a short reason. Code validates (the option must exist, word for word); the answer is marked **AI-chosen, review** (`source: 'agent'`, note "AI-chosen, review"), the run's field list shows a badge, and a `notAFit` flag adds a *warning* on the job ("This posting may not fit your location"), never a blocker. Prompt `src/llm/prompts/apply-context@1.md`, routed through `src/llm/structured.ts`, logged as action `apply_context`. Auto-submit (`autoSubmitBlocker`) refuses any run that contains an unreviewed AI-chosen field.
11. **Takeover answers saved to the profile (later sub-part):** after a takeover, answers the user typed (diff between the agent's filled values and the page at the end, `src/apply/verify.ts`/`takeover.ts`) are offered "Save to profile" in the job panel. A small model call classifies each as `general` or `company_specific` (input: the question text and the **answer length only**; the classifier never sees the answer text for sensitive questions, and sensitive/attestation fields are never offered). **Code runs first:** if the answer text contains the company name (normalized) or the job title, it is company-specific without a model call. General answers go to `apply_answers` as today (exact normalized question) and, when the question matches a catalog entry with a profile field, to that profile field after the user confirms.

## 4. Implementation plan (milestones; stop for review after each)

- **A. Catalog + normalization + tiered matcher, no UI.** `normalize.ts`, `catalog/*`, `matcher.ts` (tiers 1-3), regenerate `PROFILE_RULES`; keep `answerField` signature. `PLANNER_VERSION` -> `ladder@4`. Move the 54% baseline into a script `scripts/apply-coverage.ts` that runs the ladder over every `fixtures/apply/*` form and `application_forms` in a scratch DB and prints answered/needs/blank per canonical id (offline). Record the new number in the changelog.
- **B. Option matching by meaning** (`options.ts`) replacing the inner parts of `matchOption`/`eeoMeaning` (keep both exports; the EEO tests in `tests/eeo.test.ts` must still pass). Fix the transgender/orientation/race-if-not-Hispanic bugs here: ordering and polarity ("race if not hispanic" -> race rule; "are you hispanic" -> hispanic rule).
- **C. Profile fields and UI**: schema (`src/shared/profile.ts`), sections in `web/src/pages/profile/sections.tsx` (Contact: full address with state/country helpers and "Use United States" button; Links: Twitter; Standard answers: orientation, transgender, logistics block, relatives, covenants; Experience already drives "previously employed"), `fields.tsx` for tri-state/decline controls. Note on every sensitive field: "Only used to answer forms; the app never sends this to a model."
- **D. Resume import fix** (`resume-import@2.md`, fallback, test with a new fake-person PDF text fixture). **Derived country** helper in `src/apply/derive.ts`.
- **E. Documents**: `coverLetterPolicy`; "resume text" / "cover letter text" textareas are alternatives to a file field: when a resume file field exists on the form, leave the text area blank (optional) unless required, then fill with the resume text extracted by code (`src/pdf.ts`) from the default resume; cover letter: never written by the model; `skip` leaves optional blank and reports required ones as needs-you with a clear label "Cover letter (write or upload)".
- **F. Mapping cache + coverage panel** (`apply_mappings` migration, `GET /api/profile/coverage`, `ProfilePage.tsx` panel).
- **G. Contextual answer step** (decision 10) and **H. takeover-to-profile** (decision 11), each behind its own setting and each its own review stop.
- Docs: SPEC "V2: Auto-apply" ladder section and Profile section; CHANGELOG each milestone; bump rule versions per the change recipe.

## 5. Tests

Unit (offline, no model; fixtures under `fixtures/apply/`; fake person from `tests/helpers.ts`):
- `tests/answer-variants.test.ts`: a table of `[label, options?, profile, expected]` covering every variant in section 2: all work-auth wordings (US citizen or green card, legally eligible, proof of authorization, CPT/F-1, export compliance, sanctioned countries; polarity cases), "Do you identify as transgender?" (never Male), LGBTQ and sexual orientation, "race if not Hispanic" -> race answer, relocate/on-site N days/commute/start dates/internship dates/desired compensation, address fields, "previously employed at {company}" derived from experience, relatives employed, restrictive covenants, "What is your full legal name?", "Website/Portfolio", "Other URL", "Twitter URL", "Github Link", graduation-year select, "Bachelor's" vs "Bachelor's (in progress)", GPA buckets, "resume text" and "cover letter text" textareas.
- Property-style tests: for each catalog `phrasings` entry, adding "please", a trailing "?", the company name, "(optional)" and capitalization changes still resolves to the same id (this is the "slight word variation" guarantee).
- Negative tests: attestation phrasings are never answered; two near phrasings with a polarity flip never collapse; a sensitive question with weak similarity returns needs-you, never the model; the agent's `NOT_OFFERED` set still blocks sensitive ids.
- `tests/apply-agent.test.ts` extension: a cached mapping skips the (fake) model call; sensitive fields never reach the model (spy `FakeLlmClient`).
- `tests/resume-import.test.ts`: header "College Station, TX" is extracted by the code fallback from fake text; the recorded model response is updated to `resume-import@2` shape.
- Derived country: TX -> United States; `+1` phone; foreign state/phone -> empty.
- Contextual step: validated option only; invented option rejected; whitelist contents asserted exactly (a test that serializes the request and asserts no email, phone, name, link, auth or EEO value appears); `notAFit` produces a warning only.
- Takeover save: a company-named answer is company-specific without a model call (assert zero calls); a sensitive question is never offered.

UI harness (`scripts/ui-check.ts`; seed gets empty-address profile variants and prepared forms):
- `profile-address`: Contact card shows the address fields and "Use United States" when state is a US code; edit city and Save (the existing profile-edit step pattern types a new value each run).
- `profile-standard-answers`: new fields render with tri-state controls and the sensitive note.
- `profile-coverage`: the coverage panel lists the top impact fields; clicking one scrolls to it.
- `panel-ai-chosen-badge`: mock the plan response (`mockJson`) with an `agent` field flagged AI-chosen; the badge shows.

Scenario scripts (QA agent, scratch server 4417/5273, recorded forms only, no browser):
1. Seed, open `#/profile`: the coverage panel reports the empty fields and counts from the seeded forms. Fill city/state/GitHub, Save: the counts drop and "answered on your board" rises (planner recomputes locally).
2. Open a prepared job panel: "needs you" fields that now have rules show answers with the profile source note; sensitive ones show "from Standard answers" with no AI badge.
3. Run `corepack pnpm exec tsx scripts/apply-coverage.ts`: prints per-canonical-id counts and the overall rate; the rate is >= the baseline 54% and the target below.

## 6. Acceptance criteria

- On the recorded 117-form corpus (re-recorded offline as fixtures where not already present; do not fetch live in tests), auto-answer rate rises from 54% to **>= 75%** of fields (target; the rest are essays, company-specific, and attestations that must stay unanswered), with **zero** sensitive or attestation answers coming from a model or cache.
- Every variant listed in section 2 has a passing test.
- Transgender/LGBTQ/orientation never use the gender rule; "race if not Hispanic" uses race.
- Resume import extracts city/state for the fixture; country is derived, not guessed.
- The Profile has the new fields, a working coverage panel and clear privacy notes.
- `corepack pnpm test`, typecheck, lint, UI check clean; SPEC, CHANGELOG, planner/prompt versions bumped.

## 7. Guardrails (the same in every brief; they override anything above)

- Never submit a real application. No code path you add may press Submit, Apply or Send on a job site.
- Live checks only with a scratch `DATA_DIR`, the fake person from `tests/helpers.ts` (`fakeProfile`), and every write request blocked (`guardWrites(page, { strict: true })`, `src/browser/write-guard.ts`).
- No visible or headful windows. Headless or off-screen only (`headlessOpener` / `offScreenOpener` in `src/browser/session.ts`). Never `--onscreen`.
- Never touch the user's real `data/` folder or their dev server on ports 4317 and 5173. Use a scratch server on API port 4417 and web port 5273, with the model keys blanked (see `docs/ui-review.md`, "How to run it").
- No CAPTCHA solving, ever (a CAPTCHA hands over to the user). No LinkedIn.
- Use `corepack pnpm` for everything (never bare `pnpm` or `npx`).
- Many source files use CRLF line endings. Edit with exact-match, function-replacement scripts (`s.replace(a, () => b)`, never a replacement string, because `$` patterns corrupt files). Prefer the Edit tool; check `git diff --stat` for whole-file rewrites.
- Run the full test suite only via `corepack pnpm test` (also `corepack pnpm typecheck` and `corepack pnpm lint` if those scripts exist; check `package.json`).
- Tests never hit the network or a model. Record responses as fixtures. Fixtures and tests use clearly fake people.
- Pin dependency versions exactly. Add no dependency with a native build (beyond better-sqlite3) without asking. Send no data to a new service without asking.
- Matching and eligibility rules from `CLAUDE.md` stay binding: rules in code, the model never produces a score, eligibility never depends on the model.
- Route every model call through `src/llm/`. No timers, cron jobs or background polling: every network call to a job site or model starts from a button or a script you run.
- Update `SPEC.md` and `CHANGELOG.md` (newest entry first) in the same change. Note what you verified live or against docs in the changelog.
- Do not commit. Work one milestone at a time and stop for review when the acceptance check passes.


## 8. Risks and open questions

- **Biggest risk: a wrong sensitive answer.** Tier 3 similarity never answers attestations and, for sensitive entries, requires a margin; keep the "needs you" default.
- **Regex vs similarity overlap:** ordering bugs (the `hispanic` before `race` problem) are the common failure; the catalog needs an "exclusions" list per entry (`notIf: RegExp[]`).
- **Desired compensation and relocation** are the user's business decisions; leave empty by default, never infer from `Preferences.minPay` unless the user opts in on the field ("Use my minimum pay").
- **Question for the user:** should "relatives employed" and "restrictive covenants" ever be answered automatically? Default: yes only when the user has set an explicit answer; otherwise needs-you.
- The 117-form corpus and the 54% figure came from a one-off run; milestone A must recreate it from fixtures so progress is measurable. Live re-recording (network) is a button/script the user runs, with a scratch `DATA_DIR`.
- Contextual answers send a small whitelist to a model; confirm the whitelist with the user before enabling (it is the only profile data that ever reaches a model in the apply path).
