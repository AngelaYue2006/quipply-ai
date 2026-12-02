# Changelog

## Fill demo: Greenhouse applications filled in Chrome, never submitted (2026-12-02)

- **What it does:** Greenhouse jobs get an **Apply** section in the job panel. **Fill in browser** opens the job's real application in a visible Chrome window and fills it from your profile. It outlines what's left: amber for needs you (including the resume, which it never attaches), blue for consents, red for anything it couldn't enter. Then it hands the window to you; you finish, then submit or close it. The panel lists every question with its outcome and source. A read-only "application preview" built earlier the same day was replaced by this, at your request.
- **Safety:** it never clicks Submit and never uploads files. While filling, the window aborts every request other than GET, HEAD or OPTIONS, so even a stray Enter can't submit; the block lifts at hand-over. It uses a fresh temporary Chrome profile (no cookies or logins from your own Chrome), opens one window at a time, and the route refuses a second fill while one runs (409). There's no model call and nothing is stored.
- **New dependency:** `playwright` **1.65.1** (pinned). Published 2026-11-13; 1.65.2 is one day old, so it's not used. It has no install scripts, so nothing downloads a browser: it drives your installed Chrome (`channel: 'chrome'`). It's imported only when you click the button.
- **How:** `src/apply/greenhouse-plan.ts` (the answer plan), `src/apply/fill.ts` (enters it), `src/apply/browser.ts` (the Chrome window behind a small `FormPage` interface; tests use a fake). Route `POST /api/jobs/:id/fill-in-browser` runs only from the button. One GET goes to Greenhouse's public Job Board API, through the same queue and timeout as description fetches. Answers come from code rules:
  - Greenhouse's fixed fields (name, email, phone, resume, location).
  - Custom questions by wording: LinkedIn, website, current company, legal name, city and state, sponsorship, work authorization, over 18, how you heard, start date, school, major, graduation, GPA.
  - Consent, GDPR and attestation questions are always **your call**.
  - A multi-option work-authorization question is answered only when exactly one option fits the profile; blank work authorization means "needs you", never a guess.
  - EEO questions come only from Standard answers and use the form's decline option when blank.
  - Choice answers must match one of the form's own options.
- **Verified:**
  - **Docs.** docs.greenhouse.io/job-board.html (read Dec 1): `?questions=true` is public. Submitting needs the employer's private Job Board API key. The hosted page loads reCAPTCHA and Turnstile.
  - **Page structure.** Inspected live on a real form (Dec 2):
    - text fields are `#<field name>`;
    - choices are react-select comboboxes with options `react-select-<id>-option-N`;
    - location is `#candidate-location` and searches by city name only ("Austin" works, "Austin, TX" returns nothing);
    - the phone has a `#country` picker.
  - **Live fill.** Headless, on the real Snorkel AI form, with the fake test person, writes blocked, nothing submitted: **14 filled, 0 failed** in about 9 s. Gaps and consents were outlined as designed (screenshot checked). The first run failed on location, which led to the city-only search.
  - **Real profile.** The answer plan for the real profile on that form: 9 of 14 required answered, with LinkedIn, sponsorship and city/state missing from the profile.
- **Fixture:** `fixtures/apply/greenhouse-form.json`, a recorded public form with the description removed.
- **Not done:** Lever, Ashby and other platforms; attaching the resume; submitting (left to you by design). Fuller auto-apply work is on the unmerged `feat/auto-apply-agent` branch.
- Tests: new `tests/apply-fill.test.ts` (9): answer plan, work-authorization picks, blanks never guessed, EEO, option matching, the fill on a fake page (typed, chosen, outlined, handed over once, no uploads), red-outline failures, location matching, and the route (fake window, non-Greenhouse refused, one fill at a time).

## Matching: cite profile facts by ID, graduation deadlines (`rubric@5`, `match-fit@3`) (2026-12-01)

