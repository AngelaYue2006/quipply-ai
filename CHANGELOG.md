# Changelog

## AG1: the apply agent fills Lever forms (2026-11-30)

- **Lever forms are now filled**, in the background or in a takeover window, by a constrained agent. Greenhouse keeps its scripted filler.
  - **Reading the form:** code reads every visible field from the live page (label, type, required, options) and tags each one with a stable key (`src/apply/page-form.ts`).
  - **Answering:** the answer ladder answers first: profile rules, then your saved answers.
  - **The model's part:** for questions no rule recognizes, one structured call per page read (`apply-map@2`, through `src/llm`, logged as `apply_agent`) names only a source for each field: a profile field, a saved answer, one of the field's own options, or "needs you".
  - **Code's part:** code resolves the value, checks it fits the field, fills it and reads it back (`resolveMapping` in `src/apply/agent.ts`). The model never sees a profile value, never writes one and never clicks.
  - **Kept from the model entirely:** work authorization, sponsorship, citizenship, EEO, demographic and attestation questions, and fields whose options are acknowledgements.
  - **Limits:** at most 12 calls per job, as a stop for a stuck loop.
  - **What carries over:** run states, the hidden window, **Take over** and the Applying page work for Lever as they do for Greenhouse. A Lever run doesn't need a complete plan first. The job panel marks the answers the agent matched.
- **Never submits:**
  - The agent has no submit action.
  - `safeClick` gained a `suggestion` mode, which allows clicking a typed box's suggestion (Lever's location list) but still never a button, link or submit-like text.
  - Background runs block every write request once the form has loaded, except for 10 seconds after the resume is attached (`src/browser/write-guard.ts`).
  - A blocked write to the form's own address fails the run.
