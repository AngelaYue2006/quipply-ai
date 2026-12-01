# Brief 03: Tiered deck order, scoring every eligible pulled job, and "Mark eligible anyway"

## 1. Goal

The user's words: "have tiered system for which cards to show first and make sure our pull for jobs causes scoring for all ELIGIBLE jobs pulled; non eligible can be approved and edited as eligible and still apply but should be towards bottom of deck or filterable".

Three parts:
1. Build the **Recommended order** from `docs/recommended-jobs.md` (groups Strong, Good, Likely fit not scored, Stretch, Not scored, Weak, Ineligible) and use it in the Swipe deck and the Board (a Sort menu).
2. Verify, test and harden "a pull scores every eligible new job".
3. Add a per-job user override, **Mark eligible anyway**, that lets scoring and filling proceed, ranks the job near the bottom, and is filterable.

## 2. Current state

- **Order today:** `buildDeck` in `src/shared/swipe.ts` sorts eligible first, then score (unscored last), then date. The Board (`web/src/pages/JobsPage.tsx`) opens on `useState<SortingState>([{ id: 'datePosted', desc: true }])`. `src/shared/rank.ts` does **not exist yet** (the design is only in `docs/recommended-jobs.md` sections 1, 2 and 4).
- **Pull -> scoring (verified by reading, to be proven by a test):** `POST /api/jobs/pull` (`src/server/routes/jobs.ts`) calls `ctx.queue.onPulled(summary.id)` (`src/queue/index.ts`) when setting `scoreAfterPull` is on (default on). `onPulled` selects jobs with `firstSeenPullId === pullId`, `active`, not skipped, and `liveEligibility(j, profile, null).blockers.length === 0`, then `enqueue('score', ids)`. `runScore` re-checks eligibility with the description before any model call (an ineligible job is recorded via `scoreJob` -> `ineligible()` in `src/match/matcher.ts`, no model call).
  - Gaps to check and fix: (a) jobs first seen in an **earlier** pull but still unscored (e.g. the setting was off) are only picked by **Score eligible**; (b) a job the pull **updated** (new URL/terms) is not rescored; (c) the listing-only eligibility pass can wrongly block a job a description would clear, but that direction is conservative and fine; (d) `tests/pull.test.ts` and `tests/queue.test.ts` have "a pull queues only eligible new jobs", so extend rather than duplicate; (e) the pull route returns `queued`, but `pullJobs` called from scripts doesn't enqueue (check `scripts/` and `src/jobs/pull.ts`).
- **Eligibility:** `checkEligibility` (`src/match/eligibility.ts`) returns `{ eligible, blockers, checks }`; `liveEligibility` in `src/jobs/queries.ts` runs it live on every board load, with the saved description if any. `JobRow.eligibility = { blockers, unknown, usedDescription }`. The Board's "Hide ineligible" (`filters.hideIneligible`) and the Swipe checkbox use `blockers.length`.
- **Where blockers stop things:** `matcher.ts` line ~38 (`if (!elig.eligible) return ineligible(elig)`), `queue` (`onPulled`, `scoreEligible`, `runScore`, `runFill`), `JobPanel`/`EligibilityChecklist.tsx`, `SwipePage.tsx` card, `buildDeck`.
- `prefFit` currently lives in `src/queue/index.ts` and again in `web/src/pages/jobs/filters.ts` ("Apply my preferences"); the design wants one shared copy.
- `JobRow` has no estimate fields. `jobs` has no override column. Latest migration is `0006_work_queue.sql`.

## 3. Design decisions

1. **Groups and order exactly as `docs/recommended-jobs.md`**, plus one new group:

   | # | Group | Fits when |
   | --- | --- | --- |
   | 1 | Strong | eligible (or overridden is excluded here), current score >= 80 |
   | 2 | Good | eligible, 65-79 |
   | 3 | Likely fit, not scored | eligible, no current score, `prefFit` |
   | 4 | Stretch | eligible, 50-64 |
   | 5 | Not scored | eligible, no score, not `prefFit` |
   | 6 | Weak | eligible, score < 50 |
   | 7 | **Eligible by your override** (new) | blocked by rules, you marked it eligible anyway |
   | 8 | Ineligible | a rule blocks it, no override |

   Thresholds come from `SCORE_CONFIG.verdicts` (`src/config.ts`), not hard-coded. Within a group: score desc, estimate (`skillHits`) desc, fewest unknown checks, newest. Old (stale) scores still count, with the rescore marker. Open decision 1 in the doc stays as drafted (likely-fit unscored above stretch) **[default - user may change]**.
