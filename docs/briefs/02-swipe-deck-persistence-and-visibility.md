# Brief 02: Swipe deck that doesn't restart, and in-process work you can open

## 1. Goal

The user's words: "fix swipe card queue to not restart and have a user be easily able to open what is in process".

Two outcomes:
1. The Swipe deck keeps its place (position, history, "liked this session", order) when you switch to the Board or another page and come back, when the jobs list refetches because a score landed, and after a page reload.
2. Anything in process (scoring, queued to fill, filling, waiting for you) is one click from the job panel or the Applying page, from the header, the Swipe sidebar and the cards.

## 2. Current state

Why the deck restarts (found by reading the code; reproduce first with the scenario in section 5, because some causes are inferred):

- `web/src/App.tsx` renders **one page component at a time** (`route.page === 'swipe' && <SwipePage />`). Leaving `#/swipe` unmounts `SwipePage`, so every `useState` in it is lost: `deck` (the snapshot of job ids), `pos`, `history` (undo), `liked` ("LIKED THIS SESSION"), `skipped`, `category`, `hideIneligible`, `practice`.
- On return, the effect in `SwipePage.tsx` (deps `[loaded, category, hideIneligible, deckKey]`) calls `buildDeck(jobs, ...)` again. Decided jobs are gone (`buildDeck` keeps only `userStatus === 'new'`), so it *looks* like it continues, but:
  - progress resets to "0 of N reviewed", the liked list and undo history are empty;
  - the order is recomputed: `buildDeck` (`src/shared/swipe.ts`) sorts by eligibility, then score, then date, so scores that landed while away reshuffle the deck, and the card you had on top may now be far down;
  - **Practice mode** swipes are never saved, so returning restarts the deck at the first card;
  - a deck built before `jobsQ` finished (the `loaded` flag) can be rebuilt once more when the list arrives.
- `useQueue` (`web/src/queue.ts`) invalidates `['jobs']` when `scoredDone` changes. That refetch replaces `jobs`, but the deck is an id snapshot, so it does not reorder mid-session; check that nothing else triggers `setDeck` (the `loaded` boolean is stable). Verify with a test.
- Nothing is persisted: no localStorage for deck state (only `swipe.autoDetails`), no server state.
- Job panel deep links don't exist: `JobsPage.tsx` keeps `openId` in `useState`, and `web/src/router.ts` has no `jobs/:id` route. So the header indicator (`web/src/components/QueueIndicator.tsx`) can only link to `#/applying`, and queue rows can't open a job.
- Queue state per job already exists: `GET /api/queue` -> `QueueStatus.items` with `jobId`, `kind`, `state`, `detail`, `runId`; `latestByJob()` and `queueLabel()` in `web/src/queue.ts` turn them into labels ("scoring...", "queued to fill", "filled: ready for review"). The Swipe sidebar already shows them under "LIKED THIS SESSION", but only for jobs liked in the current mount, and each title links to the external posting, not the app.

## 3. Design decisions

1. **Persist the deck on the server, keyed by deck signature. [default - user may change]** New table `swipe_decks` (one row per signature): `signature` (hash of category + hideIneligible + sort + practice flag), `jobIds` (JSON array of the snapshot), `pos`, `createdAt`, `updatedAt`. The page restores it on mount and writes `pos` on every swipe (a local API call). Reason: the user wants it to survive browser storage clears, reloads, and a second tab; localStorage is only a per-tab fallback for the unsent `pos`, and not authoritative.
   - Rejected: URL-only (`#/swipe?pos=12`) cannot hold a 700-id snapshot; it stays as a cheap addition for the *current job id*: `#/swipe/123` so a refresh lands on the same card.
