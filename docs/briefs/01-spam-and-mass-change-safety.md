# Brief 01: Spam and mass-change safety (do this first)

## 1. Goal

The user's words: "fix errors that would result in mass changes/spam applying or add a delay and confirmation between interested swipes".

Make it impossible, by accident, to queue dozens of application fills (or dozens of status changes) in seconds. After this brief, one stray key-repeat, double click, Select-all or race cannot start more than a handful of fills, and a fill never starts without a deliberate confirmation.

## 2. Current state (read these first)

Every path that enqueues work or changes statuses today:

| Path | Code | What happens |
| --- | --- | --- |
| Swipe right | `web/src/pages/SwipePage.tsx` `decide()` then `save.mutate` -> `PATCH /api/jobs/:id` (`src/server/routes/jobs.ts`) -> `statusChanged()` (`src/queue/index.ts`) -> `WorkQueue.onInterested` | Immediately enqueues a `score` item (setting `autoScoreInterested`) and a `fill` item (setting `fillInterested`, default **on**). The fill starts as soon as the queue is free. |
| Keyboard | `SwipePage.tsx` `onKey` handler | ArrowRight calls `decide('interested')` with **no `e.repeat` check and no minimum interval**. Holding the key swipes through the whole deck at the OS repeat rate (about 30 per second). Each swipe is a PATCH and a fill. |
| Board bulk bar | `web/src/pages/JobsPage.tsx` `bulk` mutation -> `POST /api/jobs/bulk-status` | Body allows up to 10,000 ids, no confirmation. Select-all then "interested" enqueues a score and fill for every selected job. `bulkSetStatus` sets all ids and `statusChanged` enqueues for **all ids, even ones already Interested** (finished or cancelled items are not deduped; only pending ones are, in `WorkQueue.enqueue`). |
| Fill all Interested | `POST /api/queue/fill-interested` (`src/server/routes/queue.ts`) -> `WorkQueue.fillInterested` | Enqueues a fill for every Interested Greenhouse/Lever job. One click, no count, no confirm. |
| Score eligible | `POST /api/queue/score-eligible` -> `scoreEligible()` | Scores every eligible unscored job (model cost only). One click, no confirm. |
| Generic enqueue | `POST /api/queue/enqueue` | `jobIds` up to 5,000. Used by the UI for single jobs. |
| Pull trigger | `POST /api/jobs/pull` -> `queue.onPulled(summary.id)` | Enqueues a **score** for each new eligible job (not fills). Safe for applying, but can be a few hundred model calls. |
| Undo | `SwipePage.tsx` `undo()` -> `save.mutate({ status: 'new' })` | Sends a second PATCH. `onNotInterested` cancels only `queued` and `paused` items; a `running` fill continues. Two PATCHes can arrive out of order, because each `save.mutate` is an independent request. |
| Auto-submit | `src/apply/runs.ts` `autoSubmitBlocker`, `executeRun` | In `submitMode: 'auto'`, a finished fill submits by itself (daily cap `autoSubmitDailyCap`, default 15, one application per company per 30 days). Combined with swipe-queues-fill this is the worst case: a spammed swipe can lead to submitted applications. |

Already good: `WorkQueue.enqueue` skips a job that has a pending item of the same kind; `runFill` rechecks `userStatus === 'interested'`, eligibility, and "already applied"; fills run one at a time, never two for one company, and stop at `WAITING_CAP` (5) forms waiting for the user.

Gaps to close: key repeat, no confirmation before a fill starts, no daily fill cap or spacing between fill starts, bulk and PATCH are not idempotent, undo races, a running fill is not stopped when the job leaves Interested.

## 3. Design decisions

