# Recommended order on the job board: design

Status (Dec 1, 2026): **built.** The Recommended order (§1, plus a tier for jobs you marked eligible anyway) is `src/shared/rank.ts`, used by the board (Sort menu, Recommended default, tier headers with counts) and the Swipe deck. The estimate in §2 is now the **keyword match** (code only; see the update below). The pipeline in §3 is the work queue (SPEC.md "Work queue"), changed the same day: a pull reads descriptions, and AI scores come as you swipe. Decision 1 at the end is built as drafted.

### Update, Dec 1, 2026: keyword match first, AI scores while you swipe

The user: "lets have first 50 in deck scored based on initial latex and ATS keyword matching which should be automatic if we retrieve description. from here we can do a more in depth scoring when swiping", and "the scoring should retain the same logic."

- **A pull** queues a `describe` item (no model) for every new eligible job. The backlog has a **Read descriptions** button. Each description gives a **keyword match**: the posting's dictionary terms (stack, degrees, majors) against your resume text and profile, Requirements weighted 3, Nice to have 1. It orders jobs **inside** the unscored tiers ("Likely fit", "Not scored") and is shown as "Keyword match 72%", never as a score.
- **The AI fit score is unchanged** (rules, `rubric@4`, prompt, weights, thresholds, quote check). It's queued for the next 5 cards in the Swipe deck as you reach them (first in line), for jobs you mark Interested, and for everything by the **AI-score N eligible** button. "AI-score all new jobs after a pull" is now a setting, off by default.
- **Tiers** still come only from the AI score and the eligibility rules: a keyword match never lifts an unscored job above a scored Strong or Good one.

## Goal

The board and the Swipe deck currently open newest first. This draft opens them **best fit first**: jobs that are eligible and match well come first, and jobs you're blocked from go last.

Matching rules still apply:
- Code decides the order.
- The model's only part is the existing fit checklist, which code turns into a score.
- Jobs without a score get a code-only estimate. It is never shown as a number and never used for eligibility.

## What exists today

- **Eligibility:** the code rules already run live on every board load, with no model and no network, in about 60 ms for 2,000 jobs. They read the description when one is saved, otherwise just the listing fields. Every row has `eligibility.blockers`.
- **Scores:** only jobs you scored have one (`match.score`, `verdict`, `stale`). Most jobs have none.
- **Board order:**
  - The server sends jobs newest first (`src/jobs/queries.ts`).
  - The table opens sorted by `datePosted` (`web/src/pages/JobsPage.tsx`, `useState<SortingState>`).
  - The Match score column can be sorted, but empty scores land all together.

So a ranking by score alone would mostly be ranking empty scores. The design needs both a free estimate for unscored jobs and an easy way to score the top ones.

## How it works

### 1. Ranking groups (code, `src/shared/rank.ts`)

Each job falls into the first group it fits, top to bottom:

| Group | Fits when |
| --- | --- |
| 1. Strong | Eligible, current score ≥ 80 |
| 2. Good | Eligible, current score 65–79 |
| 3. Likely fit, not scored | Eligible, no current score, matches your preferences (role, term, location or remote) |
| 4. Stretch | Eligible, current score 50–64 |
| 5. Not scored | Eligible, no current score, doesn't match your preferences |
| 6. Weak | Eligible, current score < 50 |
| 7. Ineligible | A code rule blocks it. Hidden when "Hide ineligible" is on |

- **Old scores:** a score from an older profile or matcher version is still used, with the existing "rescore" marker.
- **Order inside a group:**
  1. Score, highest first (scored groups only).
  2. The estimate (below), for unscored groups.
  3. Fewest unknown eligibility checks.
  4. Newest first.

Groups use the verdict thresholds already in `SCORE_CONFIG.verdicts`, so the board and the match panel always agree.

### 2. Estimate for unscored jobs (code, free)

Computed on the server next to `liveEligibility`, and added to `JobRow` as `estimate`:

- `prefFit`: true when the job matches your role, term, and location or remote preferences. The same test as "Apply my preferences" in `filters.ts`, moved into shared code.
- `skillHits`: how many of your profile skills appear as whole words in the description, or in the title when there's no description.

It's used only to order jobs inside groups 3 and 5. On the board it shows as a label such as "Likely fit · 6 of your skills", never as a score.

### 3. Scoring pipeline (decided Nov 30, 2026: score every eligible job after a pull; built Dec 1, 2026 as the work queue)

**Pull jobs** starts it, and so does **Score eligible** for jobs already on the board. Both are buttons, so the no-background rule holds.

