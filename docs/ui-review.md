# UI review

Pass 1: Nov 30, 2026. Pass 2 (the implementor's new apply screens) comes later.

Everything below was found by `scripts/ui-check.ts`, a headless run through every screen at desktop (1440×900) and phone (390×844) sizes, and by reading the screenshots. The app is dark-only (`color-scheme: dark`), so there is no light mode to check.

## How to run it

1. **Seed a scratch data folder.** Stop any dev server that uses it first.

   ```
   DATA_DIR=<scratch> corepack pnpm exec tsx scripts/ui-seed.ts
   ```

   The seed is offline. It contains:
   - the fake person from `tests/helpers.ts`;
   - jobs from `fixtures/listings-slice.json`;
   - the recorded Greenhouse and Lever forms;
   - a recorded resume import;
   - fake scores and runs.

   Swiping right doesn't score or fill: the seed turns off `autoScoreInterested` and `scoreAfterPull` and keeps `fillMode: 'confirm'`, so the work queue never fetches, calls a model or opens a browser. Three Interested jobs wait in Ready to fill; the check opens its confirm box and presses only **Not yet**. The seed adds queue items in every finished state, plus paused ones. Run it again with `--active` after the server starts, to add queued and running items and a submitting run. The check never presses Resume queue, Score eligible, or Confirm in Ready to fill.

2. **Start a dev server on spare ports, with `QUIPPLY_NO_BROWSER=1` and the model keys blanked,** so nothing can open a browser, reach a job site through one, or call a model:

   ```
   DATA_DIR=<scratch> QUIPPLY_NO_BROWSER=1 PORT=4417 DEV_WEB_PORT=5273 GEMINI_API_KEY= TAMU_CHAT_API_KEY= ANTHROPIC_API_KEY= corepack pnpm dev
   ```

   **Every scratch or QA server must start with `QUIPPLY_NO_BROWSER=1`.** With it, every browser opener (the app's own Chrome off-screen, on-screen or headless, and the description renderer) throws before launching, and a queue fill ends `failed` with "Browser disabled (QUIPPLY_NO_BROWSER)" before it reads the form. The check refuses to run against a server without it (`GET /api/settings` → `noBrowser`). Its own headless browser only loads the local dashboard. Holding fills behind the waiting-for-you cap is not enough: the old `applying-remove` step removed a job's latest waiting run, a slot opened, and a confirmed fill opened a real job site. The step now removes only an earlier run and checks that the waiting count didn't change.

3. **Run the check:**

   ```
   corepack pnpm test:ui -- --base http://127.0.0.1:5273 --out <folder> --pass <name>
   ```

   It writes a screenshot per step, plus `summary.json` and `summary.md`.

**If someone else is editing `src/` while you check:** run the API without watch mode, or every edit restarts it and the check records 502s. Use `corepack pnpm exec concurrently -k "tsx src/server/index.ts" "vite"` with the same environment variables.

**What the check records and how it scores:**
- **Fails (exits 1):**
  - console errors
  - failed `/api` requests
  - any request to a non-localhost host (blocked and reported)
  - horizontal overflow
  - an interaction that didn't work
- **Warnings only:**
  - unnamed controls
  - controls covered by other elements
  - text clipped without an ellipsis
  - tap targets under 24px on a phone

**What it never does:** click Fill, Take over, Score, Fetch description, Get details or Open posting. New tabs are closed straight away. It isn't part of `pnpm test`, because it needs a running server.

## Bugs found (pass 1)

Screenshots are in the session scratchpad, under `ui-shots/before/<desktop|mobile>/` and `ui-shots/after3/<desktop|mobile>/`.

| # | Where | Bug | Fixed |
|---|---|---|---|
| 1 | Every screen, phone | The top navigation didn't fit. The page was 497px wide in a 390px screen, "Settings" and "Applying" were off-screen, and labels wrapped onto two lines (`mobile/01-jobs.png`) | Yes. The brand gets its own row, and the links sit in one row that scrolls sideways without labels wrapping |
| 2 | Job board, phone | The status tabs ran under "Hide ineligible", so "Skipped" and "All jobs" were covered and couldn't be tapped | Yes. The tabs get their own row, with the checkbox below |
| 3 | Job board, phone | The Category and Term dropdowns were squeezed to about 45px. Their labels ran together ("Category Term") and their values were invisible | Yes. Two filters per row |
| 4 | Job board, phone | The table was 820px wide inside a 358px card, so it had to be scrolled sideways, and titles were cut to "Data Engi…" | Yes. Phones drop the Location and Posted columns and the logo tile, and titles wrap to two lines. Column widths come from `--jobs-grid` in `index.css` |
| 5 | Swipe card | Key requirements had no bullets: the two-line clamp (`display: -webkit-box`) removes list markers | Yes. The bullets are drawn with CSS |
| 6 | Swipe, laptop | At 1440×900 the Skip and Interested buttons were below the fold. At 1366×768 they were well below it | Yes. "New deck" moved up next to the heading, and the card height follows the window. Short windows hide the intro line, and the requirements list fades instead of pushing "Open posting" off the card. The buttons now show at both sizes |
| 7 | Swipe, phone | Long requirement lists covered the "Open posting" button | Yes. Only the details block shrinks, and the title and other content keep their height |
| 8 | Swipe card | It said "Swipe right to score it" even when scoring on Interested was turned off in Settings | Yes. It now reads the setting ("Score it from the job board") |
| 9 | Resume import, phone | The review table scrolled sideways, cutting off "From resume" and the current values | Yes. Each row stacks Current and From resume under the field, with labels |
| 10 | Resume import, desktop | Each section's table had its own column widths, so the columns didn't line up from card to card | Yes. Fixed table layout |
| 11 | Job board and Swipe | The company avatars used different initials: the board took the first two letters ("FI"), Swipe took the first letter of each word ("F") | Yes. One `companyInitials()` in `web/src/format.ts`, tested. The avatars are marked decorative |
| 12 | Several, phone | Tap targets of 13–20px: sort headers, "Reset all", "Show all platforms", clear search, "Open posting ↗", "Show all", skill "×", the resume file name, "← Profile", the liked-job links, "Edit preferences" | Yes, all except the company link on the Applying page (pass 2) |

## Not bugs, but worth knowing

- **Profile save:** the first check runs reported "Save didn't enable". The cause was the check itself, which typed the value that was already saved. The check now types a new value each run.
- **Stale scores:** after a profile edit, every score shows "profile changed since". That's correct: the check edits the profile.

## Still open

- **Company logos:** cards and rows use initials. Real logos need a logo service, which is waiting on your approval as a new service.
- **Applying page:** the company link is a 17px-high tap target on phones. That page is the implementor's for now, so it's in pass 2.
- **Job board on phones:** it scrolls as one long page, so after scrolling down the filters are out of reach. A sticky filter bar or a filter sheet would help.
- **Swipe at 1366×768:** the page still scrolls by about 15px. The buttons are fully visible.

## For the implementor

- **Applying page, phone:** the "SharkNinja" link under each question is 52×17px. Give it some vertical padding.
- **Job panel › Application, desktop:** each question's "Save" button sits right next to its dropdown, but is a ghost button that looks disabled until something is picked. That's fine, but the disabled and enabled states look almost the same.
- **API restarts:** while the API restarts after an edit (tsx watch), the dashboard shows 502s for a second, and one check run caught it. That isn't a product bug.
- **No server changes:** pass 1 changed nothing under `src/`. All the fixes are in `web/` and `scripts/`.

## Pass 2 (Nov 30, 2026): the submit modes, takeover tools and run history

**Seed** (`scripts/ui-seed.ts`) now has runs in every state the Applying page shows:
- SharkNinja: a newest run with 2 unverified fields, plus 2 earlier runs.
- Exowatt: ready for review, plus 1 earlier run.
- Example Robotics: a run whose plan changed since.
- Two submitted runs, one of them auto-submitted, and one sent without confirmation (all locked).
- One failed run.

`--active` adds a run that is submitting right now, for the Now applying card. Run it after the server starts, because the server marks active runs as interrupted when it starts.

**States the seed can't make:** a window that's open, a form ready to submit, and a form the site wiped exist only while a browser window is open. The check gets them by changing the local API response in the page (`mockJson` in `scripts/ui-check.ts`). It never presses **Submit application**, **Fill**, **Refill** or **Take over**. It does press **Remove** once, on a seeded earlier run, in the desktop pass only.

**New check steps:**
- the earlier-runs expander and **Remove**;
- the "check it" badge on unverified fields;
- **Submit…** opening the confirm list, and **Not yet** closing it;
- **Refill** with the wiped-form note;
- **Finish in your own browser** with a working **Copy** (the toast says "Copied.");
- the three submit modes in Settings.

The profile-edit step moved to the end, so it no longer makes every later screen "changed since".

**Found and fixed:**

| # | Where | Bug | Fix |
|---|---|---|---|
| 13 | Applying, phone | Run rows squeezed the job title to one or two letters ("Re…", "S…") next to the badges and buttons | On narrow screens the title gets its own line, and the badges and buttons wrap below it |
| 14 | Applying and the job panel | **Cancel** was offered while a run was submitting, but a press already under way can't be cancelled | It's hidden while submitting, and the text says the submit can't be cancelled once it starts |
| 15 | Job panel › Fill the form | The four or five action buttons wrapped unevenly beside the title, and on phones Submit… dropped onto a line by itself | The title and status sit on one line, and the actions on their own row below |
| 16 | Job panel, wiped form | The "site refused the submit" note and the generic "your turn in the window" note showed together | Only the wiped-form note shows, because it already says what to do |
| 17 | Job panel | **Finish in your own browser** was a 16px-high underlined link at the end of a long paragraph | It's a real button on its own line. "Open the posting" in the copy list is bigger too |
| 18 | Settings › Applying | **Automatic submits per day** looked editable in every mode | It's read-only and dimmed unless "Submit automatically" is picked, with help text. It isn't `disabled`, because react-hook-form drops disabled fields when saving |
| 19 | Applying | "Show N earlier runs" was a 17px-high target | Padding added |

**Checked and fine:**
- The confirm list highlights sensitive and statement answers.
- The Save button turns primary only once a value is picked.
- "check it" badges show for unverified fields.
- 🔒 kept shows on sent runs, which have no **Remove**.
- The Auto-submitted badge shows.
- Fill again, Take over and Fill in a window match the run.
- The company links under each question on the Applying page are big enough now (the implementor added padding).

**Still open:**
- The "Copied." toast briefly covers the Copy button below it on a phone. It's a toast-position nit.
- The job panel's explanatory text is still long. A "How filling works" section that opens on demand would shorten it.

## Pass 2 targets (done; kept for reference)

- **`web/src/pages/jobs/ApplicationPanel.tsx`:**
  - the submit toggle and Submit button;
  - the confirm dialog listing every answer;
  - Refill after a wiped Lever form;
  - the `unverified` field status;
  - the new run states (`submitting`).
  - Check the phone layout of the question list and its Save buttons.
- **`web/src/pages/ApplyingPage.tsx`:**
  - Take over, Submit and Close window for each run;
  - the copy-answers panel ("Finish in your own browser");
  - tap targets.
- **`web/src/pages/SettingsPage.tsx`:**
  - the "Submit from the dashboard" toggle and its warning text;
  - the phone layout of the model fields.
- **Seed:** add `scripts/ui-seed.ts` runs in the new states (`submitting`, `submit_unconfirmed`, a wiped form) so the check reaches them without a browser.

## Pass 3 (Dec 1, 2026): the Observe theme (brief 08)

**Running both themes:** add `--theme classic` or `--theme observe` to the check. It saves that theme on the scratch server and in the browser before each viewport. Re-seed between passes so both start from the same data.

**Proving classic is unchanged:** every step now writes a computed-style dump next to its screenshot. Take a baseline (and a second baseline run, for noise) with the old code, then compare:

```
corepack pnpm exec tsx scripts/ui-compare.ts --a <out>/classic-baseline --b <out>/classic-after --noise <out>/classic-baseline-2 --allow-new appearance-card
```

On Dec 1: 0 style differences on 64 screens; 26 pixel-identical, 38 differing only in data (keyboard swipe timing, relative times), which also differ between two baseline runs.

**New checks:** the document must not scroll (a warning under classic, whose phone Swipe page always grew the document); observe primary controls at least 40px (44px on phones); new steps `swipe-fold` (1440x900 and 1366x768), `focus-ring`, `reduced-transparency` (CDP emulation), `reduced-motion` and `theme-switch`.

**Found and fixed while restyling (observe only):**
- The rising fade on the page container captured the fixed job drawer for half a second (a transformed ancestor), and briefly made the document 12px taller. The fade now runs on the page sections, and `main` clips.
- On phones the job drawer sat under the tab bar. It is now above it and nearly opaque.
- At 1366x768 the swipe buttons ended at 799px under the taller serif title. Short windows get a smaller title and card.
- Swipe and Sheets on phones now scroll inside `main`, not the document.

**Still open:** the resume review's sticky bar covers a row it scrolls over (warning, both themes in spirit); the short-window swipe card clips **Get details** behind Open posting, as in classic; glass scrolling performance at 2,000 rows wasn't measured.