1. **Fills need one confirmation. [default - user may change]** Marking Interested queues the **score** only. The job also appears in a **"Ready to fill" tray** (Applying page, plus a count in the header indicator). One button, "Start filling N applications", queues the fills. Setting `fillInterested` becomes `fillMode: 'confirm' | 'immediate' | 'off'`, default `'confirm'` (migrate the old boolean: `true` -> `'confirm'`, `false` -> `'off'`; `'immediate'` is opt-in and shows a warning).
2. **No grace-period timer on the server.** `CLAUDE.md` bans timers and background polling, so a "queue it in 10 seconds unless undone" delay is not built in the server. The confirm tray is the delay. Undo before confirming just removes the job from the tray.
3. **Spacing between fill starts: awaited, not scheduled. [default 45 s, min 0, max 600; user may change]** In `runFill`, before opening the browser, `await` a sleep for the remaining spacing since the previous fill's `finishedAt` (an awaited delay inside a running item, not a background timer). The item shows `detail: 'pacing: waiting Ns'` and stays cancellable? (A `running` item is not cancellable today; make the pacing wait abortable by `cancel`.)
4. **Daily fill cap. [default 25 fills per rolling local day; setting `dailyFillCap`, 1-100]** Count `work_items` with `kind = 'fill'` and `startedAt` today. At the cap, remaining fills stay `queued` with `fillBlocked` text "Daily fill cap reached (25). Raise it in Settings, or continue tomorrow." (Resume is by button, so nothing wakes up on its own: the next kick after midnight happens when the user does anything that kicks.)
5. **Confirm every bulk action over 3 jobs. [default threshold 3]** Client dialog states the count and the effect ("Mark 40 jobs Interested. This adds them to Ready to fill, and scores them."). The server also enforces it: `POST /jobs/bulk-status` with `userStatus: 'interested'` and more than 25 ids needs `confirm: true`, otherwise 400 "Confirm marking N jobs Interested". The id cap drops from 10,000 to 2,000.
6. **Server idempotency.** `bulkSetStatus` and `PATCH` return which ids really changed; `statusChanged` is called with only those. Marking an already-Interested job Interested again is a no-op. A job that finished a fill in the last 24 hours, or whose latest run is waiting for the user or submitted, never gets a new fill item from `enqueue` (reason shown in the queue).
7. **Swipe key protection.** Ignore `e.repeat`. Minimum 350 ms between swipes from the keyboard (a swipe inside the window is dropped, not queued). After 5 Interested swipes inside 10 seconds, show a non-blocking banner "Slow down: that's 5 in 10 seconds" and pause key-swiping for 3 seconds (a UI-only timer, which is fine: it starts no network call).
8. **Undo stops work.** Undo sends `PATCH status: 'new'`; the server cancels queued/paused items and sets `cancelRequested` for a running fill (the existing run cancel path, `cancelRun` in `src/apply/runs.ts`). Serialize swipe PATCHes on the client (one in-flight chain per job id) so an undo can't overtake its swipe.
9. **Auto-submit never follows an unconfirmed fill. [default - user may change]** In `submitMode: 'auto'`, `autoSubmitBlocker` also requires that the fill item was started from the confirm tray or the button (add `work_items.confirmedAt`), and keeps a minimum 60 s gap between automatic submits (research doc section 4.9 suggests 30-120 s). `fillMode: 'immediate'` plus `submitMode: 'auto'` is refused in Settings with an explanation.

## 4. Implementation plan

1. **Settings** (`src/config.ts`, `src/server/routes/settings.ts`, `web/src/pages/SettingsPage.tsx`): replace `fillInterested` with `fillMode`; add `dailyFillCap`, `fillSpacingSeconds`. Keep reading the old key for one release (migrate in `loadConfig`/`saveSettings`). Update `.env.example` only if these were env-driven (check).
2. **Schema**: new migration `0007_fill_safety.sql` (generate with drizzle, next after `0006_work_queue`): `work_items.confirmed_at integer`. Nothing else is needed for the tray: "Ready to fill" is derived (Interested, active, eligible, supported site, no pending/finished-today fill item, no submitted run).
3. **Queue** (`src/queue/index.ts`):
   - `onInterested`: enqueue `score` only when `fillMode !== 'immediate'`; for `'immediate'` keep today's behavior but go through the same caps.
   - New `readyToFill(): JobSummary[]` and `confirmFill(jobIds: number[]): number` (sets `confirmedAt`, enqueues fills, enforces the per-call cap of 25).
   - `fillBlockedReason()`: add the daily cap.
   - `runFill`: pacing wait; recheck `userStatus` after `prepareApplication` and before `startRun`.
   - `onNotInterested`: also cancel a running fill via `cancelRun`.
   - `enqueue('fill')`: refuse jobs with a recent finished fill or a waiting/submitted latest run.
4. **Routes**: `GET /api/queue/ready`, `POST /api/queue/confirm-fill { jobIds }`; make `POST /queue/fill-interested` go through `readyToFill` and require `{ confirm: true, expected: N }` (the count the user saw; if the number differs, 409 and the UI re-asks). `POST /jobs/bulk-status` as in decision 5. Return `changedIds` from `bulkSetStatus` (`src/jobs/queries.ts`) and `patchJob`.
5. **Swipe UI** (`SwipePage.tsx`): the `e.repeat` check and minimum interval in `onKey`; the 5-in-10-seconds banner; a per-job PATCH chain; the toast "Marked Interested. Ready to fill: 7" linking to the tray. Update the sidebar copy: "Swipe right to score it" stays, add "Fills start when you confirm".
6. **Board UI** (`JobsPage.tsx`): a confirm dialog (reuse the Check-before-submitting dialog styles in `web/src/pages/jobs/ApplicationPanel.tsx`) for bulk actions over 3; pass `confirm: true`.
7. **Applying page** (`web/src/pages/ApplyingPage.tsx`, `applying/QueueSection.tsx`): a "Ready to fill" section with checkboxes (all ticked, max 25 per click), a "Start filling N applications" button and a confirm line that shows the daily cap left. Header `QueueIndicator` shows "N ready to fill" linking to it.
8. **SPEC.md**: update "Work queue" (what adds work, fill items, API list) and Settings. **CHANGELOG.md**: new top entry.

