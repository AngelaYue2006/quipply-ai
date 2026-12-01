# Brief 06: Bot-detection toggles in the Profile

## 1. Goal

The user's words: "have toggles for resume in the profile section as well for people who care about bot detection".

Add a **Bot detection** section to the Profile page with plain-language toggles and the trade-off written next to each one, for people who care about being flagged as a bot. Interpretation (the user can change it): the toggles are about *how the app fills forms*, not about the resume's content. The one resume-specific toggle decides whether the app attaches the resume file itself, because a programmatic file upload is the one input the app cannot make look human.

## 2. Current state

- **Existing setting `humanInput`** (`src/config.ts`, `EditableSettings`, default true): "Type and move the mouse like a person". It lives on **Settings > Applying** (`web/src/pages/SettingsPage.tsx`, checkbox registered with react-hook-form, help text "about 2-4 minutes instead of seconds"). It's read at run time through `RunDeps.settings` (`src/server/app.ts` line ~78 builds `{ submitMode, autoSubmitDailyCap, humanInput }`), then `fillJob` in `src/apply/runs.ts` creates `new Human(page, { speed, log })` when it's on. `Human` (`src/browser/human/index.ts`): curved pointer paths, key timing with typos corrected, reading time (`read`), `betweenFields`, wheel scroll, hover before click, `review`.
- **Resume attach today** (always attempted when the form has a file field and a default resume exists):
  - Greenhouse: `src/apply/greenhouse-fill.ts` around line 195: hover the control and wait U(1.5, 4) s as if a file dialog were open (when `human` is set), then `el.setInputFiles({ name, mimeType, buffer })`, which fires **untrusted** `input`/`change` events (research doc `docs/research/anti-bot-detection.md` S10 and section 4.10: "a residual signal", "no clean fix").
  - Lever agent: `fillOne()` in `src/apply/agent.ts` (file branch), with the write guard's upload window (`guard.openUploadWindow()`, `UPLOAD_WINDOW_MS` 10 s in `src/browser/write-guard.ts`) because attaching on Lever posts `/parseResume`.
  - The `resume` rule in `src/apply/answers.ts` (`types: ['file']`) answers `default resume` when `hasResume`; `RunCtx.hasResume` comes from `defaultResume(db)`.
- **Not built (research section 4.9 pacing):** no total-time target (2-4 min per form), no "read the posting, then click Apply" arrival, no review-before-submit dwell beyond `Human.review`. Pacing today is the sum of typing, reading and between-field pauses.
- **Profile page** (`web/src/pages/ProfilePage.tsx`, sections in `web/src/pages/profile/sections.tsx`): each section saves independently via `SectionForm` (`PUT /api/profile/:section`, zod from `PROFILE_SECTIONS` in `src/shared/profile.ts`). **Settings are not profile data**: they live in a JSON settings file written by `saveSettings` (`src/config.ts`) and shown on `SettingsPage`. The Profile page therefore needs its own small settings card that talks to `/api/settings`.
- **Takeover**: `fieldsForYou()` and `outlineFields()` in `src/apply/takeover.ts` outline fields the user must do (skipped required fields and `needs_input`). A skipped file field will be outlined once it is returned as a `needs_input` result.

## 3. Design decisions

1. **One source of truth:** the toggles are stored in the existing settings file (`EditableSettings`), not in the profile document, so they work for runs, queue and takeovers without profile versioning (a profile edit re-plans and marks scores stale; a bot-detection toggle must not do that). The Profile card is a second view of the same fields; the Settings page keeps the `humanInput` checkbox and gets a "More in Profile > Bot detection" link, or the checkbox moves entirely to the Profile card **[default - user may change]**: keep both rendering the same React Query `['settings']` data and the same `PUT /api/settings`, so there is no drift.
2. **Toggles [default - user may change]:**

   | Toggle | Setting | Default | What it does | Trade-off text shown inline |
   | --- | --- | --- | --- | --- |
   | Type and move the mouse like a person | `humanInput` (existing) | on | Curved mouse paths, typing with a fast typist's rhythm, reads each question | "Safer against bot checks, but a form takes about 2-4 minutes instead of seconds." |
   | Attach my resume automatically | `attachResume` (new) | on | When off, the resume file is **not** attached by the app; the field is left for you and outlined in the takeover window | "Attaching a file is the one step sites can tell was done by a program (its events aren't from a real file dialog). Turn this off to attach it yourself in the takeover window: a little slower, a little safer. Some forms parse your resume to fill fields, so you may re-check them." |
   | Pace forms like a person | `paceForms` (new) | off | Aim each form at 2-4 minutes total: dwell on the first page, stretch pauses if the plan would finish under 75 s, shorten if over 10 min; between queued fills spacing from brief 01 applies | "Slower. Helps on sites that watch how fast a form is completed. Doesn't change answers." Only enabled when "like a person" is on. |
   | Open the posting before the form | `openPostingFirst` (optional, new, off) | off | Opens the posting page, reads/scrolls for 4-10 s, then clicks Apply with a human click instead of loading `/apply` directly (research S21, 4.9) | "Looks more like a visitor. Needs a safe Apply-button click (see brief 07); until then the toggle is hidden." |

   Ship the first three. The fourth is added with brief 07's navigation; leave it out of this brief unless 07 landed.