2. **The override is the user's decision, stored per job, never set by a model or a rule.** Columns on `jobs`: `eligibility_override integer boolean default 0`, `eligibility_override_at integer`, `eligibility_override_note text default ''` (optional "why"). Setting is a button in the job panel and the swipe card ("Mark eligible anyway"), plus bulk on the board (confirm over 3, see brief 01). It is **per job, per current blockers**: store the blocker rule ids that were overridden (`eligibility_override_rules` JSON). If a *new* blocker appears later (profile change, description fetched with a new clearance requirement), the override no longer covers it and the job shows "New blocker since you overrode: ..." and reverts to Ineligible until re-confirmed. **[default - user may change]**
3. **What the override changes:** `liveEligibility` returns `eligible: true` with the covered blockers moved to a new `overridden: Blocker[]` field (they stay visible, struck through, in `EligibilityChecklist.tsx`). Therefore score/fill/queue code that tests `blockers.length` must read the *effective* blockers. Hard rules unchanged: blockers still come only from code rules (`checkEligibility`); the model never decides or overrides eligibility. The score is still computed in code; the matcher is told nothing about the override except through the eligibility result.
4. **A scoring nuance:** an overridden job is scored normally (model call allowed), but a verdict/score on a job with a hard blocker (e.g. "US citizens only") is shown with the label "You overrode: US citizens only". The score itself is unaffected. No new matcher version is needed unless `checkEligibility` output shape changes `rubric@4` results; if it does, bump `MATCHER_VERSION` per the change recipe (`rubric@5`) and note stale scores.
5. **Filtering:** Board filter "Eligibility: All / Eligible only / Overridden / Ineligible" replaces the single "Hide ineligible" checkbox (keep the checkbox as a shortcut for "Eligible only + Overridden"). Swipe gets the same three-way control; default **[default - user may change]**: ineligible jobs are *at the bottom of the deck*, not hidden; overridden jobs sit just above them.
6. **Order is computed in shared code and used by server, Board and Swipe:** `src/shared/rank.ts` (`rankGroup`, `compareRecommended`, `prefFit`, `skillHits`), pure and tested. The server adds `estimate { prefFit, skillHits }` and `rank { group, why }` to each `JobRow` in `listJobs` (free, local, like eligibility). The `why` string feeds the tooltip ("Strong match (84) - eligible - Summer 2027, Remote").
7. **Swipe deck uses the Recommended order by default with a "Newest first" switch** (decided Nov 30). The deck signature (brief 02) includes the sort and the eligibility filter. `buildDeck` takes `{ sort, eligibility }`.
8. **Pull scoring policy:** keep "score every new eligible job after a pull" (setting `scoreAfterPull`, on). Add: jobs seen in earlier pulls that are active, unscored and eligible are included only via **Score eligible** (button). Do not widen `onPulled` silently; show in the pull toast "N queued, M older eligible jobs are unscored: Score eligible" when M > 0.

## 4. Implementation plan

1. `src/shared/rank.ts` (+ `JobRow.estimate`, `JobRow.rank`, `JobRow.eligibilityOverride` in `src/shared/job.ts`). Move `prefFit` out of `src/queue/index.ts` and `web/src/pages/jobs/filters.ts` into it (both import it).
2. Migration `0007_eligibility_override.sql` (drizzle generate; see the README note on migration numbers). Update `src/db/schema.ts`.
3. `src/match/eligibility.ts`: add an input `override?: { rules: string[] }`; output `overridden`. `liveEligibility` (`src/jobs/queries.ts`) passes the job's override. `src/match/matcher.ts` uses the effective result. Add the "new blocker since override" logic and test it.
4. `src/jobs/queries.ts`: `setEligibilityOverride(db, id, on, note)` (records the current blocker rule ids), include estimate/rank in `toRow`. Routes: `POST /api/jobs/:id/eligibility-override { on, note? }`, bulk `POST /api/jobs/bulk-eligibility-override` (with `confirm`).
5. Queue (`src/queue/index.ts`): `onPulled`, `scoreEligible`, `runScore`, `runFill` already call `liveEligibility`, so they pick up the override automatically; add a test per site. Add "older eligible unscored" count to the pull response.
6. Web: Board Sort menu (Recommended default, Newest, Match score) with group headers in the table (`JobsPage.tsx`, a small `GroupHeader` row; keep tanstack sorting for column clicks); eligibility filter in `JobFilters.tsx`/`filters.ts`; override button and note in `JobPanel.tsx`/`EligibilityChecklist.tsx`; Swipe card "Mark eligible anyway" (small button under the blockers list; not draggable, `onPointerDown` stopPropagation like the "Open posting" link); badge "Eligible by your override".
7. Swipe: `buildDeck(jobs, { sort: 'recommended' | 'newest', eligibility })` in `src/shared/swipe.ts` using `compareRecommended`.
8. Docs: update `docs/recommended-jobs.md` status ("built"), the group table (group 7), SPEC (Job board, Matching: eligibility override, Work queue), CHANGELOG.