- **Settings:** new `APPLY_MODEL` (Settings › Apply agent model). Default `protected.Claude-Sonnet-5` with TAMU, `gemini-3.8-flash` with Gemini, otherwise `claude-sonnet-5-5`.
- **Takeover watcher:** now takes the site (Greenhouse or Lever). It treats Lever's `/thanks` page as the confirmation.
- **Planner `ladder@2`:** more wordings count as sensitive, among them "right to work", H-1B, EAD, export control and embargoed countries. Stored plans recompute locally.
- **Fixed after the first live run:**
  - The model mapped "Do you have the unrestricted right to work in the United States?" to the over-18 rule. With "over 18: yes" in a profile, that would have answered "Yes". That wording is now sensitive, the over-18 rule isn't offered to the model, and prompt `apply-map@2` says eligibility questions are always "needs you".
  - The model ticked a "Stay Connected" checkbox whose only option was "I understand that next steps will be sent via email…". Acknowledgement options are now never sent to or taken from the model.
  - On two single-page forms (Mom's Meals, Cirrus Logic), the model said the form continues on another page, because the outline was cut before the Submit button. "Next" is now believed only when the page has a Next/Continue button and no submit button, and long outlines keep their end.
- **Decided, not built** (recorded in SPEC.md, `docs/general-applier.md` and `docs/manual-takeover.md`):
  - **The multi-application queue:**
    - One form fills at a time.
    - The worker moves on to the next job without waiting for a takeover.
    - At most 5 filled forms wait. At 5, the queue pauses until one is submitted, abandoned or discarded.
    - One window per waiting job.
  - **Saving takeover answers to your profile:**
    - If an answer names the company or job title, it's company-specific, with no model call.
    - Otherwise one small model call classifies it as general or company-specific.
    - General answers are reused. Company-specific ones are only offered as drafts.
    - Sensitive answers are never sent.
  - **Cost:** API cost isn't capped, since users bring their own keys.

### Live acceptance (2026-11-30)

**Setup:** 10 real Lever postings from the board, run through the real code path (`prepareApplication` → `startRun` → `executeRun`).
- A scratch data folder, a clearly fake person (the test profile) and a fake one-line PDF.
- Headless Chromium.
- **Every write request blocked, uploads included.** Nothing reached an employer, and nothing was sent to any `/apply` address.
- Model `protected.Claude-Sonnet-5` on TAMU.

Final run, after the fixes above:

| Posting | End state | Filled | Failed | Required fields left for you | Agent answers | Model calls | Tokens in / out |
|---|---|---|---|---|---|---|---|
| Veeva Systems | needs_input | 7 | 0 | 12 | 0 | 1 | 5,092 / 684 |
| Best Egg | needs_input | 9 | 0 | 1 | 1 | 1 | 3,504 / 347 |
| Reach Labs | ready_for_review | 10 | 0 | 0 | 0 | 1 | 3,247 / 282 |
| Exowatt | ready_for_review | 9 | 0 | 0 | 0 | 1 | 2,747 / 233 |
| EP Wealth Advisors | needs_input | 11 | 0 | 4 | 1 | 1 | 4,169 / 548 |
| Mom's Meals | needs_input | 11 | 0 | 13 | 0 | 1 | 5,703 / 1,018 |
| RosaicLabs | ready_for_review | 8 | 0 | 0 | 0 | 1 | 2,364 / 234 |
| Toyota Research Institute | needs_input | 10 | 0 | 5 | 0 | 1 | 4,225 / 292 |
| Cirrus Logic | needs_input | 8 | 0 | 14 | 0 | 1 | 5,972 / 993 |
| Zoox | ready_for_review | 7 | 0 | 0 | 1 | 1 | 2,863 / 117 |

- **Totals:** 10 of 10 reached `ready_for_review` (4) or `needs_input` with a reason for every field left (6). No field failed. Each job made one model call, averaging about 4,000 tokens in and 500 out, and took 11–25 seconds.
- **Why fields were left for you:** the fake person's profile is thin (no "how you heard", no current job, no over-18 answer). Some questions are written answers or preferences. Some are eligibility or export-control questions. Some are dropdowns whose options don't match the profile's wording:
  - GPA ranges ("3.7 - 4.0");
  - terms ("Spring 2027");
  - school lists;
  - address fields with no rule yet (street, ZIP, state).

  These are ladder gaps for a later milestone, not agent failures.
- **The model is not fully consistent:** "Other website" was matched to the portfolio on 5 of 10 postings in the first run and 3 in the second.

### Verified external details (2026-11-30)

- **TAMU:** `GET https://chat-api.tamu.ai/openai/models` returned 42 models, including `protected.Claude-Sonnet-5`.
- **Playwright 1.65.1:** `locator.ariaSnapshot()` returns a YAML outline: `- textbox "Label": value`, with options, `[checked]` and `[selected]` marks, and `/url:` lines. Typed values and marks are stripped before it reaches the model, and it's taken before filling.
- **Lever's live page:**
  - Fields are server-rendered in `form#application-form`, with custom questions as `cards[<id>][fieldN]`, EEO as `eeo[gender|race|veteran]` selects, and surveys as `surveysResponses[…]`.
  - Attaching the resume posts it to `/parseResume`.
  - The location box shows plain `div.dropdown-location` suggestions.
  - Every page loads hCaptcha and a Cloudflare challenge script, which make write requests in the background.
- **Not verified:** Lever's `/thanks` confirmation after a real submit.

### Code and tests

- **New files:** `src/apply/agent.ts`, `src/apply/page-form.ts`, `src/browser/write-guard.ts`, the prompts `src/llm/prompts/apply-map@1.md` and `apply-map@2.md`, and the recorded fixture `fixtures/apply/agent-lever-mapping.json` (a real response to the Lever fixture form).
- **Tests:** 242 pass, 11 of them new in `tests/apply-agent.test.ts`:
  - fill and takeover on the Lever fixture, with a replayed model response, checking that no profile value is in the model's input;
  - the write guard;
  - refused mappings (sensitive, unknown source, option not on the form, acknowledgements);
  - outline cleaning and suggestion clicks.

  Typecheck and lint are clean.

## Board limited to Greenhouse and Lever, for now (2026-11-30)

- The job board opens on **Greenhouse and Lever** only, the platforms auto-apply can read today: 121 of 743 open jobs.
- A note under the filters says so, with **Show all platforms**. The platform filter also has a "Greenhouse and Lever" option.
- Reset filters returns to this default, and it doesn't count as an extra filter.
- To undo it, set `DEFAULT_ATS` to `''` in `web/src/pages/jobs/filters.ts`.
- Swipe and the stat tiles still cover every platform.
- Tests: 231 pass.

## Take over without refilling (2026-11-29)

- **Problem:** after **Fill in background** needed you, **Fill in a window** filled the whole form again in a new window. The hidden browser had closed, and Greenhouse keeps no drafts (seen in runs #5 and #6).
- **Change:** background runs now fill in a real Chrome window placed off-screen (`offScreenOpener` in `src/browser/session.ts`; this replaces the headless browser).
  - When a run ends needing you, that window stays open with the form filled, and the job panel offers **Take over** (or **Discard**).
  - Take over moves the same window onto the screen, removes the submit block, outlines what's left and hands over. Nothing is refilled.
  - One kept window at most; any new run closes it.
  - If your answers changed since the run, Take over opens a fresh window and fills it.
  - `RunView.windowOpen` tells the UI a window is open.
- **Verified live (Chrome 158):** not headless; the window opens at -32000,-32000; the page stays `visible`, so Chrome doesn't throttle it; and `show()` moves it to 80,40.
- Tests: 230 pass. The new one checks that Take over reuses the same page with its values intact and opens no new window.

## Takeover window, EEO answers, resume file name (2026-11-29)

- **Fill in a window** (job panel; **Take over** on the Applying page):
  - Opens your installed Chrome (Chrome 158 here; bundled Chromium if missing) with the app's own profile, and fills the form while you watch.
  - Outlines in amber what's left for you, scrolls to it, and hands over. From then on the app only watches.
  - When you submit and Greenhouse confirms, the run is `submitted` and the job is marked **Applied**. A sent but unconfirmed submit is `submit_unconfirmed` ("check your email"). A closed window is `abandoned` and can be reopened.
  - **Close window** in the dashboard ends it. An app restart marks an open takeover abandoned.
  - Code: `src/apply/takeover.ts` (outlines, watcher), `startTakeover` / `executeTakeover` / `endTakeover` in `src/apply/runs.ts`, `visibleOpener` in `src/browser/session.ts`.
  - Routes: `POST /api/jobs/:id/application/takeover` and `/takeover/end`. New column `apply_runs.mode` (migration `0005_run_mode`).
  - **Not verified live:** Greenhouse's confirmation page needs a real submit, so the watcher accepts a `/confirmation` URL, thank-you text, or the form disappearing after a successful application request.
  - Not built yet (takeover steps 5–7): learning answers from what you typed, the copy-answers fallback, and confidence levels.
- **Never apply twice:** a `submitted` or `submit_unconfirmed` run blocks new background runs and takeovers for that job.
- **EEO from your profile:**
  - Greenhouse's EEOC `compliance` block is now read: 13 of 15 live postings had it, and it was previously ignored. Recorded as `fixtures/apply/greenhouse-compliance.json`.
  - A page-only **Are you Hispanic/Latino?** field is added before race (verified live: `#hispanic_ethnicity`, options Yes / No / Decline To Self Identify; race appears only after No).
  - New profile field: Standard answers › Hispanic or Latino.
  - Answers are matched to each form's wording by meaning. For example, "I identify as a protected veteran" picks "I identify as one or more of the classifications of a protected veteran".
  - Optional fields the page doesn't show are skipped, not failed.
- **Resume file name:** uploads use the original file name (`resumes.original_name`) instead of the stored copy's generated name, with the right file type.
- Tests: 229 pass (4 in `tests/eeo.test.ts`, 3 takeover tests, and the resume-name check). Typecheck and lint are clean.

## Card details, Applying page, resume upload fix (2026-11-29)

- **Swipe card:**
  - Shows the posted pay range (a green badge such as `$27–34/hr`) and up to four key requirements for the top card. Both are read from the stored description by code (`src/jobs/details.ts`) and returned as `details` on `GET /api/jobs/:id`.
  - Without a description, the card offers **Get details**. The new opt-in **Fetch details for each card** fetches the top card's description once when it reaches the top.
  - **Open posting** is now a full-width button. The old 18 px underlined text sat on a draggable card, so a slightly moving click became a drag.
- **Applying page** (`#/applying`, last in the sidebar), backed by `GET /api/apply/overview`:
  - The run in progress, with its latest steps and a Cancel button.
  - Questions no rule could answer, across every prepared job, answered once for all of them.
  - Recent runs, with what each left for you and their screenshots.
  - It refreshes every 1.5 s only while a run is active, the same rule as the job panel.
- **Fixed: resume upload on Greenhouse.**
  - **Cause:** the run on Atoms left Resume/CV unfilled because the file was attached before Greenhouse's upload widget had loaded its storage settings (`/uncacheable_attributes/presigned_fields`, answered about 120 ms after the form started working). The widget then failed with "Cannot read properties of undefined (reading 'uploadFile')" and dropped the file.
  - **Fix:** the filler now waits for that answer, up to 15 s, before attaching. A failed upload records the page's own error text.
  - **Checked live** on the same form, with the storage upload intercepted so no file was sent: no widget error, and the widget went on to upload.
- **Decisions recorded** (docs/manual-takeover.md, SPEC.md):
  - takeover in installed Chrome with the app's own profile;
  - you click Submit by default, and auto-submit stays a setting (off by default, with a bot-detection warning);
  - resume upload during background filling is fine.

  docs/general-applier.md decision 2 is updated to match.
- **Fixed: Fill again did nothing after a failed field.** A finished run was reused whenever the plan was unchanged, so a failed resume upload could never be retried. Runs with a failed field are no longer reused.
- Tests: 222 pass (6 new in `tests/details.test.ts`). Typecheck and lint are clean.

## Score on Interested, JavaScript pages, general applier proposal (2026-11-29)

- **Score on Interested:**
  - Marking a job Interested (a right swipe, or the job panel button) now fetches its description if it's missing, then scores it: `POST /api/jobs/:id/auto-score`, in `src/match/auto.ts`.
  - Runs are queued one job at a time. A job is skipped if it already has a current score, or if it was un-marked before its turn.
  - It can be turned off in Settings (**Score jobs when I mark them Interested**, on by default). Bulk status changes don't trigger it.
  - The swipe sidebar shows "scoring…", then the score or the reason it couldn't score.
- **Descriptions from JavaScript-built pages:**
  - When the plain page has no posting (`needs_browser` / `no_description`), the page is rendered once in a fresh headless Chromium (`src/browser/render.ts`, method `browser`), and the same extraction runs on the result.
  - Never after `blocked`, `expired` or `not_found`. A bot check on the rendered page is still `blocked`.
  - Tests pass a fake renderer, and `buildApp` never launches a real browser when a test injects `fetch`.
- **BambooHR fetcher:** reads `<origin>/careers/<id>/detail`. A closed posting is reported as `expired`.
- **HTTP 429** now says the site is rate-limiting ("wait a minute, then fetch again") instead of "blocks tools like this one". It's still code `blocked`, with no retry.
- **Docs:** `docs/general-applier.md` proposes reading forms from the page for single-page, no-account sites first, and sending Workday, Oracle and iCIMS account walls to the takeover. It has four open decisions.
- **Fixed:** the staged SPEC.md held a second copy of its first ~515 lines inside the Spreadsheets section. An earlier edit script used `String.replace` with text containing a dollar sign followed by a backtick, which tells it to insert everything before the match. The copy is removed, and edits now use a function replacement.
- **Verified live (2026-11-29):**
  - `https://<company>.bamboohr.com/careers/<id>/detail` returns JSON with `result.jobOpening.{description, jobOpeningStatus}`. Recorded trimmed as `fixtures/describe/bamboohr-detail.json`, with the company renamed.
  - One posting each from UKG/UltiPro, BambooHR, Microsoft, Rippling, Meta, Avature, Workable, applytojob and Eightfold returned a description:
    - UltiPro and Workable only through the browser step (3–6 s);
    - BambooHR through the new API fetcher;
    - the rest through JSON-LD or Readability.
  - On real swipes: 6 jobs were scored at about 19 s per model call. 3 BMO and Semtech Workday jobs got HTTP 429 when fetched back to back.
- Tests: 216 pass (11 new in `tests/describe-render.test.ts`). Typecheck and lint are clean.

## Cleanup before commit (2026-11-29)

- **Merged duplicated helpers:** the TAMU client had copies of the Gemini JSON-schema helper and the resume PDF-text helper. Each now exists once: `jsonSchemaOf()` in `src/llm/client.ts`, and `pdfToText()` in `src/pdf.ts`. No change in behavior.
- **README:** covers the new screens, the auto-apply outside traffic (form reads, and the resume upload to Greenhouse when filling), the one-time `playwright install chromium` step, `pnpm db:generate`, the new `data/` folders and `docs/`. `.env.example` describes what `DATA_DIR` now holds.
- **Docs:** `docs/manual-takeover.md` was labelled "A3", which clashed with SPEC.md's A3 (Lever and Ashby filling). It's now an unscheduled proposal that must land before A4, and SPEC.md's V2 section links both design notes.
- **Checked:** every dependency is imported. Only two exports are unused (`readTokenFromEnvFile`, `RESUME_SECTIONS`), and they were left in place. No secrets or personal data appear in the changed files.

## Swipe review and spreadsheets (2026-11-29)

Two new sidebar pages. Details are in SPEC.md ("Swipe review and spreadsheets").

- **Swipe (`#/swipe`, `web/src/pages/SwipePage.tsx`):**
  - A card deck of open, undecided jobs, ordered by `buildDeck` (`src/shared/swipe.ts`).
  - Controls: drag or flick with the mouse or touch (110 px or a fast flick), the ✕ / ♥ buttons, or ← / →. Undo is Z or Backspace.
  - Swipes save as job statuses through the existing PATCH route. There's no new table and no model call.
  - Filters: category and "hide jobs I'm not eligible for". Practice mode doesn't save.
  - Progress sidebar: deck progress, this session's interested/skipped counts, pipeline counts across open jobs, recently liked jobs with links, and shortcuts.
- **Spreadsheets (`#/sheets`, `web/src/pages/SheetsPage.tsx`):**
  - Connect an `.xlsx`/`.csv` by path, or upload a copy.
  - The editor is a virtualized grid: column letters, row 1 as a sticky header, changed cells highlighted, and formula/merged cells read-only. It has worksheet switching, add row/column, delete row, reload, download and disconnect, plus an unsaved-changes guard on reload, worksheet switch and page close.
  - Server: `src/sheets/{csv,xlsx,service}.ts`, routes in `src/server/routes/sheets.ts`:
    - `GET /api/sheets`
    - `POST /api/sheets/connect`
    - `POST /api/sheets/upload`
    - `GET|PUT|DELETE /api/sheets/:id`
    - `GET /api/sheets/:id/download`
  - New table: `spreadsheets` (migration `0004_spreadsheets`).
  - On save: a stale-file check (409), refusal while Excel has the file open, a backup of the previous file (last 10 kept), and an atomic write.
- **Dependency:** `exceljs` 4.4.0, pinned exactly. Pure JavaScript with no install scripts or native builds, and it ships its own types. Chosen over the npm `xlsx` (SheetJS community) build because that one drops cell styles when writing.
- **Verified external details:**
  - The npm registry on 2026-11-29: `exceljs` latest is 4.4.0 (published 2023-10-19), not deprecated, with no install scripts.
  - Round trip checked in tests and in a live dashboard run against a fake workbook: a formula (`SUM`), bold header styling, date and number types, and leading-zero text all survive an edit and save.
- **Tests:** `tests/sheets.test.ts` (10: CSV parsing and byte-exact round trips, non-UTF-8 refusal, the xlsx type/formula/style round trip, row-deletion rules, stale-file and Excel-lock refusals, routes) and `tests/swipe.test.ts` (3: deck order, filters, pipeline counts). 205 tests pass, and typecheck and lint are clean.

## Auto-apply A2: fill one Greenhouse form in a background browser (2026-11-29)

A2 fills a prepared Greenhouse application in a hidden browser, reads every field back and saves a screenshot. It never submits. Details are in SPEC.md ("V2: Auto-apply", A2).

- **Dependency:** `playwright` 1.65.1, pinned exactly (released 2026-11-13).
  - It has no install script, so nothing needed approving in pnpm.
  - The browser was installed with `pnpm exec playwright install chromium`. That downloads Chrome for Testing 159.0.8154.6 and its headless shell from `cdn.playwright.dev` into `%LOCALAPPDATA%\ms-playwright` (`chromium-1255`, `chromium_headless_shell-1255`), outside the repo.
- **Browser layer (`src/browser/`):**
  - `safe-click.ts`: the only place that clicks. It allows dropdown options in a listbox, radios, checkboxes and toggle labels. It refuses buttons, submit/button/image/reset inputs, links, `role=button|link|menuitem`, and submit-like text.
  - `keys.ts`: typing refuses newlines, plus Escape to close menus.
  - `session.ts`: headless Chromium with a persistent profile in `DATA_DIR/browser-profile`.
  - New ESLint rule: no `.click/.dblclick/.tap/.check/.uncheck/.setChecked/.press/.submit/.requestSubmit/.dispatchEvent` or `keyboard.*` in `src/` or `scripts/` outside those two files. `web/` is our own dashboard, so it's excluded.
- **Runs (`src/apply/runs.ts`, migration `0003_apply_runs`):** the `apply_runs` table stores state, steps, per-field results (planned value, source, fill status, read-back, note), CAPTCHA, screenshot path and timestamps.
  - Each state is saved before the next step, and progress is saved after every field.
  - One active run per job is enforced by a unique index on `(job_id, active)`, and one run at a time overall in code.
  - A finished run is returned instead of refilled while its plan inputs are the same.
  - Runs interrupted by a restart are marked failed when the routes load.
  - Cancel is checked between fields.
- **Greenhouse adapter (`src/apply/greenhouse-fill.ts`):**
  - Opens `job-boards.greenhouse.io/<board>/jobs/<id>` and waits for the page's scripts to attach to the form.
  - Fills text and phone fields, react-select single and multi selects, the location autocomplete, the page-only phone-country picker and the resume file.
  - Reads each field back and retries once, otherwise marks it failed.
  - Blocks every POST/PUT/PATCH/DELETE to `*.greenhouse.io` while the page is open, and fails the run if one targets the form's path.
  - Records the CAPTCHA type without touching it, and saves a full-page screenshot.
  - EEO and demographic fields are filled exactly as planned (from your profile or saved answers); fields that need you stay empty.
- **API:** `POST /api/jobs/:id/application/run` (`{ allowIncomplete }`; 409 when fields need you, another run is active, or the ATS isn't Greenhouse), `GET /api/jobs/:id/application/run`, `POST /api/jobs/:id/application/run/cancel` and `GET /api/jobs/:id/application/run/screenshot`.
- **UI (Application section):**
  - Fill in background / Fill again, with a "fill anyway and leave N fields empty" checkbox.
  - Live state, refreshed every 1.5 s only while a run is active and the panel is open.
  - Filled/failed counts, CAPTCHA note, failed-field reasons, per-field read-back list, View screenshot, and Cancel.
  - A note that the resume uploads to the company's Greenhouse at fill time.
- **Tests:** 192 pass (9 new in `tests/apply-run.test.ts`, offline: the recorded form is served by `route.fulfill` and every other request is aborted). They cover:
  - safeClick decisions, including refusing the real form's "Submit application" and "Attach" buttons, and typing refusing Enter.
  - A full fill with read-back, where no submit, no Enter and only dropdown options were clicked.
  - A read-back mismatch being retried and then failed.
  - One active run per job (including the database refusing a second), and one run at a time overall.
  - Restart recovery, reusing a finished run and refilling after a profile change, and the route refusing to start while fields need you.
- **Fixtures:**
  - `fixtures/apply/greenhouse-form.html`: the rendered SharkNinja form recorded live 2026-11-29, with scripts, iframes, stylesheets and images removed.
  - `fixtures/apply/greenhouse-widgets.js`: a test-only stand-in for the page's dropdown and upload behavior, written to match what was seen live. The offline tests exercise this stand-in, not Greenhouse's own scripts; the live acceptance run covers the real ones.

### Verified external details (2026-11-29, live pages, no submits)

- **Form:** `form#application-form` on `job-boards.greenhouse.io`. Text inputs use the Job Board API field name as `id`; the location input is `#candidate-location`; demographic inputs use the bare question id.
- **Dropdowns:** react-select `input[role=combobox]` with `aria-controls="react-select-<id>-listbox"` when open. Options are `[role=option]` there; the choice shows in `.select__single-value` / `.select__multi-value__label`. A generic `[role=option]` also matches the hidden phone-country list, so options must be scoped to the listbox.
- **Page-only field:** a required `#country` combobox for the phone (options like "United States +1"), not in the API.
- **Resume:** `input#resume[type=file]` (hidden). Choosing a file uploads it right away (GET `boards.greenhouse.io/uncacheable_attributes/presigned_fields`, then POST to an S3 bucket), replaces the input, and shows `.file-upload__filename`. Your resume leaves the machine at fill time, not at submit.
- **CAPTCHA:** reCAPTCHA Enterprise (`recaptcha.net/recaptcha/enterprise.js`, invisible badge) is loaded on both forms tried. It only scores the final submit, which A4 will run into.
- **Hydration:** the fields exist in the HTML before React attaches (about 0.4 s later). One live run that filled too early silently failed the upload and the country picker, so filling now waits for `__reactProps` on the form.
- **Location suggestions:** come from `api-geocode-earth-proxy.greenhouse.io` as "City, State, Country".
- **Blocked request:** the only non-GET request to Greenhouse while filling was Snowplow analytics (`POST c.spl.greenhouse.io/com.snowplowanalytics.snowplow/tp2`). It's blocked with no effect on filling.
- **Acceptance** (fake test person "Testy McTestface", scratch data folder, tiny PDF labeled as a test file, real job pages):
  - SharkNinja: 12 filled, 0 failed, 20 skipped (planned blank or needs you), state `needs_input`, 5.4 s.
  - Brave: 7 filled, 0 failed, state `ready_for_review`, 2.0 s.
  - Both showed reCAPTCHA Enterprise (invisible), and neither was submitted; the screenshot shows the filled form with the submit button untouched.
  - As a side effect, the test PDF was uploaded to each company's Greenhouse storage (never attached to a submitted application).

## Auto-apply A1: application forms and answers without a browser (2026-11-29)

Auto-apply's first milestone reads a job's application form and answers it from your profile, with no browser and no model. Nothing is filled or submitted yet. The decisions and the A1–A5 milestones are in SPEC.md ("V2: Auto-apply").

- **Form readers** (`src/apply/forms.ts`):
  - Greenhouse: `boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true`, covering main, location and demographic questions. "Self-describe" options are excluded.
  - Lever: the server-rendered `/apply` page, parsed with jsdom (already a dependency). Covers custom cards and survey questions.
  - Ashby returns "read in the browser step" without a request. Other ATSs return "unsupported".
  - Each read is one request through the existing `politely` queue, with the 20 s timeout.
- **Answer ladder** (`src/apply/answers.ts`), as in SPEC.md:
  - Profile rules come first. "Requires sponsorship" and "authorized without sponsorship" are separate rules with opposite answers. Citizenship is answered only for the plain question.
  - Then your saved answer for the exact normalized question, then option matching that never guesses.
  - Sensitive questions (work authorization, EEO) and attestations are flagged. They're never filled from defaults.
- **Storage:** migration `0002_auto_apply_forms` adds `application_forms`, `apply_questions`, `apply_answers` and `application_plans`.
  - Plans are idempotent. One stored plan is reused until its inputs change: form hash, profile version, saved answers, default resume or `ladder@1`. Re-planning is local.
  - A failed re-read keeps the earlier form.
- **API:** `GET /api/jobs/:id/application`, `POST /api/jobs/:id/application/prepare` (`{ refresh }`), `GET /api/apply/questions/open` and `PUT /api/apply/questions/:id/answer`.
- **UI:** an Application section in the job panel. It has Prepare application / Re-read form buttons and a per-field list (answered with source, needs you, blank). Each "needs you" field has an answer box that saves the answer for every job asking the same question.
- **Tests:** 183 pass (16 new in `tests/apply.test.ts`, no network):
  - Both readers on recorded forms.
  - Option matching, label normalization, sponsorship polarity and citizenship.
  - Work authorization never defaulted, and attestations.
  - The full plan of the real Greenhouse form for the fake profile, idempotency (no request on the second prepare or an unchanged re-read), local re-plan after profile and resume changes, and cross-company answer reuse.
  - Ashby and 404 errors, a failed refresh keeping the form, and the routes.
- **Fixtures:** `fixtures/apply/greenhouse-questions.json` (SharkNinja, description removed) and `fixtures/apply/lever-apply-form.html` (Exowatt, form element only), both recorded live on 2026-11-29. They're public company forms with no personal data.

### Verified external details (2026-11-29)

- Greenhouse `?questions=true` returns `questions[].fields[]` (`name`, `type`: `input_text` / `input_file` / `textarea` / `multi_value_single_select` / `multi_value_multi_select` / `input_hidden`, `values[]`), `location_questions`, and `demographic_questions.questions[]` (`answer_options[]` with `free_form`). Greenhouse's docs say the application POST needs the employer's Job Board API key, so a candidate can't submit through the API.
- Lever's `/apply` HTML has `.application-question` items with `name` attributes (`name`, `email`, `urls[...]`, `cards[<uuid>][fieldN]`, `surveysResponses[...]`) and an hCaptcha (`h-captcha-response`).
- Ashby's application page has `window.__appData.posting` but no form fields (loaded by JavaScript), plus a reCAPTCHA site key.
- **Acceptance run** (a copy of the real database; only counts and question labels were looked at):
  - 6 Greenhouse and 4 Lever jobs were read with 10 requests in 16 s. Each form had 11–31 fields, with 6–14 answered from the profile.
  - A second pass made 0 requests.
  - 44 distinct questions are open; the most common are location, how you heard, cover letter, and onsite and hybrid questions.
  - City/State and "How did you hear about us" are empty in the profile; filling them clears several of these.

## Job descriptions: Workday, Oracle (JPMorgan Chase), JSON-LD, timeouts and clear errors (2026-11-29)

- **Root causes (from the code; live sites could not be reached from the build sandbox, see below):** (1) `fetch` had no timeout, so one stalled site held the one-at-a-time queue and every later fetch. (2) Node's `fetch` throws a bare "fetch failed" with the real reason (DNS, reset, TLS) on `cause`, and it was passed to the UI unchanged; a 404 and a network failure also looked alike. (3) Workday and Oracle postings, including JPMorgan Chase's (`*.fa.oraclecloud.com`), are JavaScript pages with no text in the HTML, so Readability returned nothing. (4) A failed refresh overwrote `fetched_at`, so old text looked newer than it was.
- **New fetchers:** Workday (`/wday/cxs/.../job/...` JSON, including `myworkdaysite.com` and locale prefixes) and Oracle Recruiting Cloud (`recruitingCEJobRequisitionDetails`, which also covers the 12 Oracle-hosted listings in the fixture slice). Greenhouse, Lever and Ashby are unchanged.
- **Generic pages:** JSON-LD `JobPosting` first, then Readability after removing nav, cookie banners and small forms, then a description-block heuristic that must read like a posting. Redirects that land on a known platform are re-routed; a blocked or down ATS API falls back to the page.
- **Errors:** `expired`, `not_found`, `blocked`, `unsupported`, `network`, `timeout`, `needs_browser`, `no_description`, `http_error`, each with a specific message. Bot checks and 401/403/429 are reported, never bypassed. A 20 s timeout per request keeps one slow site from blocking the next. A failed refresh stores the error only and keeps the earlier text, method and fetch time.
- **UI:** only the method labels for the new sources. The existing error box, "Open posting" link and paste box are unchanged.
- **Not added:** Playwright. It downloads a browser and CLAUDE.md says to ask before adding such a dependency; the simpler paths above come first. Needs your decision if pages still fail.
- **Verification status:** the new endpoints are taken from public docs and scraper docs (Oracle's REST reference for the field names; Workday scraper docs for `jobPostingInfo.jobDescription`), not from live responses. The finder syntax for Oracle and the Workday detail path are **unverified live**. Fixtures are hand-built from those shapes with fake content, not recordings. Run **Fetch description** on one NVIDIA, one JPMorgan and one Oracle job locally to confirm, then replace the fixtures with real recordings.
- **Verified live (2026-11-29, one request each, through `fetchDescriptionForUrl`):** NVIDIA Workday (`nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/...`) returned 200 and 4,334 chars via `workday_api`. JPMorgan Chase Oracle (`jpmc.fa.oraclecloud.com/hcmRestApi/.../recruitingCEJobRequisitionDetails` with the `ById` finder) returned 200 and 4,020 chars via `oracle_api`. Both paths work as written. Fixtures are still hand-built.
- Tests: 164 pass (19 new in `tests/describe-retrieval.test.ts`: URL parsing, both new APIs, JSON-LD, nav-heavy page, closed/blocked/home-redirect pages, HTTP statuses, redirect re-routing, API-to-page fallback, network and timeout errors, queue not blocked, text kept on failed refresh, fetch route enables scoring). `typecheck`, `lint` and `build` pass.

## Matching: eligibility checklist and new rules, `rubric@4` (2026-11-27)

- **Eligibility checklist:** every code rule now records a row (`checks`): pass, fail (blocker), unknown (your profile doesn't answer it, with an "Update profile" link), warn (never blocks) or not mentioned, with the listing or posting text that triggered it. The match panel shows it first, failures on top, unmentioned rules on one line. It's computed live from your current profile, so it shows before you score and updates when you edit your profile.
- **Visible cap:** when two or more missing required items cap the score at 59, the result records `cap` and the panel says what the score would have been otherwise.
- **New rules (code):** `export_control` blocks visa holders only when the posting clearly requires "U.S. person" status; a bare ITAR or export-control mention, or citizenship "other", is a warning. `student_status` blocks only when the posting says you must be returning to school and you graduate before the earliest wanted term ends (Summer = May–Aug, Fall = Sep–Dec, Spring = Jan–May, Winter = Jan–Mar); otherwise graduating early is a warning.
- **Field of study (model):** too fuzzy for a phrase rule ("or a related field"), so prompt `match-fit@2` has the model list it as its own `field_of_study` requirement. It counts toward the score and shows in the checklist marked "model", but it never blocks; eligibility still never depends on the model. Hard requirements the model found that no rule handles appear as "read it yourself" checklist rows instead of warnings, and only if their quote is really in the posting.
- **Whole board, free:** the rules run on every board load with no model and no network (about 56 ms for the 2,072 local jobs), on listing fields when there's no description. The board shows "Ineligible" with the blocking rules, sorts those jobs last and has a "Hide ineligible (N)" toggle. There's no "check all" button because none is needed. Locally, 376 jobs are ineligible, all on degree level. The work-authorization fields in the local profile are blank, so the citizenship, export-control and sponsorship rules can only ask for an answer.
- **Quote check fix, found in the live run:** `gemini-3.8-flash` quoted the profile as JSON (`"majors": ["Computer Science"]`, `"name": "SQL"`), so all 4 "yes" items failed and Divergent Technologies scored 0 on 2 of 9 items. Evidence with JSON keys is now unwrapped to `majors: Computer Science` and checked with the field-name rule, so wrong values still fail; prompt v2 also asks for values instead of JSON. Rerun: 69 / good on 5 of 8, nothing rejected, field of study passed on "Computer Science".
- `pnpm match:demo` now prints the actual prompt version in its heading. Matcher version is `rubric@4`, so existing scores show as stale. SPEC.md updated.
- Tests: 145 pass (new: export-control and student-status rules and phrases, term parsing, the checklist rows, listing-only checks, live board eligibility following profile edits, the cap, field-of-study model checks, JSON evidence, the hide-ineligible filter).

## Resume import: formatting pass (2026-11-27)

- After a resume import, a second model call reformats the draft by an editable rubric (`src/llm/prompts/resume-format@1.md`): no bullet characters or trailing periods, rejoined broken words, straight quotes, spaced en dash for name–subtitle separators, original capitalization of names.
- Code guard (`src/profile/resume-format.ts`): a change is kept only if `contentKey` (letters, digits, `% ~ + $ # & @` and decimal points) is identical before and after. Bullets can be split or joined; locked fields (dates, URLs, email, phone, GPA, degree/employment type, current) never come from the model; a section with a different entry count is left as imported. If the call fails, the import still succeeds unformatted.
- New setting `formatModel` (`FORMAT_MODEL`; default `gemini-3.5-flash-lite`, or `claude-haiku-5-5` without a Gemini key). Migration `0001_resume_format_report` adds `resume_imports.format_report`; the review screen lists applied and rejected changes with before/after.
- Live check (on the real latest draft, in-memory database, nothing saved): 4.0 s; 1 change applied ("AggieMatch–Roommate Matching Website" → "AggieMatch – Roommate Matching Website"); 0 rejected. It did not straighten the curly apostrophe in "Texas’s".
- Tests: 125 pass (9 new: content key, applied/rejected/locked/split/entry-count merges, failure fallback, import flow with two model calls).

## TAMU AI Chat provider (2026-11-18)

- Model calls can now go to TAMU AI Chat (OpenAI-compatible, `https://chat-api.tamu.ai/openai`). Models whose ID starts with `protected.` use `TAMU_CHAT_API_KEY`. New `src/llm/tamu.ts` is a plain `fetch` client (no new dependency); routing, Settings (key status, model hint) and `.env.example` are updated. Matching logic is unchanged: code still decides eligibility, score and verdict.
- With `TAMU_CHAT_API_KEY` set, defaults are `protected.gemini-3.5-flash` (matching and resume formatting) and `protected.Claude-Sonnet-5` (resume import). TAMU defaults win over Gemini's when both keys are set; the Settings screen still overrides either.
- Resume import on TAMU sends the PDF's extracted text (`unpdf`), not the PDF: no PDF input was verified on this API. A PDF with no text layer fails with a clear message.
- Cost: the API publishes no prices (access is a shared $20/day credit), so `llm_calls.cost_usd` is 0 for TAMU models; tokens are still logged.
- Tests: 119 pass (3 new, no network): routing and missing-key message, request body shape, defaults and key reporting.

### Verified external details (2026-11-18)

- `GET /models` with a TAMU key lists 41 models (IDs prefixed `protected.`), including `gemini-3.1-flash-lite`, `gemini-3.5-flash`, `Claude-Haiku-4.5`, `Claude-Sonnet-5`, `Claude-Opus-5`, `gpt-5.4-nano`.
- `POST /chat/completions` accepts `response_format: json_schema` on both `protected.gemini-3.5-flash` and `protected.Claude-Sonnet-5` and returned schema-valid JSON. It streams SSE unless `stream: false` is sent. Response has `choices[0].message.content`, `finish_reason` and `usage.prompt_tokens/completion_tokens`.
- Live `match:demo` (fake profile, fictional posting, scratch database) with `protected.gemini-3.5-flash`: schema-valid JSON on the first try, score 43 / weak. The model quoted profile evidence in JSON form (e.g. `"name": "Python"`), so the quote check ignored 3 of 7 items. The `rubric@4` quote-check fix above handles this.

## Matching: list evidence and score basis, `rubric@2` (2026-11-01)

- **Problem:** scores on real jobs came out as 0 or 100. `gemini-3.5-flash-lite` cites several profile entries at once ("Python, TypeScript, JavaScript"); the exact-quote check rejected those, mostly on "yes" items because "no" items need no profile quote. Scores then rested on 1–2 leftover items. In three real runs, the check rejected 5, 4 and 2 items.
- **Quote check:** evidence also passes as a list of exact profile entries (commas, semicolons, slashes, "and", "&"), matched as whole words. Parts joined by "at" or "in" must come from the same profile entry. Paraphrases, invented entries and `jobQuote` rules are unchanged. SPEC.md updated.
- **Score basis:** results now include `basis: { judged, total }`. The match panel shows "Based on X of Y requirements"; the job table shows "X of Y judged", in amber below 3.
- Matcher version is now `rubric@2` (shared as `MATCHER_VERSION` in `src/shared/match.ts`), so existing scores show as stale until rescored.
- **Effect on saved model outputs (replayed offline, no new calls):** USAFacts on Flash-Lite went from 1 of 6 judged (100) to 4 of 6 (100); the 2 still rejected are paraphrases. USAFacts on 3.8 Flash went from 1 rejection to 0. NYT Product Manager went from 0 / weak (1 judged) to 50 / stretch (2 judged, low confidence).
- Tests: 113 pass (3 new: list evidence that must pass, evidence that must still fail, and the score basis).
- **Stitched fields:** evidence like "Texas A&M University, BS Computer Science, graduation 2028-05" was rejected, because "BS" and "Computer Science" are separate fields and "graduation" is a field name. A part now also passes when it is built only from whole field values of one entry, plus that entry's field names and connectors ("in", "at", "of", "from", "with", "for", "-"). Wrong dates, partial values and mixes of different entries still fail. Checked against the real local profile (pass/fail only). Matcher version is now `rubric@3`. Tests: 116 pass (2 new).
- **Not counted:** results now keep the items the quote check rejected (`ignored`: the requirement, what the model claimed, both quotes and the reason). The match panel shows them in a collapsed "Not counted" section; they never affect the score or strengths. The spec's acceptance line ("no evidence that failed the quote check appears in the panel") now reads "appears as a strength or counts toward the score". Tests: 114 pass (1 new).
- Fixed: a skill met "partial" showed as a red ✗ chip, making a half-credit score look like all misses. Skill chips now have three states (✓ met, ½ partly met, ✗ missing). Results scored before this fix still show partial as ✗ until rescored.

## Gemini support (2026-11-01)

- Model calls can now go to Gemini as well as Claude. The provider is picked from the model ID (`gemini-…` or `claude-…`); each uses its own key in `.env` (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`). With a Gemini key set, defaults are `gemini-3.5-flash-lite` (matching) and `gemini-3.8-flash` (resume import). Settings rejects model IDs from other providers and shows which key each model needs.
- New `src/llm/gemini.ts` and `src/llm/create.ts`; `RoutingLlmClient` in `src/llm/client.ts`. ESLint now also bans importing `@google/genai` outside `src/llm/`. Matching logic is unchanged: code still decides eligibility, score and verdict.
- Dependency: `@google/genai` 2.32.0 (pinned, no native build). Its blocked install scripts are a no-op echo and a protobufjs version warning, so they stay blocked.
- Requests are sent with `store: false` so Google doesn't keep them. On the free tier, Google may use prompts to improve its products; a paid key doesn't.
- Tests: 110 pass (5 new: routing, missing-key errors, the Gemini request shape, Gemini cost, and Settings key reporting). No network.
- Also fixed the `PULL_WINDOW_DAYS` comment in `.env.example` (any number of days now works).

### Verified external details (2026-11-01)

- ai.google.dev models page: stable text models `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`; all accept PDF input and support structured outputs.
- Pricing page (paid, standard, per 1M tokens, output includes thinking): 3.5 Flash-Lite $0.30 / $2.50; 3.8 Flash and 3.6 Flash $0.75 / $3.75 through 2026-12-31, then $1.50 / $7.50; 4 Argon $2 / $10 through 2026-11-30, then $4 / $20; 3.1 Flash-Lite $0.25 / $1.50. Free tier: "used to improve our products" yes; paid: no.
- Interactions API (`client.interactions.create`): `system_instruction`, `input` as `user_input` / `model_output` steps, `response_format: { type: 'text', mime_type: 'application/json', schema }`, `generation_config.max_output_tokens`, `store`; PDFs as `{ type: 'document', data, mime_type: 'application/pdf' }` (up to 50 MB / 1000 pages). Response: `status`, `output_text`, `usage.total_input_tokens` / `total_output_tokens` / `total_thought_tokens`. Checked against the SDK's type definitions and by capturing the SDK's request with a local fake server (`POST /v1beta/interactions`, key in `x-goog-api-key`).
- Live check: the Gemini key lists all four models above. One `match:demo` run (fake profile, public NYT posting, scratch database) with `gemini-3.5-flash-lite` returned schema-valid JSON on the first try: 2,181 input / 658 output tokens, about $0.0023, 2.3 s. Resume import on Gemini (`gemini-3.8-flash`, real PDF from the dashboard) has since succeeded on the first try: 868 input / 3,599 output tokens.
- Seen in that run: the quote check dropped the evidence "Software Engineering Intern at Acme Widgets" because it joins two profile fields rather than quoting one. Worth revisiting when tuning matching.

## V1 dark theme and job-board scrolling (2026-11-01)

- Switched the full frontend to a dark ink palette with lilac actions, muted colored accents, and softer asymmetric shapes. Forms, badges, notices, profile sections, resume review, and job details use the same dark palette; native controls use dark color-scheme.
- Removed the job list's nested vertical scrollbar. Virtualization now tracks the whole Jobs page, with a measured list offset that updates when filters expand or the viewport changes. The page heading and filters scroll away so the list can occupy the viewport.
- Retained horizontal scrolling for wide job columns and reduced-motion support. No dependencies added.

## V1 frontend redesign (2026-11-01)

- Rebuilt the dashboard shell with desktop sidebar, mobile navigation, slate/teal styling, shared form controls, and visible keyboard focus. No new dependencies or decorative gradients.
- Redesigned the job board with summary counts, status tabs, readable opportunity rows, grouped advanced filters, keyboard-accessible sorting, and actionable empty states.
- Replaced fixed minimum-score presets with a numeric 0?100 input. Blank includes all scores; 0 filters to jobs with a numeric score. Posting age and the default pull window now accept custom day counts.
- Added profile section shortcuts, completion indicators, consistent settings and resume-review layouts, and a responsive job detail dialog with focus containment, Escape dismissal, and notes-save feedback.
- Cleared selection when filters change; bulk actions capture the IDs of visible selected jobs. Profile edits and imports now invalidate cached job scores.
- Verification: TypeScript and frontend/filter-test ESLint checks pass; all 105 tests pass, including four new filter tests. Production build passes with existing Vite config-loader and bundle-size warnings.
- Browser visual verification remains incomplete: browser connector unavailable; native Chrome inspection timed out awaiting Computer Use approval. No live job pulls or model requests were made for QA.

## 0.1.0 — V1 MVP (2026-11-01)

Built the core loop from SPEC.md plus resume import: profile → pull jobs → fetch description → score match.

### Included

- **Skeleton (M0):** pnpm, TypeScript strict, ESLint (bans importing the Anthropic SDK outside `src/llm/`), Vitest, Fastify on 127.0.0.1 with Host/Origin checks and a per-install token on every API call, React + Vite + Tailwind dashboard, Drizzle schema and first migration for all eight tables, `src/llm/structured()` with Zod validation, one repair retry, and logging of every call to `llm_calls` with tokens and cost.
- **Profile (M1):** every section in the spec, each with its own Save; list editing; completeness meter; export/import JSON; resume upload, default resume, plain-text extraction (no model).
- **Resume import (M2):** PDF sent to Claude as a document block; the draft schema contains only identity, contact, links, education, experience, projects and skills; field-by-field review (new fields checked, changed fields unchecked); Accept selected / Discard.
- **Job board (M3):** `JobSource` interface + Simplify internships source with ETag; Pull jobs with a 3/7/14/30/all window; upsert, closed detection, counts; filters (text, category, term, location, remote, ATS, posted within, degree, status, min score, "Apply my preferences", show closed), sorting, New badge, statuses, notes, bulk status; virtualized table.
- **Descriptions (M4, single job):** Greenhouse, Lever and Ashby public APIs, Readability for everything else, `needs_browser` error with a paste box; one request at a time, ≥1 s apart, clear user agent.
- **Matching (M5, single job):** six eligibility rules in code with phrase-list tests, `match-fit@1` prompt (verbatim from the spec), quote check, score and verdict in code, stale detection on profile or matcher version change, match panel and score column. `pnpm match:demo` prints the prompt, input, raw model JSON and result.

### Deferred (not in this MVP)

- Score selected (bulk scoring with cost estimate), bulk description fetch.
- `match:eval` and the 20 hand-labeled jobs, so the "14 of 20" acceptance check hasn't been run.
- SQLite FTS5 search; text search covers company and title only.

### Decisions that differ from the spec

- The app lives at the repo root, not in `apply-engine/`.
- UI components are small hand-written Tailwind components in the shadcn style, not generated by the shadcn CLI.
- `unpdf` extracts resume text (the spec allowed "a library such as pdf-parse").
- `job_pulls` has three extra columns: `malformed`, `not_modified`, `window_days` (needed for counts and the widened-window rule).
- Stored postings that disappear from the listings file are marked closed, like ones that turn inactive.
- Resume import uses `claude-opus-5-5` with the server-side refusal fallback (`fallbacks: "default"`); matching uses `claude-haiku-5-5`. Both are set in `.env` or on the Settings screen.

### Verified external details (2026-11-01)

- Listings URL from the spec works: 13.1 MB, 17,476 entries, 5,119 `active && is_visible`; served with an ETag; 304 on repeat. All listed fields are present. `date_posted` is Unix seconds. 7-day window: 587 postings.
- Listing values: degrees use `Bachelor's`, `Master's`, `PhD`, `MBA`, `Associate's`…; sponsorship values are `Other` (5,099), `Does Not Offer Sponsorship`, `U.S. Citizenship is Required`, `Offers Sponsorship`; terms include `N/A`.
- Greenhouse: `boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>` returns entity-escaped HTML in `content`. EU boards (`*.eu.greenhouse.io`) have no reachable API host, so they fall back to Readability.
- Lever: `api.lever.co/v0/postings/<company>/<id>` returns `description`, `lists[]`, `additional`.
- Ashby: `api.ashbyhq.com/posting-api/job-board/<board>` returns all jobs with `descriptionHtml`/`descriptionPlain`; the job is found by id.
- Live check: 3 Greenhouse, 3 Lever and 3 Ashby descriptions fetched; Workday and custom career pages returned `needs_browser` as expected.
- Anthropic TS SDK 1.3.0: structured outputs via `output_config.format` with `zodOutputFormat`; PDFs as base64 `document` blocks; prices from the current model table ($0.10/$0.50 per M tokens for Haiku 5.5, $4/$20 for Opus 5.5).
- A live `match:demo` run reached the API but the key in `.env` was rejected (401), so no live model output has been checked yet.

### Version pins forced by Node 22.13.1

- `better-sqlite3` 12.11.1 (13.x crashed on load with this Node build).
- `jsdom` 27.4.0 (30.x needs Node ≥ 22.22).
- `typescript` 6.0.3 (typescript-eslint doesn't support 7.x yet).