3. **Resume off means: skip, don't fail.** The `resume` rule returns `{ value: null, note: 'you chose to attach your resume yourself' }`; the result status is `skipped` with `planned: 'needs_input'` when the field is required (so the run is `needs_input`, honest: the form isn't complete), and `blank` when optional. The takeover outline highlights it with the note "Attach your resume here". `fieldsForYou()` already includes required skipped fields; verify it includes the resume.
4. **Queue/auto-submit interplay:** `autoSubmitBlocker` (`src/apply/runs.ts`) must refuse automatic submit when a required file field was left for the user (it already refuses when a required field is empty; add a test). Dashboard-submit mode shows "Resume not attached" in the Check-before-submitting list.
5. **Other resume-related fields** ("resume text" textarea, brief 05 decision on documents) are *not* affected by `attachResume` (typing text through the humanized path is trusted input).
6. **No fingerprint spoofing is added.** The research doc section 4.11 says to leave UA, timezone, canvas, etc. alone. This section only exposes settings for behaviors the app already has. Do not add init scripts, stealth plugins or proxies.
7. **Honesty about limits** in the section's intro text: "These settings can reduce the chance a site flags a run, not remove it. CAPTCHAs are never solved by the app: they open the window for you. Some employers block automated applications; you are responsible for every answer sent in your name." (Reuse the wording of `#submit-warning` in `SettingsPage.tsx`.)

## 4. Implementation plan

1. `src/config.ts`: add `attachResume: z.boolean()` and `paceForms: z.boolean()` to `EditableSettings`, defaults `true` and `false` in the defaults block (near `humanInput: true`); check how older settings files without the new keys are parsed (`loadConfig`; add defaults so existing files still load). Update `.env.example`/docs only if settings are also env-readable (check).
2. `src/server/app.ts` line ~78 and `RunSettings` in `src/apply/runs.ts`: add the two flags to `RunSettings` and `settingsOf()` fallback (`attachResume: true, paceForms: false`).
3. `src/apply/answers.ts`: `RuleCtx.hasResume` stays; add `RuleCtx.attachResume`. The `resume` rule: if `!attachResume`, return the "attach it yourself" answer. `src/apply/service.ts` plan inputs include the setting so plans recompute when it changes (`PLANNER_VERSION` bump to the next ladder number, or include the flag in `inputsKey`/`refreshPlan`, whichever the file does for `hasDefaultResume`; follow that pattern at `hasDefaultResume(db)`). Pass it from `fillJob`.
4. `src/apply/greenhouse-fill.ts` and `src/apply/agent.ts`: when `attachResume` is false, never call `setInputFiles`; return a `skipped` result with a note. Add a unit test that the code path with the flag off never touches `setInputFiles`.
5. **Pacing** (`src/browser/human/index.ts` + `fillJob`): add `Human.paceTo(plannedMs, fieldCount)` that computes a per-field extra delay so the total lands in [2, 4] min (research 4.9 table: floor 75 s planned, ceiling 10 min), using the rng; `speed: 0` (tests) still skips every wait. Record the actual duration in the run log ("paced to 3m10s"). Keep cancellation responsive: the waits must check `cancelled()` (the existing `cancelled` option) at least every second, since a long pace is an awaited delay inside a running item (not a timer).
6. **UI:** new component `web/src/pages/profile/BotDetectionSection.tsx`, mounted at the bottom of `ProfilePage.tsx` (below Standard answers, above Writing samples), a `Card` with the three toggles, per-toggle help text (the table above), a "Recommended" preset line and a "Reset to defaults" button, and a note "These are app settings, saved on this computer. They aren't part of your profile, so changing them doesn't rescore jobs." Save immediately on toggle (PUT `/api/settings` with the full `EditableSettings`; fetch current first to avoid clobbering other settings, or add a `PATCH /api/settings` that merges: preferred, small change in `src/server/routes/settings.ts`). `SettingsPage.tsx`: keep the `humanInput` checkbox, add a link to the Profile section; ensure the form's `reset` doesn't overwrite the new fields.
7. **Takeover copy**: the takeover banner/outline text for a resume left to the user ("Attach your resume here (you turned off automatic attaching in Profile > Bot detection)"). The job panel's "Fill the form" area (`web/src/pages/jobs/ApplicationPanel.tsx`) lists it under "For you".
8. SPEC (V2 hard rules / settings), `docs/manual-takeover.md` (resume left to the user), `docs/research/anti-bot-detection.md` section 4.10 (note the user-facing toggle), CHANGELOG.

