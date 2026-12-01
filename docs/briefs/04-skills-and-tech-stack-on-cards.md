# Brief 04: Skills and tech stack on the cards

## 1. Goal

The user's words: "cards should have more details on what specifically the company looks for in terms of tech stack or skills".

Show, on the Swipe card (and reuse on the Board's job panel), the specific technologies and skills the posting asks for: required versus preferred, with the ones the user already has highlighted. Scored jobs use the match checklist; unscored jobs use code-only extraction from the description. No model call is added.

## 2. Current state

- **Swipe card** (`web/src/pages/SwipePage.tsx`): `SwipeCard` renders company, title, location/term/category badges, the score block, eligibility blockers, then `DetailsBlock` (only for the top card) showing "KEY REQUIREMENTS" as up to 4 bullets clamped to 2 lines each, then "Open posting". Details come from `GET /api/jobs/:id` (`JobDetail.details`, `extractDetails` in `src/jobs/details.ts`): `salary` and `requirements: string[]` (first bullets under a Requirements-like heading). No skills.
- **Card size limits** (`web/src/index.css`, `docs/ui-review.md` bugs 5-7): the stack is a fixed-height box (`.swipe-stack` 590px, `clamp(470px, calc(100dvh - 400px), 590px)` on laptops, 560px on phones); only `.swipe-details` shrinks (`flex: 0 1 auto; overflow: hidden`) and `.swipe-reqs` fades with a mask; the Skip/Interested buttons and "Open posting" must stay visible at 1440x900 and 1366x768, and no horizontal overflow at 390 px.
- **Match skills** (scored jobs): `MatchResult.skills.required|preferred: { skill, have, partial? }[]` in `src/shared/match.ts`, built from `FitChecklist.requirements` with `category: 'skill'` (the model returns the checklist; **code** computes `have`). It is available as `JobDetail.matchResult.skills` (only `JobDetail`, not `JobRow`). The Board's `web/src/pages/jobs/MatchPanel.tsx` already renders them for the panel.
- **Profile skills**: `Profile.skills` = `{ languages, frameworks, tools, domains }`, each `{ name, level }[]` (`src/shared/profile.ts`). Profile also has experience/project `skills: string[]`.
- **Unscored jobs** have no skills data at all; only `hasDescription` in `JobRow`.
- **Rules to respect:** the model never produces scores or eligibility; the profile subset sent to a model never includes more than `matchProfileSubset`. This brief adds no model call, so no profile value goes anywhere.

## 3. Design decisions

1. **One shared data shape, computed on the server, for the top card only.** Add `JobDetail.skills: JobSkills` (not `JobRow`, to keep the 2,000-row list cheap):
   ```ts
   type SkillChip = { name: string; kind: 'required' | 'preferred' | 'mentioned'; have: boolean | 'partial' | null; source: 'match' | 'description' };
   type JobSkills = { chips: SkillChip[]; basis: 'match' | 'description' | 'none'; haveCount: number; total: number };
   ```
   - `basis: 'match'`: from `matchResult.skills` (required and preferred, with `have`/`partial`) **plus** description-extracted chips not already in the checklist, as `mentioned`.
   - `basis: 'description'`: dictionary extraction only; `kind` is `required` or `preferred` when the mention sits under a Requirements/Preferred-style heading (reuse `REQ_HEADING`, `PREFERRED` in `src/jobs/details.ts`), else `mentioned`. `have` = membership in the profile skill set (see 4.).
   - `basis: 'none'`: no description; the card says "No description yet" and keeps the existing "Get details" button.
2. **Curated dictionary with aliases in code**, `src/jobs/skills-dictionary.ts`: about 300 entries `{ name, aliases, group }`, groups `language | framework | cloud | data | tool | practice`. Examples: `{ name: 'JavaScript', aliases: ['js', 'javascript', 'ecmascript'] }`, `{ name: 'C++', aliases: ['c++', 'cpp'] }`, `{ name: 'C#', aliases: ['c#', 'csharp'] }`, `{ name: 'Go', aliases: ['golang', 'go (programming)'], ambiguous: true }`, `{ name: 'PostgreSQL', aliases: ['postgres', 'postgresql'] }`, `{ name: 'Kubernetes', aliases: ['k8s'] }`, `{ name: 'CI/CD', aliases: ['ci/cd', 'continuous integration'] }`, `{ name: 'Machine learning', aliases: ['ml', 'machine learning'], ambiguous: true }`.
   - **Whole-word matching only**, case-sensitive where needed. Build one regex per alias with explicit boundaries that treat `+ # . /` as part of the token (`(?<![A-Za-z0-9])c\+\+(?![A-Za-z0-9+])`). `ambiguous` entries (Go, R, C, Rust-as-verb, "Swift", "Spark", "Ruby") match only in a skills-like context (inside a bullet that also contains another dictionary hit, or next to "programming/language/experience with/proficiency in/knowledge of"), and **case-sensitive** capitalization.
   - Never substring-match ("Java" must not match "JavaScript"; "Go" must not match "goal"); the unit tests below make this explicit.
3. **Highlight what the user has:** `have` is true when the chip name or any alias equals (case-insensitive, same alias table) a name in `profile.skills.*`, or appears in any `experience[].skills` / `projects[].skills`. Code only, no model. `partial` only comes from the checklist.
4. **Card design [default - user may change]:** inside `DetailsBlock`, above "KEY REQUIREMENTS":
   - Heading line `STACK` + a count "5 of 9 you have".
   - Required chips first (solid), then Preferred (outlined), then Mentioned (muted, only if room). Chips you have: teal with a check mark and `aria-label="X, you have this"`; missing required: amber outline; missing preferred: neutral. Max two lines of chips (about 10 chips) with a "+N more" chip that opens the job panel (`#/jobs/:id`, brief 02). The requirement bullets drop to **2 items** when chips are shown so total height stays inside the existing `.swipe-details` flex-shrink behavior.
   - Short windows (`max-height: 820px`): chips stay, requirements list hides first (CSS `display: none` under the media query already used for `.page-description`).
   - Basis note in small text: "From the match checklist" or "Found in the description" so the user knows whether a model was involved (never claim a score for description-only).
5. **Where extraction runs:** `extractSkills(text, profile, matchResult?)` in `src/jobs/skills.ts`, called from `getJobDetail` (`src/jobs/queries.ts`). It's pure and local, fast enough for one job. No DB column (derive on read), unless profiling shows a cost.
6. **Board panel reuse:** `JobPanel.tsx` shows the same chips component (`web/src/pages/jobs/SkillChips.tsx`); `MatchPanel.tsx` keeps its detailed list.

## 4. Implementation plan

1. `src/jobs/skills-dictionary.ts` (data) and `src/jobs/skills.ts` (`buildSkillRegexes`, `extractSkillMentions(text)`, `profileSkillSet(profile)`, `buildJobSkills({ text, profile, match })`). Reuse heading helpers from `src/jobs/details.ts` by exporting `REQ_HEADING`, `PREFERRED`, `isHeading`.
2. `src/shared/job.ts`: add `SkillChip`, `JobSkills`, `JobDetail.skills`.
3. `src/jobs/queries.ts` `getJobDetail`: call `buildJobSkills`.
4. `web/src/pages/jobs/SkillChips.tsx` (new, shared): props `{ skills: JobSkills; max?: number; compact?: boolean }`.
5. `SwipePage.tsx` `DetailsBlock`: render the chips; trim requirements to 2.
6. CSS in `web/src/index.css`: `.skill-chips` (flex wrap, gap 4, `max-height` of two chip rows with `overflow: hidden`), `.skill-chip`, `.have`, `.missing-required`; keep the mask-based fade rules; keep phone rules (bug 7 in the UI review).
7. Dictionary maintenance: `scripts/skills-coverage.ts` (offline) that reads `fixtures/describe/*` and `fixtures/match/description.txt` and prints extracted chips, so the user can see what the dictionary catches. (No network.)
8. SPEC "Swipe review and spreadsheets" and "Job board" updated; CHANGELOG.

## 5. Tests

Unit (offline):
- `tests/skills.test.ts`:
  - whole-word: "Java" not in "JavaScript"; "Go" not in "goal" or "Google"; "C" and "R" only in a skills context; "C++" and "C#" with punctuation boundaries ("C++/Python", "(C#)"); aliases (`k8s` -> Kubernetes, `postgres` -> PostgreSQL); case rules ("go" lowercase verb ignored, "Golang" matches).
  - required/preferred assignment from headings using the existing fixtures (`fixtures/describe/readable-posting.html`-derived text, plus a new tiny `fixtures/describe/skills-posting.txt` with Requirements and "Nice to have" sections written for this test, clearly fake company).
  - profile highlighting: `have` true for an alias of a profile skill, for a skill present only in an experience entry's `skills`; false otherwise.
  - match basis: given a `MatchResult.skills` with required have/missing/partial, chips carry them, and description-only extras appear as `mentioned`; duplicates collapse case-insensitively.
  - a 50 KB description finishes in under 50 ms (guard against catastrophic regex backtracking: no nested quantifiers; assert with `performance.now()` and a generous bound).
  - no description -> `basis: 'none'`, empty chips.
- `tests/details.test.ts` extension: `getJobDetail` returns `skills` for a stored description and a scored job (use `fixtures/match/recorded-fit.json`).
- Prove no model: `FakeLlmClient` is never called when loading a job detail (assert zero calls).

UI harness (`scripts/ui-check.ts`; `scripts/ui-seed.ts` gets one job with a description that has Python/React/AWS requirements, one scored job with checklist skills, one with no description):
- `swipe-skills`: advance to each seeded card; assert `.skill-chips` exists, the "N of M you have" text, a chip with `aria-label` containing "you have this", and that the Skip/Interested buttons are still within the viewport (the existing `visible` check at 1440x900; add a 1366x768 pass for this step).
- `swipe-skills-mobile`: 390x844: no horizontal overflow, "Open posting" visible.
- `jobs-panel-skills`: the job panel shows the same chips.

Scenario scripts (QA agent, scratch server 4417/5273):
1. In Swipe, with "Fetch details for each card" **off** (so no network), cards with stored descriptions show chips; a card without one shows "No description yet" and no chips.
2. Edit the profile skills (add "Rust"), reload Swipe: Rust chips flip to "you have" without rescoring.
3. Resize the window to 1366x768 and 390x844: nothing overlaps the buttons.
4. Compare chips on a scored job with `MatchPanel` requirements: all required checklist skills appear as chips.

## 6. Acceptance criteria

- Top card shows required/preferred/mentioned chips with "have" highlighting for scored and unscored jobs that have a description; the basis is labeled; nothing for jobs without a description.
- No model call, no network call, no profile data leaves the machine for this feature.
- Layout: buttons visible at 1440x900 and 1366x768; no overflow at 390 px; `ui-check` clean.
- Whole-word tests pass, including the ambiguous-word cases.
- `corepack pnpm test`, typecheck, lint pass; SPEC and CHANGELOG updated.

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

- **Dictionary quality** decides the feature: false positives ("Go", "R", "Swift") are worse than misses. Start conservative, grow from `scripts/skills-coverage.ts` on the user's real descriptions (run on a scratch copy; never read the real `data/` folder without the user's go-ahead).
- **Required vs preferred accuracy** for unscored jobs depends on headings; a description without headings gives only `mentioned`. The card should say so rather than guess.
- **Card density:** chips plus requirements compete for the same height. If 1366x768 breaks, drop the requirements list first (decision 4), not the buttons.
- **Open question:** also show the pay and location line more prominently? Out of scope here.
- If brief 05 adds a canonical skills catalog, share the alias table rather than keeping two.
