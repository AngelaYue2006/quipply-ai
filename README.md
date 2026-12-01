# Quipply

A local, single-user internship tracker. Enter your profile once (or import it from your resume), pull the current Simplify / Pitt CSC internship list with one button, and score each job against your profile: eligibility, strengths with evidence, and gaps. Triage jobs by swiping, keep your own spreadsheets next to the board, and prepare and fill applications (auto-apply, in progress).

Everything runs on your machine, and nothing runs on a timer. The only outside traffic is what you trigger:
- **Job data:** the listings file, and job description pages and APIs.
- **Model calls:** Gemini, Claude or TAMU AI Chat.
- **Auto-apply:** reading application forms from Greenhouse and Lever. When you click **Fill in background**, a hidden browser opens the Greenhouse form and attaches your resume, which uploads it to the company's Greenhouse before anything is submitted.

## Run it

Needs Node 22 and pnpm.

```sh
pnpm install
pnpm dev
```

Then open **http://127.0.0.1:5173**.

On first run `pnpm dev` creates `.env` (if missing) and adds a random `QUIPPLY_TOKEN`. You need one API key; resume import and Score match use it:
- `GEMINI_API_KEY`
- `ANTHROPIC_API_KEY` (Claude models)
- `TAMU_CHAT_API_KEY` (TAMU AI Chat, `protected.…` models)

The provider is picked from the model name on the Settings screen: `gemini-…`, `claude-…` or `protected.…`.

Background filling (auto-apply) needs a browser for Playwright, installed once:

```sh
pnpm exec playwright install chromium
```

Production-style: `pnpm build && pnpm start`, then open http://127.0.0.1:4317.

## Screens

| Screen | What it's for |
| --- | --- |
| Settings › Email | Optional Gmail connection (IMAP, app password in .env) so the app can read emailed verification codes and links, read-only, only while a run waits for one |
| Job board | Pull jobs, filter, mark status, fetch descriptions, score matches. The job panel prepares an application (Greenhouse, or Lever through the apply agent) and either fills it in a hidden browser, or opens Chrome, fills it while you watch and hands over so you finish and click Submit. Who presses Submit is Settings › Applying: you (default), the app after you approve every answer, or the app by itself when every check passes. Typing and mouse movement are person-like |
| Swipe | One job card at a time: right for interested, left to skip, Z to undo. Swipes set the same statuses as the board, and a right swipe adds the job to the work queue (scored, then its application filled; both can be turned off in Settings). Liked cards show their queue state from the server, so leaving the page loses nothing. The top card shows pay and key requirements once its description is fetched. Practice mode saves nothing |
| Applying | What auto-apply is filling right now, the **Ready to fill** tray (Interested jobs wait here; fills start only when you confirm, at most 25 per click), the work queue (scoring and filling, with cancel, pause/resume and **Score eligible**), questions it couldn't answer (answer once, used for every job), and recent runs with what each left for you. A queue indicator in the header shows progress on every page |
| Spreadsheets | Connect an `.xlsx` or `.csv` on this computer (or upload a copy) and edit it. Saves write back to the file after a backup, and refuse if the file changed on disk or is open in Excel |
| Your profile | Profile sections, resumes, resume import |
| Settings | Models, API key status, listings URL, pull window, cost so far |

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | API server (4317) + dashboard dev server (5173) |
| `pnpm test` | Unit tests (no network, no model calls) |
| `pnpm lint` / `pnpm typecheck` | ESLint / TypeScript |
| `pnpm db:generate` | Write a migration after changing `src/db/schema.ts` (applied automatically on start) |
| `pnpm match:demo <jobId>` | Print the exact prompt, input, raw model JSON and result for one job (calls the model) |
| `pnpm match:demo --profile p.json --job j.json --description d.txt` | Same, from files |

## Where things live

- `data/` (gitignored): your personal data.
  - The SQLite database, uploaded resumes and saved settings.
  - The auto-apply browser profile (`browser-profile/`) and run screenshots (`runs/`).
  - Uploaded spreadsheet copies (`sheets/`) and spreadsheet backups (`sheet-backups/`).
- `SPEC.md`: what's decided. That covers V1 (profile, board, matching), V2 auto-apply (milestones A1–A5), and swipe and spreadsheets.
- `CHANGELOG.md`: what's built, what's deferred, and what was verified.
- `docs/`: design notes.
  - `auto-apply-reliability.md`: failure modes and bot detection.
  - `manual-takeover.md`: a proposal with open decisions.
  - `general-applier.md`: the constrained apply agent (built for Lever) and the plan for other sites.
  - `working-piece.md`: a Nov 1 write-up of one matching run.
- `SPECv2.md`, `fullroadmap.md`: earlier plans, kept for reference. SPEC.md wins where they differ.