- **Problem:** a real job scored 0/100 "weak" based on 1 of 10 requirements. The match model (`tamu:protected.Claude-Haiku-4.5`) wrote summaries as evidence ("Python listed in skills; Machine Learning coursework…") instead of word-for-word profile quotes. The quote check rejected all 9 of those items, leaving only "healthcare data: no".
- **Fix:** the profile now goes to the model as numbered facts (`src/match/facts.ts`: `E1`, `E1.c2`, `X1`, `X1.b2`, `X1.s`, `P1.b1`, `S4` …, with text built by code from profile values). The model returns `evidence: string[]` of those IDs (`FitChecklist` schema, prompt `match-fit@3`). `verifyQuotes` keeps the exact posting-quote check, requires at least one real ID for yes/partial, and shows the facts' own text as evidence. Removed: list matching, stitched-field matching and the JSON unwrap for profile quotes, which are no longer needed. The "Not counted" panel and warning text are reworded.
- **`grad_window`:** now also reads deadlines ("graduating by August 2027", "no later than 6/2027", "before May 2027"). Graduating later blocks, unless an "or" just before the deadline makes it one option among others; then it warns. The same posting had gone unflagged ("No graduation range").
- **Verified live:** the fake profile and posting via `tamu:protected.Claude-Haiku-4.5` scored 71, 6 of 7 judged, 0 rejected; that response is now `fixtures/match/recorded-fit.json`. The real job from the report, rescored with the same model (nothing saved): **68 "good", 13 of 14 judged, 0 rejected**, and graduation shown as a warning (by Aug 2027 vs 2028-05, with another option offered).
- Existing scores show as stale (`rubric@5`); rescore to update them.
- Tests: 172 pass (quote-matching tests replaced by fact and evidence tests; new graduation-deadline cases).

## Resume import: one model call, prompt v2 (2026-12-01)

- **Formatting pass removed.** On a real resume (`tamu:protected.Claude-Haiku-4.5`) it made one change, and that change was wrong: "AggieMatch: Roommate Matching Website" became "AggieMatch – …". Its prompt's dash rule used that exact name as the example, and the prompt also contained other real resume details. Removed: `src/profile/resume-format.ts`, `resume-format@1.md`, the `formatModel` setting and `FORMAT_MODEL`, the review-screen section and `tests/resume-format.test.ts`. The `resume_imports.format_report` column stays, unused, so no migration is needed. An old `formatModel` in `settings.json` is ignored.
- **Code-only cleanup instead** (`normalizeDraft`): collapse whitespace and line breaks, strip a leading bullet symbol (●, •, "- " …). Words and punctuation are never changed.
- **`resume-import@2`:** every role goes into experience whatever the heading (leadership, research, teaching, fellowships, volunteering). Non-bullet lines under an entry (advisor, preprint) become its bullets, word for word. A tech list after a name goes into that entry's skills. Text is copied exactly, colons included. An all-caps person's name gets normal capitals. Only fake examples in the prompt. v1 dropped a LEADERSHIP section (2 roles) and a research role's advisor/preprint line on a real resume.
- **Verified live** with a fake resume of the same layout via `tamu:protected.Claude-Haiku-4.5` (5.2 s): leadership roles kept as current experience, advisor and preprint lines kept as bullets, colon kept, project skills filled. Limitation: "MCTESTFACE" becomes "Mctestface"; fix it on the review screen.
- Tests: 172 pass (9 formatting-pass tests removed; new: cleanup keeps words and punctuation, one model call per import).

## Settings: model dropdowns (2026-12-01)

- The three model fields are now dropdowns grouped by provider. Gemini and Claude list the models in the price table, with prices. TAMU AI lists the models your key can use. A provider whose key isn't set is labelled and its models are disabled. "Other…" switches to a text box for any model ID, and a current value that isn't listed stays selectable.
- **Load TAMU models** button: one `GET <TAMU_API_BASE>/models` (the endpoint verified live earlier today). Image and embedding models are dropped and the list is saved to `<data>/tamu-models.json`, so it survives restarts with no automatic network call. Routes: `GET /api/settings/models` (local only), `POST /api/settings/models/tamu`.
- Tests: new `tests/model-catalog.test.ts` (4). 180 pass. Checked `GET /api/settings/models` on a temporary server (port 4399): Gemini 5, Claude 4, TAMU 0 before loading.

## TAMU AI as a third model provider (2026-12-01)

- **New provider:** model IDs starting with `tamu:` go to Texas A&M's TAMU AI Chat API with `TAMU_API_KEY`, e.g. `tamu:protected.gemini-3.5-flash` or `tamu:protected.Claude Sonnet 4.6`. Plain `fetch` to its OpenAI-compatible chat completions (`src/llm/tamu.ts`); no new dependency. Settings shows whether the key is set; TAMU calls are logged at $0 because they use TAMU's daily allowance.
- **Verified live (fake data only; official docs need a NetID login):** base URL `https://chat-api.tamu.ai/openai`; `GET /models` returned 42 models for this key; a PDF sent as a `file` content part was read; `response_format: json_schema` returned matching JSON; `stream: false` is needed (without it the reply streamed); Claude via Bedrock rejects `max_tokens` 300 ("must be greater than thinking.budget_tokens") but accepts 16,000.
- **Full resume import, fake resume:** `protected.gemini-3.5-flash` extracted everything in about 10 s and the formatting pass took about 11 s. `protected.Claude Sonnet 4.6` first failed with "The compiled grammar is too large", so the client now resends once with the schema in the system prompt (no `response_format`) and Zod validation plus the repair retry check the result; then it worked in 4.4 s.
- One recorded response fixture: `fixtures/llm/tamu-chat-completion.json` (fake prompt).
- Tests: new `tests/tamu.test.ts` (8) plus routing in `tests/llm.test.ts`. 176 pass.