2. **A deck is valid until the user presses "New deck" or the filters change.** On restore, drop ids whose job is no longer `new` or `active` (decided elsewhere, closed), keep order, and keep `pos` pointing at the same job id (store `currentJobId`, not just an index). Jobs that appeared since (new pull) are **not** inserted mid-deck; show a chip "12 new jobs since this deck. Start a new deck" instead. (Order is brief 03's concern; a new deck uses its order.)
3. **"Liked this session" becomes "Interested lately".** Computed from the server: jobs with `userStatus === 'interested'` ordered by the time they were marked (add `jobs.statusChangedAt`, set on every status change; needed anyway for brief 03 sorting and for the confirm tray in brief 01), limited to the last 24 hours. Undo history is persisted with the deck row (`history` JSON, last 50).
4. **Practice mode is its own deck signature** and stores `pos` too, so returning does not restart. Practice swipes still never write job statuses.
5. **One "In process" place, reachable everywhere. [default - user may change]**
   - Header `QueueIndicator`: clicking opens a small popover (not just a link to Applying) listing in-process jobs (max 8) with state labels; each row opens the job panel; the footer links to "Open the Applying page" (`#/applying`).
   - Swipe sidebar gets an **"IN PROCESS"** section above "LIKED": every job with a pending or waiting item, not only this session's likes. Each row: title (opens the in-app job panel), company, state label (reuse `queueLabel`), and an "Applying" link when a run exists.
   - Cards of jobs already in process (can occur after "back to deck") show the state label.
6. **Real routes for the job panel.** Extend `web/src/router.ts`: `{ page: 'jobs'; id?: number }` parsing `#/jobs/123`. `JobsPage` derives `openId` from the route and updates the hash on open/close (replace `useState` for `openId`). Add `{ page: 'swipe'; id?: number }` similarly. `JobPanel` already takes `id` and `onClose`.
7. The swipe deck and queue labels read the same React Query caches (`['jobs', false]`, `['queue']`), so no new polling is added. The queue is still read locally, every 2 s only while items are pending (existing rule).

## 4. Implementation plan

1. **Schema**: migration `0007_swipe_decks.sql` (or one combined migration with other briefs; coordinate so numbers don't collide: see the index README): `swipe_decks` as above; `jobs.status_changed_at integer` (backfill with `date_updated`). Set it in `patchJob`/`bulkSetStatus` (`src/jobs/queries.ts`).
2. **Shared** `src/shared/swipe.ts`: `deckSignature(opts)`, `reconcileDeck(savedIds, currentJobs, savedPos, currentJobId)` (pure; returns `{ ids, pos, droppedCount, newSince }`), keeping `buildDeck` as is (brief 03 changes its sort).
3. **Server**: `src/server/routes/swipe.ts` (new, register in `src/server/app.ts`): `GET /api/swipe/deck?sig=...`, `PUT /api/swipe/deck` (`{ signature, jobIds, pos, currentJobId, history }`), `DELETE /api/swipe/deck?sig=...` (New deck). Size cap 5,000 ids. A `GET /api/queue/in-process` convenience is optional: derive client-side from `GET /api/queue` instead.
4. **SwipePage.tsx**: replace the `useEffect` that always rebuilds with: load saved deck for the current signature; if present, `reconcileDeck`; else build and `PUT`. Write `pos`/`currentJobId` after each `decide`/`undo` (debounce the PUT with a trailing call on unmount; navigation must not lose the last swipe, so also `sendBeacon`-style `keepalive: true` fetch in the cleanup). Keep `exiting`/drag state local (pure UI).
5. **Router + JobsPage**: `#/jobs/:id` opens the panel; closing returns to `#/jobs`. Keep the Back button behavior sensible (push on open, replace on close).
6. **In-process UI**: new `web/src/components/InProcess.tsx` used by the header popover and the Swipe sidebar, built from `useQueue()` + a `useJobsById` lookup (`['jobs', false]` cache; fall back to `GET /jobs/:id`). Rows are links `#/jobs/:id`.
7. **Accessibility**: the popover is a disclosure button with `aria-expanded`, rows are real links, tap targets at least 24 px (the UI review's phone rule), Escape closes.
8. **Docs**: SPEC "Swipe review" and "Work queue" UI bullets; CHANGELOG; `docs/ui-review.md` gets a pass-3 note listing the new steps.

## 5. Tests

Unit / integration (offline):
- `tests/swipe-deck.test.ts`: `deckSignature` is stable for equal options and differs per category/practice; `reconcileDeck` drops decided and closed jobs, keeps the current job's position when earlier ids vanish, reports `newSince`, and never inserts new jobs mid-deck; a deck saved before scores landed keeps its order after `buildDeck` would reshuffle.
- Route tests (extend `tests/server.test.ts` style with `buildApp` + `TEST_TOKEN`): PUT then GET round-trips; `DELETE` resets; a 5,001-id body is rejected; the token is required.
- `tests/queue.test.ts` addition: `statusChangedAt` updates on PATCH and bulk, and not on a no-op.
- `tests/web-format.test.ts` style: the router parses `#/jobs/12`, `#/swipe/12`, `#/jobs`, junk.

UI harness (`scripts/ui-check.ts`; seed with the deck + queue items in several states):
- `swipe-persist`: on `#/swipe`, click Interested twice, note the top card's title, go `#/jobs`, go `#/swipe`; assert the same title is on top and "2 of N reviewed" shows (or the saved position); reload the page and assert again.
- `swipe-in-process`: the sidebar "In process" lists the seeded queued/running/waiting jobs; click one row; assert the URL becomes `#/jobs/<id>` and the panel heading shows the title; press Escape and assert `#/jobs`.
- `header-in-process`: open the header popover, assert the rows and the "Open the Applying page" link, close with Escape.
- Add the new steps to the phone viewport too; the check already fails on horizontal overflow and tap targets under 24 px.

Scenario scripts for a QA agent (scratch server 4417/5273, `--active` seed for queue items, models blanked, fill switches off):
1. Open `#/swipe`. Swipe Interested on 5 jobs (button or ArrowRight with 400 ms between). Open `#/jobs`, wait 5 s, return to `#/swipe`. Expect: the deck continues at the 6th card, "5 interested" in the stats, all 5 visible in "In process" or "Interested lately" with their queue state, the same card order as before leaving.
2. While away (second tab or a `curl` to `POST /api/jobs/:id/match` with a fake model response), let a score land; return and confirm the deck did not reshuffle and shows "N new since" only after a pull.
3. Turn Practice on, swipe 3 cards, navigate away and back: deck continues at card 4, no status changed on the server.
4. Press New deck: position 0, saved deck replaced. Reload mid-deck: same card.
5. From the header popover, open an in-process job's panel, press Esc, browser Back works.

## 6. Acceptance criteria

- The scenario "swipe Interested on 5 jobs, switch to the Board, come back" continues at the same place; all 5 are visible in an In process list with correct state labels, and each opens its job panel in one click.
- Reload keeps position; "New deck" and filter changes (not refetches) are the only ways to rebuild.
- `#/jobs/:id` deep links work, including from the header.
- No new polling; `corepack pnpm test`, typecheck, lint pass; UI check clean (it ignores the existing transient "Copied." toast finding).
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

- **Root cause uncertainty.** The most likely causes are unmount state loss and rebuild-on-mount. If the user sees restarts *without* leaving the page, also check React Query refetch (`staleTime`), `StrictMode` double effects and the `loaded` dependency; add a test that a `['jobs']` refetch does not call `setDeck`.
- **Server-persisted deck vs simplicity.** A smaller alternative is a module-level store in the web app (survives navigation, not reload). Chosen: server, because the user asked for "not only localStorage". Ask if the extra table is wanted.
- **Staleness:** a saved deck can contain jobs that became ineligible after a profile edit. Reconcile only drops decided/closed jobs; eligibility changes are shown on the card, not by reordering.
- Brief 03 changes the deck order and filters; its signature must include the sort and the "show ineligible" choice, so build both against the same `deckSignature`.
- The header popover adds interactive UI to a very small `workspace-header`; check the phone layout (390 px).
