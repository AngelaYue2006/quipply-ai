# Implementation briefs

Eight self-contained briefs for an implementation agent that starts with no context. Each has: goal, current state (with file paths), design decisions (defaults marked **[default - user may change]**), a step-by-step plan, tests (unit, UI harness steps, QA scenario scripts), acceptance criteria, guardrails, and risks. Edit the defaults you disagree with before handing a brief over.

## Run order

**01 -> 08 -> 02 -> 03 -> 04 -> 05 -> 06 -> 07**

| Order | Brief | Why here |
| --- | --- | --- |
| 1 | [01 Spam and mass-change safety](01-spam-and-mass-change-safety.md) | Nothing else should land while one key-repeat can queue dozens of fills |
| 2 | [08 Design system restyle (revertible)](08-design-system-restyle.md) | Later UI work is then built in the new style; it takes the classic snapshot and baseline first |
| 3 | [02 Swipe deck persistence and in-process visibility](02-swipe-deck-persistence-and-visibility.md) | **Partly done (Dec 1, 2026, "score-first deck"):** the deck keeps its place (local store, `#/swipe/<id>`, `#/jobs/<id>`). Not built: the `swipe_decks` server table, `statusChangedAt`, the header In process popover and the sidebar In process section |
| 4 | [03 Tiered order and eligibility override](03-tiered-deck-order-and-eligibility-override.md) | **Done (Dec 1, 2026)**, with keyword match ordering the unscored tiers and a pull reading descriptions instead of AI-scoring (user decision) |
| 5 | [04 Skills and tech stack on cards](04-skills-and-tech-stack-on-cards.md) | **Done (Dec 1, 2026)**, in the list payload instead of `JobDetail`; stack chips for AI-scored cards, keyword chips otherwise. Not built: `scripts/skills-coverage.ts` |
| 6 | [05 Profile answer system](05-profile-answer-system.md) | **Mostly done (Dec 1, 2026):** catalog + tiered matcher, options by meaning, Application answers, new Standard answers, coverage panel, header city/state fallback, agent mapping cache, contextual answers (G). Not built: `scripts/apply-coverage.ts` (the 117-form rate re-run), resume-import prompt `@2`, cover-letter/resume-text policy (E), takeover-to-profile (H) |
| 7 | [06 Bot-detection toggles in the Profile](06-bot-detection-toggles-in-profile.md) | Small; settings and pacing used by 07 |
| 8 | [07 General apply agent](07-general-apply-agent.md) | The main goal; builds on 01, 05, 06 |

Files are numbered by task, not by run order.

## Cross-brief notes

- **Migrations:** the latest is `0009_answer_catalog` (Dec 1, 2026, brief 05). Briefs 01, 02, 03, 05 and 07 each add one; number them in the order they land (`0007`, `0008`, ...), regenerate with `corepack pnpm db:generate`, and fix the numbers named inside the briefs.
- **Shared files** edited by several briefs: `web/src/pages/SwipePage.tsx`, `web/src/pages/JobsPage.tsx`, `src/queue/index.ts`, `src/jobs/queries.ts`, `src/config.ts`, `scripts/ui-seed.ts`, `scripts/ui-check.ts`. Land one brief at a time and keep class names and `aria-label`s stable (the UI harness and the restyle find elements by role and name).
- **After 08:** new UI uses theme tokens and `web/src/components/ui.tsx`, never hex literals (a lint test enforces it), and must pass the UI check in both themes.
- **Open questions that block nothing but need an answer:** font host (08), confirm-before-fill default (01), mobile nav without Spreadsheets (08), resume-toggle interpretation (06), whether general-agent runs may ever auto-submit (07).

## QA and scratch servers

- **Every scratch or QA server must start with `QUIPPLY_NO_BROWSER=1`**, plus a scratch `DATA_DIR` and blank model keys:
  `DATA_DIR=<scratch> QUIPPLY_NO_BROWSER=1 PORT=4417 DEV_WEB_PORT=5273 GEMINI_API_KEY= TAMU_CHAT_API_KEY= ANTHROPIC_API_KEY= corepack pnpm dev`.
  With it, every browser opener throws before launching (`src/browser/kill-switch.ts`), and fills end `failed` with "Browser disabled (QUIPPLY_NO_BROWSER)". `scripts/ui-check.ts` refuses a server without it.
- Don't rely on queue caps (the waiting-for-you cap, the daily cap) to keep fills from running: harness steps can change that state. Live fill checks need a deliberate setup with `guardWrites(page, { strict: true })` and the fake person, never a scratch dev server.

## Shared guardrails (repeated at the end of every brief)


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