## Gemini: fewer hidden retries, clearer rate-limit errors (2026-12-01)

- **Cause:** `@google/genai` 2.32.0 retries `interactions.create()` up to 4 times by default on 408/409/429/5xx and dropped connections. During a spell of 503 "high demand" errors, each Import click sent up to 5 requests, each with the PDF attached, and the free-tier quota for gemini-3.8-flash ran out. Verified live (one small request): "limit: 20 requests per day on Free Tier", retry in about 5.5 h, which is midnight Pacific. gemini-3.5-flash-lite has its own quota and still answered.
- **Fix:** Gemini requests now retry once, on 503 only (`GEMINI_REQUEST_OPTIONS` in `src/llm/gemini.ts`, option names from the SDK's `GoogleGenAIRequestOptions` type). No retries on 429 or on dropped connections; the latter showed up as "TypeError: unusable".
- **Errors:** a 429 now keeps Google's own message, which names the quota and the wait. A daily limit says it resets at midnight Pacific and suggests picking another model in Settings.
- Tests: 3 new in `tests/llm.test.ts` (daily vs per-minute 429 message, retry options). 168 pass.

## Profile: Clear profile button (2026-12-01)

- **Clear profile** on the Profile page (next to Export and Import JSON) empties every section after a confirmation, so another resume can be imported from scratch. Uploaded resumes are kept. Server: `DELETE /profile` → `clearProfile`, which writes an empty profile through `writeProfile`, so the version goes up and existing match scores show as stale. Section forms remount after a clear, so unsaved edits are dropped too.
- Tests: new `clears every section and bumps the version` in `tests/profile.test.ts`.

## Job descriptions: Workday, Oracle (JPMorgan Chase), JSON-LD, timeouts and clear errors (2026-11-29)

- **Root causes (from the code; live sites could not be reached from the build sandbox, see below):** (1) `fetch` had no timeout, so one stalled site held the one-at-a-time queue and every later fetch. (2) Node's `fetch` throws a bare "fetch failed" with the real reason (DNS, reset, TLS) on `cause`, and it was passed to the UI unchanged; a 404 and a network failure also looked alike. (3) Workday and Oracle postings, including JPMorgan Chase's (`*.fa.oraclecloud.com`), are JavaScript pages with no text in the HTML, so Readability returned nothing. (4) A failed refresh overwrote `fetched_at`, so old text looked newer than it was.
- **New fetchers:** Workday (`/wday/cxs/.../job/...` JSON, including `myworkdaysite.com` and locale prefixes) and Oracle Recruiting Cloud (`recruitingCEJobRequisitionDetails`, which also covers the 12 Oracle-hosted listings in the fixture slice). Greenhouse, Lever and Ashby are unchanged.
- **Generic pages:** JSON-LD `JobPosting` first, then Readability after removing nav, cookie banners and small forms, then a description-block heuristic that must read like a posting. Redirects that land on a known platform are re-routed; a blocked or down ATS API falls back to the page.
- **Errors:** `expired`, `not_found`, `blocked`, `unsupported`, `network`, `timeout`, `needs_browser`, `no_description`, `http_error`, each with a specific message. Bot checks and 401/403/429 are reported, never bypassed. A 20 s timeout per request keeps one slow site from blocking the next. A failed refresh stores the error only and keeps the earlier text, method and fetch time.
- **UI:** only the method labels for the new sources. The existing error box, "Open posting" link and paste box are unchanged.
- **Not added:** Playwright. It downloads a browser and CLAUDE.md says to ask before adding such a dependency; the simpler paths above come first. Needs your decision if pages still fail.
- **Verification status:** the new endpoints are taken from public docs and scraper docs (Oracle's REST reference for the field names; Workday scraper docs for `jobPostingInfo.jobDescription`), not from live responses. The finder syntax for Oracle and the Workday detail path are **unverified live**. Fixtures are hand-built from those shapes with fake content, not recordings. Run **Fetch description** on one NVIDIA, one JPMorgan and one Oracle job locally to confirm, then replace the fixtures with real recordings.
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