## 5. Tests

Unit / integration (offline):
- `tests/config.test.ts` (or the existing settings test in `tests/server.test.ts`): the new keys round-trip; an old settings file without them loads with defaults.
- `tests/apply.test.ts` additions: `attachResume: false` -> the plan's resume field is `needs_input` (required) or `blank` (optional) with the "attach it yourself" note; `true` unchanged. The saved Greenhouse/Lever fixtures (`fixtures/apply/greenhouse-form.html`, `lever-apply-form.html`) via the existing fake-page harness: with the flag off, no `setInputFiles` call (spy on the locator), the run ends `needs_input`, and `fieldsForYou()` includes the resume.
- `tests/apply-submit.test.ts` addition: `autoSubmitBlocker` refuses with "a required field is empty" (resume) when attach is off.
- `tests/browser-human.test.ts` / `human-plan.test.ts` additions: `paceTo` produces totals inside the 2-4 minute band across seeds (pure planning function; no real waiting), clamps correctly at the 75 s and 10 min edges, and honors cancel.
- A settings-merge route test: `PATCH /api/settings { attachResume: false }` leaves other keys untouched; token required.

UI harness (`scripts/ui-check.ts`):
- `profile-bot-detection`: `#/profile` shows the "Bot detection" card; the three toggles have accessible names; flipping "Attach my resume automatically" shows the amber trade-off line; "Reset to defaults" restores; the check **restores the original value** afterward (it edits settings in the scratch dir only).
- `settings-link`: Settings > Applying has the link to Profile > Bot detection and the `humanInput` checkbox state matches the Profile card (flip on one page, read on the other).
- Phone viewport: the card has no horizontal overflow, labels are tap targets >= 24 px.

Scenario scripts (QA agent; scratch server 4417/5273; a browser is only needed for step 3 and must be headless/off-screen with strict write blocking and the fake person):
1. Profile > Bot detection: turn "Attach my resume automatically" off. Open a seeded job's application panel: the resume line says "You'll attach this yourself". `GET /api/settings` shows `attachResume: false`. Reload: it persists.
2. Turn "like a person" off: the pacing toggle becomes disabled with an explanation; on again: enabled.
3. (Optional live) `corepack pnpm exec tsx scripts/live-fill-check.ts <one public Greenhouse or Lever posting>` with a scratch data dir (the script already uses `mkdtempSync` and the fake person, strict writes): add a `--no-resume` flag that sets `attachResume: false`; verify the run output reports the resume as left for the user, zero `setInputFiles`, and the CDP probe lines are unchanged. Never `--onscreen`.

## 6. Acceptance criteria

- The Profile page has a Bot detection card with the toggles, inline trade-offs and a reset; changing a toggle saves to the same settings the Settings page uses; they never drift.
- With "Attach my resume automatically" off, no run attaches a file (tests prove it for Greenhouse and Lever), the resume field is outlined for the user in the takeover, and automatic submit refuses.
- Pacing (if shipped) lands forms at 2-4 minutes in planning tests and stays cancellable.
- Existing runs/tests unchanged with defaults; `corepack pnpm test`, typecheck, lint, UI check clean; SPEC and CHANGELOG updated.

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

- **Interpretation:** "toggles for resume ... for people who care about bot detection" is read as bot-detection toggles *including* a resume-attach one. If the user meant "toggle which resume file is used", that's a different feature (multiple resumes already exist in `src/profile/resumes.ts`); ask.
- **Where the toggles live:** settings file vs profile document. A profile section would bump the profile version and mark scores stale on every toggle, which is wrong; chosen: settings, shown in Profile.
- **Honesty:** don't promise undetectability. The copy says "can reduce the chance", and CAPTCHAs still hand over.
- **Greenhouse specifics:** Greenhouse's resume field is required on most forms, so turning attach off makes most runs end `needs_input`, which also blocks the queue's progress ("5 waiting for you" cap). Warn in the toggle's help: "Every form will wait for you to attach it."
- Whether pacing should also apply between queued fills is covered by brief 01's spacing; avoid double-delaying (pace is within a form, spacing is between forms).
- `openPostingFirst` depends on brief 07's safe "Apply" navigation; deferred.