## 5. Tests

Unit / integration (offline; `tests/rank.test.ts` is already named in the design doc):
- `tests/rank.test.ts`: every group placement; thresholds follow `SCORE_CONFIG`; ties (score, skillHits, unknown checks, date); a stale score keeps its group; **an unscored "likely fit" never outranks a real Strong or Good**; Ineligible always last; overridden between Weak and Ineligible; `prefFit` cases copied from `web/src/pages/jobs/filters.ts` tests (`tests/job-filters.test.ts`).
- `tests/eligibility.test.ts` additions: override covers listed rules only; a new blocker after the override un-covers the job; the override never changes a blocker's `source` (still `rule`); no model involved.
- `tests/queue.test.ts` additions: a pull of 6 jobs (3 eligible, 2 blocked on listing, 1 blocked) queues exactly 3 scores; `scoreAfterPull: false` queues none; an overridden blocked job is scored and (if Interested) fillable; an un-overridden blocked job gets "Ineligible: ..." with **0** model calls (assert `FakeLlmClient` call count).
- `tests/swipe.test.ts`: deck order uses `compareRecommended`; `eligibility: 'eligible-only'` drops overridden and ineligible, `'all'` keeps them at the bottom.
- Route tests: override on/off round trip; bulk needs `confirm` over 25.

UI harness (`scripts/ui-check.ts`, seed in `scripts/ui-seed.ts`: add 1 blocked job, 1 overridden job, jobs with scores 90/70/55/30 and unscored ones):
- `jobs-sort-recommended`: the Sort menu opens; group headers appear in order; screenshot.
- `jobs-filter-overridden`: choose "Overridden"; only the overridden job remains.
- `panel-override`: open the blocked job, press "Mark eligible anyway", expect the badge and the struck-through blocker; press again to undo (this is a local API call only).
- `swipe-order`: first cards are the 90 and 70 scores; ineligible and overridden cards are last (read titles through `aria-label` on `article.swipe-card`, advancing with the Skip button).
- `swipe-override`: the card shows the button; pressing it does not move the card.

Scenario scripts (QA agent, scratch server 4417/5273, fill and score switches off in seed except where stated):
1. Start the scratch server with a pull fixture (FakeSource like `tests/helpers.ts` `FakeSource`, injected via the test harness or `fixtures/listings-slice.json`), press Pull jobs with `scoreAfterPull` on and a fake model response; expect `GET /api/queue` to show exactly the eligible jobs as score items, none for blocked ones.
2. Open Swipe: the first card is the highest score; cycle to the end: overridden then ineligible cards last.
3. Mark a blocked job eligible anyway; it moves from the ineligible tail to the overridden tier without a page reload on the Board.
4. Edit the profile (e.g. citizenship) so a new blocker appears on an overridden job; expect the warning and the move back to Ineligible.

## 6. Acceptance criteria

- With the seeded data, Board "Recommended" and the Swipe deck show the same tier order; the tooltip explains the placement.
- A pull queues a score for every new eligible job and none for blocked ones (test), and tells the user about older unscored eligible jobs.
- "Mark eligible anyway" is stored per job, is user-only (no model or rule sets it), lets scoring and filling run, ranks in group 7, and is filterable on Board and Swipe.
- `corepack pnpm test`, typecheck, lint, UI check clean; docs updated.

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

- **Safety:** overriding "citizenship"/"clearance" lets the user apply to jobs they truly can't take. The app must still answer work-authorization form questions from the profile truthfully; the override never changes profile answers. Show the original blocker text next to the badge in the panel and in the confirm-before-fill list.
- **Open decision from the design doc:** should unscored likely-fit jobs outrank scored Stretch jobs (as drafted)? Default kept.
- Matcher version bump: if `checkEligibility`'s output shape change alters stored results, `rubric@5` makes every stored score "rescore". Prefer adding fields without touching the scoring path to avoid that.
- The Board currently defaults to Greenhouse and Lever only (`DEFAULT_ATS = 'gh_lever'` in `web/src/pages/jobs/filters.ts`), but Swipe ignores that filter. Decide whether the Swipe deck should follow it (not changed here; flag it in the changelog).
- Brief 01 (tray, bulk confirm) and 02 (deck signature, `statusChangedAt`) touch the same files (`SwipePage.tsx`, `JobsPage.tsx`, `queries.ts`). Do them in the order given in the README, rebase mentally, and keep migrations sequential.
