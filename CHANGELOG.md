# Changelog

## Answers that survive wording changes, saved to your profile (2026-12-01)

Brief 05 (`docs/briefs/05-profile-answer-system.md`), with its defaults, plus the removal and scoping fixes you asked for on the Applying page.

- **Removing things (Applying page):**
  - **Ready to fill:** each job has **Remove** (unmark Interested, back to New, with **Undo** in the toast), and **Clear tray** asks first. Both use the job status routes, so the job's pending queue items are cancelled as for any status change. Toasts can now carry an action button.
  - **Needs your answers** lists questions only from jobs in play: Interested (the tray included), or with an active, needs-input or ready-for-review run. Skipped, applied, closed and new jobs are gone from it.
  - **Dismiss** hides a question everywhere, × on a job chip hides it for that job, **Show dismissed** brings them back. A dismissed question stays unanswered, so the takeover still outlines it.
- **One row per unique question:** "N jobs · M wordings", with the wordings listed. One answer is saved **to your profile**: the profile field the catalog maps it to (Contact › city, Standard answers › relocate, an EEO answer), or **Profile › Application answers** (new), and every wording uses it. Attestations are never saved.
- **The canonical question catalog** (`src/apply/catalog.ts`, 60 entries) replaces the regex list; rule ids are unchanged. Tiered matching: exact phrasing, regex families with exclusions, then token-set similarity (non-sensitive only), then the apply agent; cached per normalized label. New: normalization v2 (`normalize.ts`) and option matching by meaning (`options.ts`: yes/no/decline wordings, degree level and status, graduation-year ranges, GPA buckets, country).
  - **Fixed:** "Do you identify as transgender?" and LGBTQ+ questions no longer hit the gender rule; "race if not Hispanic" is race; "sponsored statuses: O-1, TN, H1B" no longer hits the sponsorship rule; a question about the UK (or any other named country) never gets your US work-authorization answer; "the country you are applying in" is answered from your US answer only when every listing location is in the US.
  - **Covered now:** full address, Twitter and other links, current employer, worked here before (derived from Experience), relatives employed, restrictive covenants, current student, citizen or green card, clearance, F-1/CPT/OPT and export control (sensitive, Application answers only), start and internship dates, full term, relocate, on-site, commute, desired compensation.
  - `PLANNER_VERSION` is `ladder@4+catalog@1`: every plan recomputes once, locally.
