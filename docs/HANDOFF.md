# Handoff: Quipply (written Dec 1, 2026, about 4:15 pm CT)

This is for the next AI agent picking up this repo. Read it first, then `CLAUDE.md` (binding rules), then the newest entries in `CHANGELOG.md`.

## 1. What this is
Quipply is a **local, single-user internship tracker and auto-applier** at `c:\Users\insti\quipply-ai`, on Windows 11.
- **Stack:** Fastify API, SQLite with Drizzle, React, Vite, Tailwind 4, Vitest, and Playwright 1.65.1 driving the user's installed Chrome.
- **AI calls:** only through `src/llm/`. Providers are Anthropic, Gemini and TAMU AI Chat (`protected.*` model ids), and the provider is chosen from the model id.
- **Flow:**
  1. Pull jobs from the Simplify listings, with code eligibility rules.
  2. Score each job: code eligibility, then **one** model call that returns a requirements checklist, then code computes the score and verdict (`rubric@4`). **The model never produces the score.**
  3. Swipe and the Board.
  4. Prepare the application form: Greenhouse via its API, Lever via a constrained agent.
  5. Fill in a hidden Chrome window.
  6. The user takes over, or submits from the dashboard. Submit modes are `manual` (default), `dashboard` and `auto`.

## 2. Hard rules (from CLAUDE.md and the user)
- **Never submit a real application during dev or QA.**
- **Tests:** no network and no model calls. Use fixtures.
- **No timers, cron or background polling of job sites or models.** Work starts from a button, a pull or a swipe. Polling the local `/api/queue` from the UI is fine.
- **Sensitive answers** (work authorization, sponsorship, citizenship, EEO, attestations) come **only** from code rules and the profile, never from a model.
- **Profile data and the model:** profile values go to a model only through the whitelist for contextual answers (being built).
- **No CAPTCHA solving, no LinkedIn automation, no fingerprint spoofing.**
- **Dependencies:** pin versions. Ask before adding a dependency with native builds, or before sending data to a new service.
- **Fixtures:** don't invent profile data; tests use fake people (`fakeProfile()` in `tests/helpers.ts`).
- **Docs:** update `SPEC.md` and `CHANGELOG.md` in the same change as any decision change.
- **Commits:** commit or push only when the user asks. The user wants a branch, never `main`.
- **Scoring logic is frozen** (user, Dec 1: "the scoring should retain the same logic"). Don't change `rubric@4`, `match-fit@2`, `SCORE_CONFIG` or the matcher version. You may only change *when* scoring runs.
- **Agent models** (user preference): implementation on **Opus at high effort**; research, UI testing and briefs on **Sonnet**.

## 3. Environment quirks (these will bite you)
- **pnpm:** use `corepack pnpm <cmd>`; pnpm isn't on PATH. Bash is Git Bash, and PowerShell is also available.
- **Tests:** run them only with `corepack pnpm test`, the full suite. `vitest run <file>` crashes in this environment. Also run `corepack pnpm typecheck` and `corepack pnpm lint`.
- **CRLF files:** most files are CRLF. Edit with the Edit tool, or with node scripts that use exact unique matches and a **function** replacement (`s.replace(a, () => b)`). A literal replacement containing `$` once corrupted SPEC.md.
- **Heredocs:** Bash heredocs can drop backslashes, so write scripts with the Write tool.
- **API token:** in `.env` as `QUIPPLY_TOKEN`, sent as the header `x-quipply-token`. Never print `.env` values.
- **User's server:** API 127.0.0.1:4317, web 5173, real data in `data/` (gitignored).
  - It's currently started **without watch mode** (`corepack pnpm exec tsx src/server/index.ts` plus `corepack pnpm exec vite`), so agent edits don't restart it.
  - It runs as background shells of the current session, so it may be down when you arrive. Start it with `corepack pnpm dev`, which runs both with watch.
  - Server-side code changes need a restart to show up.
- **Scratch and QA servers:** never test on the user's data.
  - Seed: `DATA_DIR=<scratch> corepack pnpm exec tsx scripts/ui-seed.ts`
  - Start: `QUIPPLY_NO_BROWSER=1 DATA_DIR=<scratch> PORT=4417 DEV_WEB_PORT=5273 GEMINI_API_KEY= TAMU_CHAT_API_KEY= ANTHROPIC_API_KEY= corepack pnpm dev`
  - `QUIPPLY_NO_BROWSER=1` is a hard kill switch: browser launches throw. The UI harness refuses servers without it. It does NOT block plain HTTP fetches.
  - UI harness: `corepack pnpm test:ui -- --base http://127.0.0.1:5273 --out <dir> --pass <name> --theme observe|classic`. It's headless only; the user objects to windows popping up.
