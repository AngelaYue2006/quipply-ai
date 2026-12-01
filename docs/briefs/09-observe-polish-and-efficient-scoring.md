# Brief 09: observe polish, and efficient scoring

Queued on Dec 1, 2026. It runs after the score-first deck milestone. Run each part as its own small task, and QA after each.

## Part A: observe polish (from QA of brief 08, all low severity)
Screenshots are in `scratchpad/qa08-shots/observe/{desktop,mobile}/`.
1. **Radios:** the radios in Settings › Applying ("Filling jobs I mark Interested", "Submitting") use the browser's default blue (`accent-color: auto`). Give all radios and checkboxes the emerald accent in observe (`web/src/observe.css`).
2. **Status control:** the job drawer's "Your status" segmented control (New / Interested / Skipped / Applied) is square with a light-grey selection. Make it a pill segmented control with the emerald selected state (desktop/06).
3. **Disabled buttons:** disabled Save / Save changes / Connect pills look like active secondary buttons. Use a distinct disabled style: lower contrast, no hover, `cursor: not-allowed` (desktop/27, 30, 31).
4. **Resume import bar:** the sticky "N of 12 selected" bar is flat black, cuts through rows and covers a checkbox. Give it the glass treatment, a top border, and bottom padding in the list so the last row isn't covered (desktop/29).
5. **Sheets alignment:** align the Spreadsheets page to the same content gutters as other pages (left 284 / right 1404 at 1440 wide; desktop/31).
6. **Environment warnings:** Settings › Environment's four bright-yellow warning lines become one warning card with an icon and muted text.
7. **Profile nav:** make the left nav more legible (size, contrast, larger check icons; desktop/27).
8. **Applying run rows:** reduce the CTA noise. One primary action per row, the others ghost, and status pills keep their text (desktop/18).
9. **RESTORE.md:** note that `tests/theme*.test.ts` fail after a full file restore (delete them or restore the tests too), and that a renamed `web.observe` folder inside the repo is picked up by tsc and eslint (move it outside the repo instead).

## Part B: efficient scoring (approved as a direction on Dec 1; confirm with the user before switching models or prompts)

> **Constraint (the user, Dec 1): "the scoring should retain the same logic."**
> - Keep the AI fit score identical: same eligibility rules, `rubric@4`, `match-fit@2`, schema, `SCORE_CONFIG` weights, caps and verdicts, and quote check, with no matcher version bump.
> - Only *when and how often* scoring runs may change: staleness scope, duplicate reuse, look-ahead.
> - **Item 2 below (shorter outputs, schema cap, thinking changes) is ON HOLD.** Do it only if the user explicitly approves a logic change.
> - The two-tier design (code keyword match for ordering, AI score as look-ahead) is being built in the score-first deck milestone.
Measured on Dec 1 (38 match_fit calls on TAMU `protected.gemini-3.5-flash`): about 3,293 input tokens, about 3,609 output tokens (mostly thinking), 18 s per call.
1. **Staleness by match inputs only:** today `isStale` (`src/match/service.ts`) compares the whole `profileVersion`, so ANY profile edit (contact, links, EEO) makes every score stale. Store a hash of only the inputs matching uses (education, experience, projects, skills) on each `job_matches` row, and compare that instead. Keep the matcher version check.
2. **Shorter outputs:**
   - Cap or disable model thinking where the provider allows. Verify the Gemini and TAMU parameters against the current docs and record them in the CHANGELOG.
   - Tighten the schema: at most 10 requirements, short quotes.
   - Bump the matcher version, and compare against the existing scores (the labeled-set rule in SPEC) before making it the default. Target: about 6 s and about 1k output tokens per job.
3. **Duplicates:** score one representative per (company, normalized title, description hash) and reuse its result for the copies. 50 of 823 active jobs were duplicates on Dec 1.
4. **Look-ahead scoring:**
   - Score the top ~100 jobs by the code estimate first.
   - Then keep ~20 scored ahead of the user's Swipe position.
   - The long tail is scored only on "Score eligible" or when the user approaches it.
5. **Later, optional:** prompt caching for the shared system and profile prefix where the provider supports it (Anthropic cache_control; check Gemini's implicit caching).

Guardrails: as in `docs/briefs/README.md`. The model never produces the score, and eligibility never depends on the model.