- **Profile:** new Standard answers (transgender, sexual orientation, relocate, on-site, commute, internship dates, desired compensation, relatives employed, restrictive covenants; all empty = the question waits for you), Links › Twitter, **Use United States** when your state is a US state or your phone starts with +1 (country is also derived at answer time, never overwriting yours), **Application answers** (edit, delete, wordings seen) and **What your profile can answer** (`GET /api/profile/coverage`: "City is empty: N questions on your board need it"). Saving only Application answers doesn't bump the profile version, so match scores don't go stale.
- **Resume import:** city and state come from a "City, ST" / "City, State" header line by code when the model leaves them empty (US states only, so "Lastname, Firstname" is never a place). You still approve them in the review.
- **Contextual answers (Settings › Applying › AI suggestions, off by default):** **Suggest with AI** (Applying page and a job's panel) makes one structured call (`apply-context@1`, action `apply_context`) for situational multiple-choice questions, such as "In which of the mentioned locations are you currently located?" with London / Amsterdam. The model gets only the whitelisted facts (city, state, country, relocation, remote preference, graduation and start dates, target terms, student status), picks one of the field's options or "not applicable", and code checks the option exists. The answer shows **AI-chosen, review** in the plan, the run and the takeover (outlined). Automatic submit refuses it unless **Automatic submit may send AI-chosen answers** is on (off by default). Never for sensitive, attestation or free-text questions. The Lever agent's own option picks are marked AI-chosen too, and its mappings are cached per question (`apply_mappings`, AG4): a question mapped once costs no second call.
- **Migration `0009_answer_catalog`:** `apply_dismissals`, `apply_context_answers`, `apply_mappings` (generated; nothing else was pending).
- **Variant matching, measured** on `fixtures/apply/question-variants.json`: 266 real wordings (labels only) from the Nov 30 117-form corpus, the fixtures and the open questions on the real board (read-only GETs), each labeled by hand. On 75 held out before the last tuning pass: precision 0.947 (54/57), recall 0.818 (66 positives). After tuning: 231/231 positives right, no false match among 35 negatives. Tier-3 similarity routes only non-sensitive entries.
- **Tests:** `tests/answer-variants.test.ts` and `tests/answer-system.test.ts` (catalog precision/recall, phrasing perturbations, polarity, every brief-05 gap, options by meaning, derived country, the bank, scoping, dismissals, saving to the profile, coverage, the contextual call with a hand-written fixture in the recorded-response shape and an exact whitelist check, the auto-submit refusal, the header fallback). Agent tests updated: the recorded Lever form's questions are all catalog questions now, so its country dropdown is relabeled to keep a question for the agent, plus a cache test.
- **Not built:** `scripts/apply-coverage.ts` (re-running the 117-form auto-answer rate), resume-import prompt `@2`, the cover-letter / resume-text policy (E), takeover answers saved to the profile (H). No live model call was made for the contextual step.
- **Verified:** nothing external this time (no new SDK option, model or endpoint).

## Score-first deck: keyword match on every described job, AI scores just ahead of you, details on every card (2026-12-01)

One milestone replacing briefs 03 and 04 and the deck part of 02, with the user's direction change of the same day: "lets have first 50 in deck scored based on initial latex and ATS keyword matching which should be automatic if we retrieve description. from here we can do a more in depth scoring when swiping", and "the scoring should retain the same logic."

- **Keyword match (code only, a ranking signal, never a score):**
  - A curated dictionary, `src/jobs/skills-dictionary.ts`: about 260 languages, frameworks, cloud and data tools, practices, degrees and majors, with aliases (JS = JavaScript, Postgres = PostgreSQL, k8s = Kubernetes, golang = Go; C++, C#, F#, .NET and Node.js kept whole).
  - `src/jobs/skills.ts` tokenizes the text once and looks spellings of one to four words up in a map: whole words only, linear time, no regex backtracking. Everyday words (Go, R, C, Swift, Spark, Excel, REST…) count only with their exact capitalization and in a skills context (another skill on the line, or "programming", "experience with", "proficiency in"…).
  - Sections come from the headings already used by `src/jobs/details.ts`: Requirements-style terms weigh 3, Nice to have (or inline "preferred", "a plus") 1, the rest 1.
  - It compares the posting with your default resume's extracted text (stored at upload; no new PDF parsing) plus profile skills, experience and project skills, degrees and majors. With one degree level ("BS or MS"), the others don't count as missing.
  - `JobRow.keyword = { pct, matched, missing, required, preferred }`, computed on load and cached per job by the description and your keyword set. Shown as **"Keyword match 72%"**; it never feeds the AI score, the verdict, the tier or eligibility.
- **The AI fit score keeps the same logic:** same eligibility rules, `rubric@4`, `match-fit@2`, weights, caps, thresholds and quote check; no matcher version bump. `SCORE_CONFIG.verdicts` now points at `VERDICT_THRESHOLDS` in `src/shared/match.ts` (same values) so the web can rank with them. A test pins `MATCHER_VERSION` and `SCORE_CONFIG` and checks a scored job's result, row, tier and eligibility are identical with and without keyword data.
- **Descriptions are read automatically, AI scores come as you swipe:**
  - New queue kind `describe` (`src/queue/`): plain retrieval through the existing chain, one request per site at a time, eligibility re-checked, no model.
  - **Pull jobs** now queues `describe` for new eligible jobs (`describeAfterPull`, on). **AI-score all new jobs after a pull** (`scoreAfterPull`) is now off by default. The pull toast names older eligible jobs without a description.
  - **Look-ahead:** when the top card changes, Swipe sends the deck from there (`POST /api/queue/lookahead`); the server queues AI scores, first in line, for the first 5 that are eligible or overridden, open, not skipped or applied, unscored or out of date, and whose fetch didn't fail. Paused items for those cards resume. Setting `scoreAhead` (on).
  - Interested still queues an AI score (unchanged). **AI-score N eligible** stays as an explicit button (it now also includes jobs recorded ineligible that are eligible now, and leaves out failed fetches unless `retryFailed`).
- **Scoring progress, visible:** a bar on Swipe (sidebar) and the board: "Reading descriptions 120 of 516 · 3 ineligible after reading · 2 couldn't fetch", "AI scoring 3 of 5", with **Read N descriptions**, **AI-score N eligible**, Pause and Resume. `GET /api/queue` adds `describeBatch` and `scoreBatch`. The header pill shows both, and on phones a compact pill sits in the top bar.
- **Recommended order** (`src/shared/rank.ts`, shared by the server, board and Swipe): Strong ≥ 80, Good 65–79, Likely fit not scored, Stretch 50–64, Not scored, Weak < 50, Eligible by your override, Ineligible. Inside a tier: AI score, then keyword match, then your skills it names, unknown checks, newest. `prefFit` moved here from the queue and the board filters.
  - **Board:** Sort menu (Recommended default, Newest, Match score), a header row with the count before each tier, a "why" tooltip per row, Keyword % and tier badge for unscored rows, pay and the first skills under each company, and an Eligibility filter (All, Eligible, Overridden, Ineligible) in place of "Hide ineligible". `#/jobs/<id>` opens a job's panel.
- **"Mark eligible anyway":** per job, your decision only (`jobs.eligibility_override`, `_at`, `_rules`; migration `0008_eligibility_override`). It covers the blocker rules present when you pressed it; a new blocker still blocks ("New blocker since you overrode"). The overridden job can be scored (one model call) and filled, ranks near the bottom, and is filterable. Buttons on the swipe card and in the job panel (with Remove override); the checklist strikes the rule through. `POST /api/jobs/:id/eligibility-override { on }`, which queues nothing by itself.
- **Details with no per-card fetch:** every `JobRow` carries `card` (pay, top 3 requirements with eligibility boilerplate last, and for AI-scored jobs the required and preferred stack from the checklist plus the description, with the ones you have), `keyword`, `estimate`, `rank`, `eligibilityOverride` and `descriptionError`. Swipe makes no `GET /api/jobs/:id`. A job with no description says "Description not fetched yet" with its queue state and **Read it now**. **Get details** and **Fetch details for each card** are gone. (With a server older than this change, Swipe falls back to fetching the top card.)
  - **Measured** (`scripts/measure-jobs-payload.ts`, 800 fake jobs, every one with a long description, a third AI-scored): 786 KB for 800 jobs (1,006 B per job; the new fields add 537 B), about 80 ms per load once warm, under 0.9 s for the first load after a restart. The real board is 489 KB today for 823 jobs, 485 of them with a description (read-only GET on the old code); with the new fields that should be about 750 KB, not measured on real data.
- **The deck doesn't restart:** swiped cards stay out and never reorder; the top card is pinned while scores land; everything below it follows the live order. The place (top card, swiped cards and undo, per filter choice and practice) lives outside the page (`web/src/pages/swipe-store.ts`), is mirrored to localStorage (every access in try/catch) and the top card is in the URL (`#/swipe/<id>`, replaced, not pushed). "Liked in this deck" links to `#/jobs/<id>`. Brief 02's server table and in-process popover were not built.
- **Swipe card (observe):** black base with the glass edge instead of the solid grey, initials and serif company on one line, a linked title, the AI fit ring and tier badge (keyword % small) or "Keyword match 72%", the pay chip, stack or keyword chips (required solid, preferred outlined, emerald dot for ones you have, missing muted), up to 3 requirements, then Open posting at the foot. Classic gets the same content in its layout.
- **QA add-ons:** on phones the Swipe filters fold into a **Filters** pill and the card shrinks with the window, so the ✕ and ✓ buttons fit at 390×844; the side panel's Ready to fill line is a compact status row with a **Review N ready to fill →** pill; the queue pill shows on phones.
- **Tests:** 402, 400 passing. 39 are new: `tests/skills.test.ts` (16), `tests/rank.test.ts` (12) and `tests/deck-queue.test.ts` (11). They cover whole words, aliases and context words, sections, required/preferred weighting, the cache hit, "BS or MS", tiers and tie-breaks, the deck keeping its place while a score lands, the look-ahead queueing exactly the next 5 and nothing else, a pull queueing describe and not score, describe making no model call, the override (rules covered, a new blocker, the route, scoring an overridden job), and the unchanged AI score. The 2 failures (`answer-variants`, the apply overview's new `suggestions` field) belong to the parallel answer-system work, not this change. Typecheck and lint are clean
- **UI check and scenarios:** scratch server on 4517/5373 with `QUIPPLY_NO_BROWSER=1` and blank model keys, a fresh seed per pass. The observe pass checked 82 screens with 0 failing, and so did the classic pass. The new steps are `jobs-sort-recommended`, `jobs-filter-overridden`, `swipe-score-first` (the top Recommended card, a tier badge, no `GET /api/jobs/:id`) and `swipe-persist` (5 swipes, the board and back, then a reload). A headless scenario script (scratch only, no request left the computer) passed all 7: the highest-scored card opens first with 6 chips and 3 requirements and 0 per-card requests; the same next card after 5 swipes and a trip to the board; a 99 score written to a card further down didn't move the top card and came next; an overridden job landed at 130 of 242, between the eligible tiers and the ineligible ones, and in the Overridden filter; the board shows tier headers with counts. Swipe buttons end at 896/900, 742/768 (observe, 763/768 classic) and 726/844 on phones, above the tab bar. Warnings left: the 4-second "Marked Interested" note sits over the linked title, the title link is 24px tall on phones, and the known classic phone document scroll and resume-import sticky bar
- **Not verified:** the new server code on the real data (the real server runs the old code until its restart, so its migration `0008` and payload are untested there); keyword quality on real postings (the dictionary isn't tuned on real descriptions, and `scripts/skills-coverage.ts` isn't built); a large describe run against real job sites (tests use fake fetches); Safari and Firefox. Not built from brief 02: the `swipe_decks` server table, `statusChangedAt`, the In process popover and sidebar section. No external detail is newly relied on (the existing retrieval chain is reused unchanged), so nothing new was verified against outside docs

## The "Observe" design system, with the old look one click away (2026-12-01)

Brief 08 (`docs/briefs/08-design-system-restyle.md`), built with every default. The design source of truth is `.superdesign/design-system.md`.

- **Two themes, picked in Settings › Appearance:**
  - **Observe** (the new default): black and white with one emerald accent, liquid glass on floating chrome only, Instrument Serif page titles.
  - **Classic**: the look before today, unchanged.

  The choice applies at once and is saved as `theme` in the settings file. It survives reloads and restarts. Old settings files load as Observe.
- **Revertible two ways:**
  - The switch above.
  - A file snapshot of the whole `web/` folder, taken before any change: `data/backups/ui-classic-2026-12-01/` (with `web/`, `index.css.classic`, `RESTORE.md` and `STATE.txt`, which records commit `037b28d` and the uncommitted `web/` diff).
- **Tokens:**
  - Every color is now a CSS custom property in `web/src/tokens.css`, generated from `web/src/theme-tokens.ts` (one table, with a classic and an observe value for each token).
  - The 60 hex literals in `index.css`, and the 4 in `SwipePage.tsx`, were replaced by a one-off script. Each token's classic value is the exact old literal.
  - Tailwind's `slate-*`, `accent` and `font-sans` point at the tokens. Observe also recolors Tailwind's red, amber, teal, emerald, sky, indigo and violet to the design's muted status hues.
- **Observe styling** is in `web/src/observe.css`. Every rule is scoped to `:root[data-theme='observe']`, so classic is just `index.css` as before.
  - **Shell:** a floating glass rail (16px from the edges, 28px radius) with pill nav items and an emerald dot, and a glass queue pill in the header.
  - **Phones:** a bottom glass tab bar (Board, Swipe, Applying, Profile, Settings). Spreadsheets is linked from the top of Settings.
  - **Background:** black with a 4% grain and one 6% emerald glow, from an inline SVG. No new file and no request.
  - **Buttons:** pills.
    - Primary is white, and gets a nested 32px black circle when it has an icon (**Pull jobs**).
    - Secondary is glass, ghost is text only, and danger is a rose outline.
  - **Chips:** pills. Verdicts are styled Strong filled, Good emerald outline, Stretch slate, and Weak and Ineligible rose. They always keep the word.
  - **Inputs:** glass pills. Textareas are solid with a 16px radius.
  - **Surfaces:** 20px solid cards.
  - **The job drawer:** 28px glass, and the scrim is black/60 with a 4px blur.
  - **Toasts:** glass pills at the bottom center, above the tab bar on phones.
  - **Empty states:** serif headlines.
  - **Board:** eyebrow column labels, and a 2px emerald bar on the open or selected row.
- **New markup (observe only; classic renders its old markup):**
  - `PageTitle`: a serif title with one italic word.
  - `ScoreRing`: the score in a 4px ring filled to the score, slate below 50. It's used on the board, the swipe card and the job panel.
  - `Button trailingIcon`.
  - The swipe card in the design's order: logo, serif company, title, meta row, score ring, salary chip, up to 3 requirements, then Open posting. Slots are marked for the tier badge (brief 03) and skill chips (brief 04).
  - Two 56px glass swipe buttons, ✕ and ✓.
  - Components carry `data-ui`, `data-variant`, `data-color` and `data-verdict` attributes for the stylesheet. These change no classic style.
- **Motion and fallbacks:**
  - Page sections fade in and rise 12px. Newly scored board rows flash emerald once.
  - With reduced motion, only opacity changes, and the flash is a static tint.
  - Glass turns solid with a 1px border without `backdrop-filter`, or with `prefers-reduced-transparency`.
- **First paint:**
  - The server (and Vite in dev, which reads the settings file) puts the saved theme into `<html data-theme="__QUIPPLY_THEME__">` on every request.
  - An inline script falls back to `localStorage['quipply.theme']`, then to Observe. Every storage access is in try/catch.
  - The app syncs with `GET /api/settings`, and the server wins.
- **API:**
  - New `PATCH /api/settings` merges a partial change. Appearance saves `{ theme }` with it.
  - `PUT /api/settings` without `theme` keeps the saved theme, so the main Settings form can't overwrite it with a stale copy.
  - An unknown theme returns 400. An unknown theme in the file loads as Observe and keeps the other settings.
- **Fonts, self-hosted (no Google Fonts, no new host):** `web/public/fonts/`. They load only under Observe, under our own family names (`Quipply Inter`, `Quipply Instrument Serif`), so classic still falls back to the system font exactly as before.
- **Tests:** 342 pass (was 327).
  - `tests/theme.test.ts` (8):
    - the default, old files and unknown values;
    - PATCH and GET agree, also after a restart (a fresh config from the file);
    - PUT keeps the theme; unknown themes and keys get 400; a conflicting PATCH is still refused;
    - `index.html` injection, including escaping;
    - the web helpers when localStorage throws.
  - `tests/theme-tokens.test.ts` (6):
    - `tokens.css` matches `theme-tokens.ts`;
    - classic equals the recorded pre-restyle values;
    - the Tailwind remap;
    - WCAG contrast of every observe text token, the status hues on the glass fallback and the focus ring;
    - **no hex literal anywhere in `web/src` outside the two token files**.
- **UI check (`scripts/ui-check.ts`):**
  - **New options and dumps:**
    - `--theme classic|observe` saves the theme on the scratch server and in the browser.
    - Every step writes a computed-style dump (`<pass>/<viewport>/styles/<step>.json`).
  - **New failing checks:**
    - The document scrolls. This is a warning under classic, whose phone Swipe page has always grown the document; observe fixes it.
    - A primary control is under 40px, or 44px on phones (observe only).
  - **New steps:**
    - `swipe-fold`: the buttons stay visible at 1440×900 and 1366×768.
    - `focus-ring`: visible, at least 3:1.
    - `reduced-transparency`: emulated through CDP; the glass turns solid.
    - `reduced-motion`.
    - `theme-switch`: both ways through Appearance, with a reload, and `GET /api/settings` agrees.
  - **`scripts/ui-compare.ts`** (new, offline) diffs two passes:
    - computed styles of every element with the same content must match exactly, and boxes within 0.5px;
    - at most 0.5% of pixels may differ.

    Pixels are decoded in a headless Chromium canvas, so there's no new dependency. `--noise` takes a second baseline run: steps that differ between two runs of the same code (keyboard swipe timing, relative times) are checked on styles only.
- **Results** (scratch server on 4417/5273, `QUIPPLY_NO_BROWSER=1`, model keys blank, fresh seed per pass):
  - `classic-baseline` (before any change) against `classic-after`, at desktop and phone: **0 style differences on 64 screens**. 26 are pixel-identical. The other 38 differ only in data, and also differ between two baseline runs.
  - The new Appearance card is the only added element (`--allow-new appearance-card`).
  - The check is clean in all four configurations. The only warnings are the known "Copied." toast, classic's phone Swipe document scroll, and the resume review's sticky bar covering a row it scrolls over.
  - **Persistence, live:**
    - Classic was chosen in the UI, then the page was reloaded and the server restarted.
    - A fresh browser was classic from the first parse.
    - With localStorage throwing on every access, the app rendered and followed the server.
    - Observe was chosen with a stale `classic` in localStorage: the first paint was observe, and the stored value was corrected.
  - The production build (`vite build`, into a scratch folder) copies the fonts and keeps the theme placeholder.
- **Verified external details:**
  - **Inter 4.1:** `InterVariable.woff2`, SHA-256 `693b77d4…8429a8e3`, from the official release `github.com/rsms/inter/releases/tag/v4.1` (`Inter-4.1.zip`). SIL OFL 1.1, copied as `Inter-OFL.txt`.
  - **Instrument Serif:** Regular `ca21b99b…70174322` and Italic `4f7aacc1…2604c294`, from `github.com/Instrument/instrument-serif`, commit `65c0ef2` (2023-04-26, `fonts/webfonts/`). SIL OFL 1.1, copied as `InstrumentSerif-OFL.txt`.
  - Both were downloaded once by the implementer. The app makes no font request to any other host.
- **Deviations from the design system:**
  - **Meta-text gray:** `slate-500` is `#8b8b94`, not zinc-500 `#71717a`. Zinc-500 is 4.36:1 on black, and the app uses `text-slate-500` for 10–11px text.
  - **Denser glass:** the job drawer (82%), toasts (88%) and the phone tab bar (80%) use a denser fill than 4% white, so text over the busy board stays readable. The swipe card is glass-edged but opaque, so the cards stacked behind it don't show through.
  - **Applying title:** "Applying." has its single word in italic.
  - **Two primary buttons on Applying:** Start filling and Resume queue are both still primary there; the design allows one per view.
  - **Not built yet** (their screens come later):
    - the queue pill's popover (brief 02);
    - the board's group headers (brief 03);
    - skill chips (brief 04);
    - a floating "Now applying" card.
- **Not verified:**
  - Scrolling performance of glass at 2,000 rows. Glass is only on chrome, never on rows.
  - The file-level revert drill in a scratch worktree.
  - Safari and Firefox fallbacks: only Chromium was emulated.

## Spam and mass-change safety: fills wait for your confirmation (2026-12-01)

Brief 01 (`docs/briefs/01-spam-and-mass-change-safety.md`), built with every default.

- **Fills need one confirmation.** The setting `fillInterested` is now `fillMode`, with three choices:
  - **`'confirm'` (default):** marking Interested only scores. The job waits in a new **Ready to fill** tray on the Applying page.
  - **`'immediate'`:** opt-in, with a warning, still under the caps below.
  - **`'off'`:** the queue never fills.

  Old settings files load as before: `true` becomes `'confirm'` and `false` becomes `'off'`.
- **The tray:**
  - A checkbox per job, **Start filling N applications**, and a confirm box that shows the daily cap left.
  - At most 25 per click: `POST /api/queue/confirm-fill` and `GET /api/queue/ready`.
  - **Fill all Interested** is replaced by the tray. Its API now needs `{ confirm: true, expected: N }`, and a changed count returns 409.
  - The header indicator shows "N ready to fill".
- **Daily fill cap:** `dailyFillCap`, 1–100, default 25 per local day. At the cap, fills stay queued with "Daily fill cap reached (25). Raise it in Settings, or continue tomorrow." Nothing wakes at midnight.
- **Spacing:** `fillSpacingSeconds`, 0–600, default 45 after the previous fill finished.
  - It's an awaited wait inside the running item, shown as "pacing: waiting Ns". Cancel and Undo end it.
  - Cancel now works on a running fill: it ends the wait, or cancels the run before it's submitted.
- **No duplicate work:**
  - PATCH and bulk status pass only jobs whose status really changed (`statusChanged`, `changedIds`). Re-sending a status queues nothing.
  - A job filled in the last 24 hours, or whose form is waiting, being filled or was sent, never gets a new fill item. The reason is recorded as a skipped item.
- **Bulk:**
  - The board asks before any bulk change to more than 3 jobs, naming the count and the effect.
  - The API refuses an unconfirmed Interested for more than 25 ids ("Confirm marking N jobs Interested."), and caps ids at 2,000 (was 10,000).
- **Undo stops work:**
  - It cancels queued and paused items, ends a spacing wait, and cancels a run still queued, opening or filling (the existing `cancelRun`). A submit or takeover is never interrupted.
  - The fill rechecks Interested after its wait and after reading the form, before it opens a browser.
  - Swipe saves are chained per job, so an Undo can't overtake its swipe.
- **Swipe keys** (`web/src/pages/swipe-gate.ts`, pure):
  - Key-repeat is ignored, and keyboard swipes are at least 350 ms apart (a key inside the window is dropped).
  - After 5 Interested swipes in 10 s, a "Slow down" banner shows and the arrow keys pause for 3 s. A held key shows the banner too.
  - The sidebar and a note under the buttons link to Ready to fill.
- **Automatic submit:**
  - It never follows a queue fill you didn't confirm (`work_items.confirmed_at`, migration `0007_fill_safety`).
  - It keeps at least 60 s between automatic submits.
  - `fillMode: 'immediate'` with `submitMode: 'auto'` is refused in Settings (400, and the Save button is disabled with an explanation).
- **Files:**
  - **Server:** `src/queue/index.ts`, `src/config.ts`, `src/jobs/queries.ts`, `src/apply/runs.ts`, `src/server/routes/{jobs,queue,settings}.ts`, `src/server/app.ts` (injectable queue clock, sleep and executor for tests), `src/shared/queue.ts`, `src/db/schema.ts`.
  - **Web:** `web/src/pages/{SwipePage,JobsPage,SettingsPage}.tsx`, new `web/src/pages/applying/ReadyToFillSection.tsx`, `QueueSection.tsx`, `QueueIndicator.tsx`, `JobPanel.tsx`.
- **Tests:** 327 pass, up from 304 (including the QA fixes below).
  - `tests/queue-safety.test.ts`, 13 tests, with an injected clock and sleep, and no network or model:
    - 20 rapid PATCHes give 20 scores, 0 fills and 20 ready;
    - confirm-fill caps at 25;
    - re-sent status;
    - bulk confirm and the id cap;
    - toggling, and the 24-hour block;
    - undo during a running fill;
    - the daily cap, then the next day;
    - spacing, and cancelling during it;
    - auto-submit refusal and the 60 s gap;
    - `fillMode` off;
    - settings migration and the conflict.
  - `tests/swipe-gate.test.ts`: 6 tests.
  - `tests/queue.test.ts` runs in `'immediate'` mode.
- **UI check:**
  - New steps: `bulk-confirm`, `bulk-cancel`, `swipe-key-repeat`, `ready-to-fill` and `ready-to-fill-not-yet` (presses only **Not yet**). `settings-applying` now picks its radio inside the Submitting group.
  - The seed sets `fillMode: 'confirm'` and adds three fake Interested jobs to the tray.
  - The check is clean on desktop and phone, except the known transient "Copied." toast.
- **Verified live** (headless, scratch server on 4417/5273, model keys blank, fills held by 5 waiting forms so no browser opened and no job site was contacted):
  1. Holding ArrowRight for 3 s marked 1 job, showed the banner, and queued 0 fills. Pressing it 20 times in 2 s marked 4.
  2. Six Interested clicks over 20 s showed no banner. "Start filling 6 applications", then Confirm, queued 6 fills, held with the waiting-for-you reason.
  3. Select-all (262), then Mark interested, opened the confirm box. The API without `confirm` returned 400. Marking queued 0 fills, and one Start filling queued 14 (all that were ready, under 25).
  4. Interested then Undo, 10 times quickly: no status changed, no pending items, and no runs.
- **QA fixes, same day:**
  - **Undo is never held back:** Z and Backspace skip the 350 ms spacing and the 3 s pause; only key-repeat is ignored. Before, an Undo 30–200 ms after a swipe was dropped.
  - **Bulk confirm** counts and sends only the jobs that will change. Already-Interested jobs are named as unchanged, and nothing is sent when none would change.
  - **Swipe notices** ("Slow down", "Marked Interested. Ready to fill: N") sit over the top of the card, so a 900 px window doesn't clip them. The note fades after 4 s.
  - **Browser kill switch** `QUIPPLY_NO_BROWSER=1` (`src/browser/kill-switch.ts`):
    - Every opener (own Chrome off-screen, on-screen or headless, and the description renderer) throws before launching.
    - Queue fills fail with "Browser disabled (QUIPPLY_NO_BROWSER)" before reading the form.
    - `GET /api/settings` reports `noBrowser`, and `scripts/ui-check.ts` refuses a server without it. `ui-seed.ts` prints the command.
    - Documented in `docs/briefs/README.md` and `docs/ui-review.md`.
    - **Why:** during QA, the harness's `applying-remove` step removed a job's latest waiting run, so the waiting count dropped from 5 to 4. A confirmed fill then opened a headless browser on a real posting for about 27 s. Nothing was submitted. The step now removes only an earlier run and fails if the waiting count changes. Its bulk step picks rows that aren't Interested.
  - **Tests:** `tests/kill-switch.test.ts` (3) and one more swipe-gate test.
- **Not built, or open:**
  - A per-swipe toast. It became one inline note ("Marked Interested. Ready to fill: N"), because stacked toasts on every swipe were noise.
  - A cap on scoring after Pull jobs (open question in the brief).
  - Confirm-before-fill is the default; the user may prefer `'immediate'`.
- Nothing external was used or verified: no new dependencies, services or model calls.

## The work queue: scoring and filling keep going when you leave the page (2026-12-01)

- **Fixes "swipe Interested, switch pages, and everything stops":**
  - Scoring was a request held open by the page, with "scoring…" kept only in the page.
  - Now the server owns a persistent queue: table `work_items`, migration `0006_work_queue`, worker in `src/queue/`.
- **Triggers** (only your actions):
  - Interested, from Swipe, the job panel or bulk: score, then fill (new setting **Fill applications for jobs I mark Interested**, on by default).
  - Pull jobs: every new eligible job is scored (new setting **Score new jobs after a pull**, on by default).
  - **Score eligible** and **Fill all Interested** on the Applying page.
  - Undo and Skip cancel pending items.
  - After a restart, items are paused until **Resume queue**.
- **Scoring:**
  - Order: Interested, then your preferences, then newest.
  - `queueConcurrency` at once (default 3), with one description fetch per site at a time.
  - Eligibility is re-checked with the description before any model call.
  - An HTTP 429 is retried once, at the end.
- **Filling:**
  - Greenhouse and Lever only; Interested, eligible and never applied to.
  - One at a time, and never two for the same company.
  - It stops at 5 filled forms waiting for you and continues when one is submitted, removed or closed. It also waits while a takeover window is open.
- **UI:**
  - A header indicator on every page.
  - A Queue section on the Applying page, with cancel, pause/resume and clear finished.
  - Swipe's liked cards show their state from the server.
  - The board refreshes as scores land.
  - `GET /api/queue` is read locally every 2 s, only while items are pending.
- **Removed:** the client-driven `POST /jobs/:id/auto-score`, `useAutoScore` and `src/match/auto.ts`. Its tests are replaced by `tests/queue.test.ts`, 11 tests:
  - it finishes with no dashboard attached;
  - order and priority;
  - an ineligible job stops before the model;
  - the 429 retry;
  - a pull queues only eligible new jobs;
  - undo;
  - a restart pauses;
  - the 5-waiting cap pauses and resumes;
  - one fill per company;
  - submitted jobs are never touched;
  - cancel and clear.
- **Test config:** the three queue switches are off unless a test turns them on, so a test never queues real work.
- **UI check** (`pnpm test:ui`, headless, scratch server on 4417/5273):
  - The seed has queue items in every state, and keeps the queue switches off.
  - A new step expands the queue's finished items.
  - The UI check is clean except one transient finding: the "Copied." toast briefly covers the Copy button after you press it.
  - Fixed along the way: phone queue rows squeezed the job title.
- **Not built:** one open window per waiting form. Only the newest keeps its window; taking over an older one fills it again in a window.
- Tests: 304 pass.

## Email verification codes from Gmail (2026-11-30)

- **New `src/email/`:** a `MailSource` interface, a Gmail source over IMAP, a fixture source for tests, and code-only extraction of codes and verification links.
  - It reads only while a run waits for an emailed code or link, for at most 10 minutes, with IDLE between looks. Then it hands over with "No code arrived".
  - Read-only: EXAMINE, `BODY.PEEK`, and it never moves, flags, deletes or sends.
  - Only mail from the ATS sender allowlist, received since the wait began, that names this job's company. Look-alike senders and other companies' codes are ignored.
  - Links must be https, on the allowlist, and say verify, confirm or activate. They're opened with GET only, and never followed to another host.
  - No email content reaches a model. The run's log keeps only the sender domain, the kind and a masked code.
- **Wiring:**
  - **Dashboard and auto submits:** when the page asks for an emailed code or to verify your email, the app reads it, types the code with person-like keys and presses the step's own button once.
  - **Manual takeovers:** "Code received: 12••56", and `GET /api/jobs/:id/application/email-code` gives the job panel the code for a copy button.
- **Settings › Email** (new `web/src/pages/settings/EmailConnection.tsx`, mounted on the Settings page): shows whether email is connected, has **Test connection** (counts allowlisted messages from the last 7 days, shows no content), and the setup steps.
- **Routes:** `POST /api/settings/email/test`; `GET /api/settings` adds `email` (configured, masked address, sender list).
- **.env.example:** adds `GMAIL_ADDRESS`, `GMAIL_APP_PASSWORD` and `EMAIL_SENDER_DOMAINS`.
- **Tests:** 297 pass, up from 283, using fake `.eml` fixtures in `fixtures/email/`.
  - `tests/email.test.ts`: sender filtering, look-alikes, the wrong company, links, the timeout, late arrival, Settings and the login error.
  - `tests/apply-submit.test.ts`: an end-to-end emailed code, with a spy model client that is never called; the not-connected and no-code handovers; and the manual-mode copy.
- **Verified Nov 30, 2026:**
  - **Google docs:** IMAP is `imap.gmail.com:993` with implicit SSL/TLS (developers.google.com/workspace/gmail/imap/imap-smtp). IMAP is always on for personal accounts since January 2025 (support.google.com/mail/answer/7126229). An app password is 16 characters and needs 2-Step Verification (support.google.com/accounts/answer/185833).
  - **Greenhouse senders:** `no-reply@greenhouse.io`, `no-reply@us.greenhouse-mail.io` and `eu.` (Greenhouse support, "no-reply email addresses").
  - **Packages, from the npm registry:** `imapflow` 2.12.1 and `mailparser` 3.14.5. Both are MIT and pure JS, with no install scripts or native code, and the dependencies are pinned exactly. imapflow's `source` fetch uses `BODY.PEEK` (read in its `commands/fetch.js`).
  - **Why not the latest:** the newest releases (imapflow 2.12.2 from Nov 20, mailparser 3.15.1 published today) were skipped for being under two weeks old. These are the newest releases at least two weeks old.
- **Not verified:**
  - Live IMAP: `.env` has no `GMAIL_APP_PASSWORD` yet.
  - The exact layout of Greenhouse's security-code page: it's detected by a code-labelled input.
- **Still to do:** `EmailCodeNotice.tsx` needs mounting in the job panel's run section (the UI agent owns that file).
- **Morning checklist, Gmail:**
  1. Turn on 2-Step Verification.
  2. Create an app password at myaccount.google.com/apppasswords.
  3. Add `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD` to `.env`, then restart.
  4. Settings › Email › **Test connection** should report a message count.

## UI review pass 2: submit modes, takeover tools, run history (2026-11-30)

- **The UI check covers the new apply screens** (`scripts/ui-check.ts`, `scripts/ui-seed.ts --active`):
  - grouped runs with earlier runs, **Remove**, unverified fields, Submit… and its confirm list, Refill, Finish in your own browser and Copy, the Settings submit modes, and a submitting run.
  - Window-only states are made by changing the local API response; the check never presses Submit application, Fill or Refill.
- **Fixed** (7, listed in `docs/ui-review.md`):
  - Run rows on the phone Applying page no longer squeeze the job title.
  - **Cancel** is hidden while a submit is being pressed.
  - The Fill the form actions get their own row.
  - The wiped-form note no longer stacks with the takeover note.
  - **Finish in your own browser** is a real button.
  - **Automatic submits per day** is read-only unless automatic mode is picked.
  - Bigger toggles for earlier runs.

## Submit modes, takeover safety, person-like input, own Chrome launch (2026-11-30)

- **Who presses Submit** is a new setting, Settings › Applying › `submitMode`:
  - **`manual` (default):** the app never presses Submit.
  - **`dashboard`:** **Submit…** in the job panel lists every answer, highlighting sensitive answers and statements, and the app presses the form's own Submit once after you confirm.
  - **`auto`:** after a background fill, the app submits by itself only when the site is Greenhouse or Lever; every answer was verified; nothing required waits for you; sensitive answers came from your profile or your own saved answers; the daily cap allows it (`autoSubmitDailyCap`, default 15); and there's been no application to the same company in 30 days.
  - **Every press:** `submitting` is saved first, every answer is read back again, Playwright disconnects, and the press is plain mouse input from a Runtime-free client.
  - **Outcomes:** only a confirmation counts as submitted. A CAPTCHA, field errors, a refusal or silence hand the window to you. Nothing is retried, and a restart mid-submit is recorded as unconfirmed.
  - SPEC.md hard rules are updated.
- **Takeover safety:**
  - Only a real confirmation counts as submitted; "form gone" alone is now unconfirmed.
  - **Refill** appears when a site refuses a submit and clears the form.
  - **Finish in your own browser** lists every answer with copy buttons.
  - Attestations (certifications, consents, policies) are never answered, judged from options too. That's `ladder@3`.
  - A new `unverified` field status, and dropdown placeholders count as unanswered.
  - Page text is fenced as untrusted data in the agent prompt (`apply-map@3`).
- **Own Chrome launch** (`src/browser/session.ts`):
  - The app starts installed Chrome with only its own switches and `--disable-blink-features=AutomationControlled`. There's no `--no-sandbox` and none of Playwright's defaults.
  - Playwright attaches over CDP only to fill, and disconnects before a takeover or a Submit.
- **Write guard:** rebuilt on a raw CDP `Fetch` session, with no `no-cache` headers. Bot-check traffic (hCaptcha, reCAPTCHA, Cloudflare, DataDome) always passes.
- **Person-like input** (`src/browser/human/`, setting `humanInput`, on by default), following `docs/research/anti-bot-detection.md`:
  - typing with log-normal key timing, separate holds and rollover, digraphs, Shift, pauses, and corrected typos in free text only;
  - Ctrl+V paste for long text, restoring the clipboard;
  - curved Fitts-timed mouse paths with hover, press and release;
  - wheel scrolling;
  - type-ahead for native dropdowns;
  - reading pauses before each question.

  Every field is read back.
- **Applying page:**
  - one row per job, with earlier runs folded;
  - **Remove** and **Clear finished**, which never apply to submitted or unconfirmed runs (shown locked);
  - stale runs offer **Fill again**, and **Take over** shows only when that run's window is open and current;
  - an "auto-submitted" badge.
- **Routes:** `POST /api/jobs/:id/application/submit` (`{confirm: true}`), `POST …/refill`, `DELETE /api/jobs/:id/application/runs/:runId` and `POST /api/apply/runs/clear-finished`.
- **UI review notes fixed in these files:** a bigger tap target for company links on the Applying page, and a clearer Save state on answer boxes.
- **Tests:** 283 pass, up from 242.
  - `tests/browser-human.test.ts` uses the app's own headless Chrome against `fixtures/browser/signals.html` on localhost. It covers the launch flags, the Runtime probe (1 attached, 0 detached, 0 with the raw client), trusted typing, mouse, wheel and type-ahead, and the guard.
  - `tests/human-plan.test.ts` checks typing and mouse statistics: median gap within ±15% of 12000/WPM, holds of 80–115 ms, rollover of 0.2–0.7, and typed text always equal to the intent.
  - `tests/apply-submit.test.ts`: dashboard and auto submit against the recorded Greenhouse form, with CAPTCHA, errors, unconfirmed and changed-answer cases.
  - `tests/apply-cleanup.test.ts`: run removal.
- **Verified live (Nov 30, 2026):** 3 Greenhouse postings (Atoms, Bandwidth, QuEra) and 3 Lever postings (Best Egg, Exowatt, RosaicLabs).
  - **Setup:** the fake person, a scratch data folder, an off-screen own-launched Chrome. Every write was blocked except bot checks, and nothing was submitted.
  - **Detection checks, all 12 runs:** `navigator.webdriver` was false, and the Runtime probe read 1 while attached and 0 after disconnecting. No CAPTCHA challenge appeared during filling. reCAPTCHA Enterprise and hCaptcha only run at Submit, so their verdict can't be seen without a real submit.
  - **Fill time:** person-like input took 95–116 s on Greenhouse and 41–55 s on Lever, against 46–47 s and 7–12 s direct. That is below the research's 2–4 minute target, because no stretching was added.
  - **Same answers either way:** person-like and direct fills produced the same filled counts.
  - **Resume:** it shows as not filled in these runs only because the strict live mode blocks the upload itself.
- **Found while testing:** the recorded SharkNinja form has a *required* marketing-consent question. The app never answers consents, so that form always ends with you, and automatic mode never submits it.
- **Not verified:**
  - A real submit, in any mode.
  - Lever's hCaptcha passive pass after disconnecting (the research's `execute` measurement wasn't run).
  - Whether `--disable-blink-features` shows an infobar on screen.
  - Pasting in headful Chrome. In headless runs the clipboard API may be unavailable, and then the app types instead.
- **Morning checklist:**
  1. Watch person-like filling on screen, with the fake person and every write blocked:
     `corepack pnpm exec tsx scripts/live-fill-check.ts --onscreen <Greenhouse or Lever posting URL>`
     Check that no infobar shows, the typing looks natural, and the result line has `probeDetached: 0` and `webdriver: false`.
  2. Make your first real submit in **manual** mode: prepare a Greenhouse job you want, **Fill in background**, **Take over**, check the answers, then click Submit yourself. Confirm the run ends **submitted** and a confirmation screenshot is kept. Then do the same on a Lever job and note whether hCaptcha passes without a challenge.
  3. Only after that, try **dashboard** mode on one job. Turn **auto** on only once dashboard submits confirm reliably. Auto submits can be flagged by sites, Greenhouse may email a verification code, and Lever may refuse with "error verifying your application". You're responsible for every answer, and the daily cap and one-per-company rule limit the damage.

## UI review pass 1: layout fixes and a UI check harness (2026-11-30)

- **New `corepack pnpm test:ui`** (`scripts/ui-check.ts`): a headless walk through every screen at 1440×900 and 390×844.
  - **What it records:** console errors, failed requests, horizontal overflow, covered or unnamed controls, clipped text and small tap targets.
  - **Output:** screenshots plus a summary.
  - **Safety:** it only talks to localhost, and it never clicks anything that fills, scores or fetches.
  - **Seed:** `scripts/ui-seed.ts` seeds a scratch data folder offline, with the fake person, fixture jobs and forms, fake scores and runs.
  - Kept out of `pnpm test`, because it needs a running server. Details are in `docs/ui-review.md`.
- **Fixed** (12 issues, listed in `docs/ui-review.md`):
  - **Phone navigation:** it no longer widens the page past the screen.
  - **Job board on phones:**
    - Tabs no longer cover "Hide ineligible".
    - Category and Term are readable.
    - A narrower table drops Location and Posted.
  - **Swipe:**
    - The card and its buttons fit 1440×900 and 1366×768 laptops.
    - Requirement bullets show again.
    - Long requirement lists no longer cover "Open posting".
    - The card no longer promises scoring on swipe when that setting is off.
  - **Resume review:** it stacks on phones, and its columns line up on desktop.
  - **Avatars:** the job board and Swipe use the same company initials.
  - **Tap targets:** the small text controls are bigger.
- **Tests:** 7 new (`tests/ui-check-lib.test.ts`, `tests/web-format.test.ts`). No `src/` code changed.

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