- **Scratchpad:** `C:\Users\insti\AppData\Local\Temp\claude\245468b390c62c34\b9b985b6-730f-4eee-ba8e-22b9e021c2f8\scratchpad\`. It may have been cleared. QA screenshots from today are there.

## 4. Git state
- Branch `feat/auto-apply-agent`. The last commit is `037b28d` (Nov 30: Greenhouse takeover, Lever agent AG1, EEO answers, auto-score, Applying page). It isn't pushed.
- **Everything since `037b28d` is uncommitted, more than 110 files:**
  - takeover safety and the submit modes;
  - the in-house human-like input layer;
  - the own-launch Chrome and the CDP write guard;
  - Gmail email codes;
  - the work queue;
  - spam safety;
  - the Observe restyle;
  - both in-progress milestones below.
- Suggest to the user: commit in logical groups on this branch once the in-flight work passes QA.
- Migrations so far: `0005_run_mode`, `0006_work_queue`, `0007_fill_safety`. The in-flight agents may add `0008` or `0009`; check `src/db/migrations/meta/_journal.json`.

## 5. Work just finished (update, Dec 1, about 5 pm)

Both milestones below are **BUILT**. The full suite passes (402 tests), and typecheck and lint are clean. The user's server was restarted on the new code with `corepack pnpm dev` (watch mode); migrations `0008_eligibility_override` and `0009_answer_catalog` applied, and the real `/api/jobs` is 804 KB (0.94 s first load). **Neither has had its Sonnet QA pass yet: do that next.**

Answer system, as delivered:
- `src/apply/catalog.ts` (60 entries), `normalize.ts`, `options.ts`, `bank.ts` (`profile.answerBank`), `mapping-cache.ts`, `coverage.ts`, `context.ts` with prompt `apply-context@1`.
- Settings `contextualAnswers` and `autoSubmitAiChosen`, both off by default.
- Held-out variant matching: precision 0.947, recall 0.818, on the labeled set in `fixtures/apply/question-variants.json` (266 wordings).
- Skipped: `scripts/apply-coverage.ts`, resume-import prompt @2, the cover-letter policy, and saving takeover answers to the profile.
- Note: saving an answer to a catalog profile field bumps the profile version, so match scores go stale. Brief 09 B1 fixes that.

### Original in-flight table
Two Opus implementation agents were running in parallel with a file split. If the session ended, their work is partly on disk. Check `git status`, run typecheck and the tests, and finish or repair it.

| Milestone | Owner files | Status | Spec |
| --- | --- | --- | --- |
| **Score-first deck plus two-tier scoring** | `src/queue/**`, `src/jobs/**`, SwipePage, JobsPage, deck and keyword code | **BUILT (Dec 1, about 4:30 pm), not yet QA'd.** 39 new tests; UI check 0 failing on 82 screens in each theme. It adds migration `0008_eligibility_override`, applied when the user's server restarts. New files: `src/jobs/{skills-dictionary,skills,cards}.ts`, `src/shared/rank.ts`, `web/src/pages/swipe-store.ts`, `swipe/SwipeCard.tsx`, `jobs/OverrideAndStack.tsx`, `ScoringBar.tsx`. Not built from brief 02: a server-side deck table and the "In process" popover. Unverified on real data: the payload (about 750 KB estimated) and keyword quality. **Next: Sonnet QA**, then restart the user's server | Briefs 02, 03, 04 plus the two-tier design below |
| **Answer system and Applying cleanup** | `src/apply/answers.ts`, `catalog.ts` (new), `service.ts` `openQuestions`, `src/profile/**`, ApplyingPage OpenQuestions, `applying/ReadyToFillSection.tsx`, `web/src/pages/profile/**` | Phases 1–2 well along; was measuring variant-matching precision and recall. At the deck agent's finish (about 4:30 pm) the full suite had **2 failures in this agent's area** (`answer-variants`, and the apply overview's `suggestions` field), so it was mid-change. **Don't restart the user's server on this half-done state.** Finish or repair it first, run the full suite, then QA | Brief 05 plus the items below |

**Two-tier scoring** (the user's design, Dec 1):
- **Tier 1:** a code-only ATS keyword match.
  - Compare the resume text (extracted from the default resume PDF) plus the profile skills against every fetched description.
  - Descriptions are fetched automatically after a pull, as a `describe` queue item with no model.
  - It orders the top 50 of the deck, and is labelled "Keyword match %". It is never the fit score and never decides eligibility.
- **Tier 2:** the unchanged AI fit score, run as a look-ahead about 5 cards ahead in Swipe, and when a job is marked Interested.
- "AI-score all new jobs after a pull" becomes a setting, off by default.

**Answer-system extras the user asked for:**
- Ready to fill tray: per-row Remove (unmark Interested, with Undo), plus Clear tray.
- Needs your answers: only from jobs being pursued; Dismiss and Show dismissed; × per job.
- Group questions by canonical question ("N jobs · M wordings"), answered once and saved to the profile.
- The Profile › Application answers bank.
- Contextual AI answers (phase 3): whitelisted facts only, picks an existing option, marked "AI-chosen — review".

## 6. Real data status (Dec 1, 4 pm)
- 823 active jobs, 543 eligible. An AI score-eligible batch just finished: **130 Strong, 90 Good, 109 Stretch, 141 Weak, 3 ineligible after reading the description**.
- **48 score items failed,** all because no description could be fetched: closed postings (410, Workday "closed"), Tesla 403, BMO Workday 429, JavaScript-only pages. They're retryable later.
- **User profile gaps:** city, state, country, street, ZIP, GitHub, portfolio, "how you heard" and pronouns are empty. City and state are on the resume, but import missed them: a bug, fixed in brief 05.
- **Settings:** `submitMode` is manual, `fillMode` is confirm, `humanInput` is on, `theme` is observe. No Gmail app password is set yet.

## 7. Next tasks, in order
1. Finish and QA (Sonnet) the two in-flight milestones above. Then restart the user's server so they get the new deck.
2. **Sonnet QA** of the deck and the answer system: scenarios plus harness on scratch servers. Then brief 09.
3. **Brief 09** (`docs/briefs/09-observe-polish-and-efficient-scoring.md`):
   - Part A: observe polish items from QA.
   - Part B: efficient scoring. Staleness scoped to the match inputs, duplicate reuse, look-ahead. Item 2 (shorter outputs) is **on hold**, because the logic is frozen.
3. **Brief 06:** bot-detection toggles in Profile ("type like a person", "attach my resume automatically").
4. **Brief 07:** the general apply agent across platforms (Ashby, Workable, BambooHR and more). It's constrained: the model picks sources and actions from a fixed set, and code acts. TypeScript, not Python.
5. **Later:**
   - one hidden window per waiting form (today only the newest keeps its window);
   - learning from takeovers (save typed answers with a general versus company-specific check);
   - logos (needs approval for a logo service);
   - the Vercel demo build with fake data only (needs approval; don't deploy the real app).

## 8. Unverified (needs the user)
- A real submit: is Greenhouse's `/confirmation` and Lever's `/thanks` detected?
- Lever hCaptcha after disconnect-before-handover.
- Whether the AutomationControlled flag shows an infobar.
- Paste on screen.
- Gmail live (needs an app password in `.env`).
- Greenhouse's real security-code page.
- Whether human-like input actually reduces CAPTCHAs.

## 9. Where things are
- **Specs:** `SPEC.md`, `docs/briefs/*.md` (task briefs, with README guardrails and run order), `docs/recommended-jobs.md`, `docs/general-applier.md`, `docs/manual-takeover.md`.
- **Research and reviews:** `docs/research/anti-bot-detection.md`, `docs/ui-review.md`.
- **Design:** `.superdesign/design-system.md`. Superdesign is logged in; the user skipped drafts.
- **Theme:** `classic` or `observe`, in Settings › Appearance, with a file backup at `data/backups/ui-classic-2026-12-01/RESTORE.md`. A test fails on any hex colour in `web/src`; use the `var(--c-…)` tokens.
- **Key code:**
  - `src/queue/` (work queue)
  - `src/apply/` (answers, agent, runs, takeover, verify)
  - `src/browser/` (human input, CDP, write guard, kill switch, sessions)
  - `src/email/` (Gmail IMAP)
  - `src/match/` (eligibility, matcher)
  - `src/jobs/` (pull, descriptions, details)
- **Memory notes from previous sessions:** `C:\Users\insti\.claude\projects\c--Users-insti-quipply-ai\memory\` (`MEMORY.md` index).

## 10. How the user works
- Terse messages ("rq" means real quick). Wants plain-language status, real numbers and honest "not verified" notes.
- Likes parallel agents with clear file ownership, and QA with screenshots after each task.
- Usage limits stop agents often. Resume them after the reset, rather than starting over.