## 5. Tests

Unit/integration (extend `tests/queue.test.ts` style: `setup()`, `addJob()`, `FakeLlmClient`, `runDeps.openPage` that throws "no browser in tests", never real time):

- `tests/queue-safety.test.ts`:
  - 20 rapid `PATCH interested` calls, `fillMode: 'confirm'`: 20 score items, **0 fill items**, `readyToFill()` returns 20.
  - `confirm-fill` with 30 ids is capped at 25; with 5 ids queues 5 and sets `confirmedAt`.
  - Same PATCH twice: the second is a no-op (`changedIds` empty), no new items.
  - `bulk-status` interested with 40 ids and no `confirm` returns 400; with `confirm: true` works; 3 ids needs none.
  - Toggle Interested, new, Interested, new, Interested: at most one pending fill item; a finished fill (state `done`, today) blocks a new one.
  - Undo during a running fill cancels the run (fake `executeRun` honoring `cancelRequested`).
  - Daily cap: after `dailyFillCap` fills started today, the next stays queued and `fillBlocked` says so; the next local day it runs.
  - Spacing: with an injected `sleep` the second fill waits the remaining seconds (inject `deps.sleep`, never real time).
  - Auto mode: a fill without `confirmedAt` is refused by `autoSubmitBlocker`.
  - `fillMode: 'off'` queues no fill at all.
- A web unit test for the key guard: extract `makeSwipeGate()` into `web/src/pages/swipe-gate.ts` (pure, takes `now`), tested in `tests/web-format.test.ts` style: repeat events ignored, 350 ms spacing, the banner flag after 5 in 10 s.

UI harness (`scripts/ui-check.ts`, `scripts/ui-seed.ts`; the seed keeps the queue switches off, so add `fillMode: 'confirm'` and leave `autoScoreInterested` off):

- Step `ready-to-fill`: on `#/applying` the "Ready to fill" section shows the seeded Interested jobs; the Start button opens a confirm region; press **Not yet** only (the check never starts fills).
- Step `swipe-key-repeat`: on `#/swipe`, `page.keyboard.down('ArrowRight')` held, using `repeat` events via `page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: true })))` x 30; assert at most 1 job changed (`GET /api/jobs` count of `interested`).
- Step `bulk-confirm`: on the board select 5 rows, press "interested"; assert the dialog appears; press Cancel.

Scenario scripts for a QA agent (scratch server on 4417/5273, models blanked, seed with `--active` not needed):

1. Seed, start servers. Open `#/swipe`. Hold ArrowRight for 3 seconds. Expect: 1-3 jobs Interested, the "Slow down" banner, `GET /api/queue` shows 0 fill items.
2. Click Interested 6 times by hand over 20 seconds. Open `#/applying`: "Ready to fill 6". Click "Start filling 6", Confirm. Expect the queue to show 6 fill items; with `openPage` unavailable in the scratch server they fail quickly with "no browser" or stay blocked by spacing. (Use `strictWrites` and the fake person only if a browser is available; otherwise stop at the queue state.)
3. Board: select-all (hundreds) and press interested. Expect the dialog and, with Confirm, the 25-per-click limit on the tray, never 100s of fills.
4. Swipe Interested then immediately Undo, 10 times quickly: final state `new`, no pending items, no runs.

## 6. Acceptance criteria

- Holding the swipe keys changes at most one job per 350 ms and never queues a fill.
- With defaults, no fill item exists until the user confirms in the tray; each confirmation queues at most 25.
- Bulk actions over 3 need a confirm in the UI; the API refuses an unconfirmed bulk Interested over 25.
- Re-sending the same status change creates no new queue items.
- Daily cap and spacing hold in tests with an injected clock and sleep.
- `corepack pnpm test`, typecheck and lint are clean; `scripts/ui-check.ts` passes with the new steps.
- `SPEC.md` and `CHANGELOG.md` updated.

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

- **Confirm friction.** The user liked the swipe-and-forget flow. Default is `'confirm'`; `'immediate'` stays available (with the caps). Ask in the morning which they prefer.
- **Migrating `fillInterested`** needs care: settings are stored in a file (see `saveSettings` in `src/config.ts`); check how unknown keys are handled so old files still load.
- **Cap day boundary** uses the computer's local time; no timer wakes the queue at midnight (by design).
- `cancelRun` on a running fill needs the run's cancel path to be safe mid-field; reuse the existing "Cancel" behavior, do not invent a new one. Cancel is not allowed while `submitting` (existing rule).
- Open: should `Pull jobs` scoring also have a cap (a few hundred model calls)? Not changed here; the pull toast already says how many were queued.