| Stage | What happens | Model? |
| --- | --- | --- |
| 1. Pick | New and unscored jobs that pass the code eligibility rules on their listing fields. Skipped: closed jobs, jobs marked skipped, and jobs whose score is already current | No |
| 2. Order | Jobs you marked Interested go first, then jobs matching your preferences, then the rest, newest first within each | No |
| 3. Description | Fetched if missing: ATS API, then JSON-LD, then page text, then the browser. At most 1 request at a time per site, plus a short pause after a 429 | No |
| 4. Check again | The eligibility rules run again with the description (citizenship, sponsorship, clearance, grad window). A blocked job stops here as ineligible, so nothing is spent on it | No |
| 5. Fit check | One call returns the requirements checklist (unchanged, `match-fit@2`) | Yes, 1 call |
| 6. Score | Quote check, then score and verdict computed in code (unchanged) | No |

- **Concurrency:** 3 jobs at a time (a setting, 1–5). Description requests stay limited per site. One queue serves everything: marking a job Interested puts it at the front of the same queue.
- **No repeat calls:** a job is rescored only when its score is out of date, meaning the profile version, matcher version or description changed. When your profile changes, the board shows the old scores marked "rescore". **Rescore stale** is a button; it never runs on its own.
- **Failures:**
  - A blocked, expired or not-found description ends that job with the reason shown.
  - A 429 is tried once more at the end of the same pass. That isn't a timer.
- **Progress:** a bar in the board header shows "Scoring 34 of 131 · 3 ineligible after description · 2 couldn't fetch", with **Cancel**. Rows move into place as their scores arrive.
- **Restart:** the queue lives in memory. Jobs that weren't scored stay unscored, and **Score eligible** picks them up again.

**Volume, measured Nov 30 from your database** (eligibility on listing fields only, so the final counts will be a little lower):

| | Jobs | Eligible on listing |
| --- | --- | --- |
| Last pull (Nov 27) | 191 new | 131 |
| All active jobs (one-time backlog) | 743 | 480 (12 already scored) |

- **Time:** at about 18 s per fit check, 131 jobs take about 40 minutes one at a time, or about 13 minutes 3 at a time.
- **Cost:** about $0.30 per pull on Claude Haiku 5.5, or about $1.30 on Gemini 3.5 Flash-Lite, using the prices in `src/config.ts` and the token counts from 12 logged fit checks.

### 4. Board and Swipe changes

- **Board:** a Sort menu with Recommended (default), Newest, and Match score.
  - A small group header marks each group ("Strong match", "Likely fit, not scored", …).
  - Clicking a column header still sorts by that column, as now.
- **Swipe:** the deck uses Recommended order, with a switch back to Newest.
- **Why a job is placed where it is:** a tooltip such as "Strong match (84) · eligible · Summer 2027, Remote".

## Files

| File | Change |
| --- | --- |
| `src/shared/rank.ts` (new) | `rankGroup(job)`, `compareRecommended(a, b)`, `prefFit(job, profile)`. Pure functions, used by both web and server |
| `src/jobs/queries.ts` | Add `estimate { prefFit, skillHits }` to each row |
| `src/shared/job.ts` | `JobRow.estimate` |
| `web/src/pages/jobs/filters.ts` | Use the shared `prefFit` for "Apply my preferences" |
| `web/src/pages/JobsPage.tsx` | Sort menu, Recommended default, group headers, **Score eligible** and **Rescore stale** buttons, progress bar with Cancel |
| `web/src/pages/SwipePage.tsx` | Deck order |
| `src/match/queue.ts` (new, replaces the queue in `auto.ts`) | One scoring queue: priority (Interested first), a concurrency limit, a per-site limit for description fetches, and a cancel |
| `src/jobs/pull.ts` | After a pull, queue every new job that is eligible on its listing fields |
| `src/server/routes/jobs.ts` | `POST /jobs/score-batch` (`{ which: 'eligible' \| 'stale' }`), `GET /jobs/score-progress`, `POST /jobs/score-cancel` |
| `tests/rank.test.ts` (new) | Group placement, tie-breaks, stale scores, ineligible always last, estimate never beating a real Strong or Good score |

There's no schema change: the estimate is computed on each load, like eligibility.

## Done when

- With the real database, the board opens with every eligible job scored ≥ 80 at the top. Ineligible jobs come last, or are hidden.
- **Score top 20** scores 20 jobs one after another. They move into place without a page reload.
- Typecheck, lint and tests are clean, with no network access in tests.

## Open decisions

1. **Unscored jobs that match your preferences:** should they rank above scored Stretch jobs (as drafted), or below every scored job? Built as drafted (Dec 1, 2026).
2. ~~Score after pull~~: decided Nov 30, 2026. Every eligible job is scored after a pull (see section 3). It's **on by default**, and a setting can turn it off.
3. ~~Swipe~~: decided Nov 30, 2026. The deck uses the Recommended order.
