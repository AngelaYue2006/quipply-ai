# General applier: design

Status: AG1 built (Nov 30, 2026): the constrained apply agent fills Lever forms. Since Nov 30 both fillers use person-like input (`src/browser/human/`) in the app's own Chrome launch, and who presses Submit is the `submitMode` setting (SPEC.md, V2): the agent itself still has no submit action. The four decisions were made on Nov 29–30, 2026 (below). It extends A1 (form plans) and A2 (background filling) beyond Greenhouse.

## Why

SPEC.md's auto-apply scope is Greenhouse, Lever and Ashby. That's 162 of the 743 open jobs on the board today. The rest:

| Platform | Open jobs | What applying needs (to verify per platform before building) |
| --- | --- | --- |
| Workday | 139 | An account per company, usually with email verification, then a multi-page wizard |
| Oracle Recruiting Cloud | 61 | An email or phone code before the form, then a multi-page flow |
| UKG / UltiPro | 81 | Usually a single page; some companies require an account |
| BambooHR | 35 | One page, no account |
| iCIMS | 29 | An account or login wall, then several pages |
| SmartRecruiters | 27 | One page, no account |
| Workable, Rippling, Recruitee, Jobvite and others | about 50 | Mostly one page, no account |
| Company sites (Microsoft, Meta, Apple, Amazon, Tesla and others) | about 70 | Their own portals, usually with an account |

So a "general" applier is really two problems:
1. **Single-page forms with no account:** BambooHR, SmartRecruiters, Workable, Rippling, many UltiPro boards. The same field reader and filler can work across these if it reads the page instead of a site API.
2. **Account and verification walls:** Workday, Oracle, iCIMS, the big company portals. These can't be done in the background without creating accounts and reading your email. The app should get you to the right page with everything it knows ready, and hand over to you (`docs/manual-takeover.md`).

## How it works

The pieces that already exist stay the same. The answer ladder (profile rules, then saved answers, then "needs you"), `safeClick()`, the key guard, run states, screenshots and the "never submits" rule all carry over. What's new is reading the form from the page itself.

1. **Read the form from the page.** Open the posting's apply page in the headless browser, and list every visible form control from the page's accessibility tree:
   - its label;
   - its type: text, long text, dropdown, radio group, checkbox, or file;
   - whether it's required;
   - its options.

   This gives the same `FormField[]` shape A1 already produces from the Greenhouse API, so the planner doesn't change. Fields are keyed by a stable locator (label plus type plus position), not by site-specific ids.
2. **Plan with the same ladder.** One addition is a label-to-rule step for labels the code rules don't recognise (see decision 1). For example, "Are you legally permitted to work in the US?" should map to the work-authorization rule.
3. **Fill by role, then read back.** Fill each field by its role and check that the value stuck. These are the same widget steps as A2, generalised:
   - type into text boxes;
   - for dropdowns, open them, filter, and pick from the field's own option list;
   - click radios and checkboxes;
   - attach files through the file input.
4. **Detect walls and stop.** These all end the run as `needs_you` with the reason, never with a workaround:
   - a sign-in or create-account form;
   - a request for a verification code;
   - a CAPTCHA;
   - a page that changed after a "Next" click the app didn't make.
5. **Multi-page forms (later):** for sites without accounts, the app may click "Next" or "Continue", but never "Submit", "Apply" or "Send". That rule lives in `safeClick()`, which reads the button's text.

**Never submitting is harder without a known API.** A2 blocks every non-GET request to Greenhouse hosts. A general version can't know each site's submit endpoint, so the backstop becomes:
- block every non-GET request from the page after it loads;
- `safeClick()` refuses any button whose text or role looks like submit.

On many sites, attaching a resume is itself a request to the server. With the backstop on, the resume can't be attached in the background. That makes open decision 3 in `docs/manual-takeover.md` (upload the resume only once you take over) the natural choice here.

## Where a model could help

The model never decides eligibility answers (work authorization, sponsorship, citizenship, EEO), never chooses values, and never clicks.

| Option | What the model does | Checked by code | Cost |
| --- | --- | --- | --- |
| None | Nothing; unknown labels go to "needs you" | n/a | $0. You answer more questions, but each saved answer is reused everywhere |
| Label mapping (**chosen**, as the constrained agent) | Maps an unrecognised question to one of the existing rule keys or saved answers, or "none" | The rule then answers from your profile; the option must exist on the page; sensitive questions never reach the model | One small call per form page |
| Written answers | Drafts "Why this company?" style answers from your profile and the description | You approve each draft before it goes into the plan | One call per question per job |
| Browser agent | Reads the page and decides what to click next | Hard to check; it can't be tested offline | Several calls per job, and it behaves differently each run |

## The constrained agent (decided Nov 30, 2026; AG1 built)

- **Shape:**
  - Code reads the fields from the page and gives each a stable key.
  - The answer ladder answers what it can.
  - One structured model call per page read names a source for each remaining field: a profile field, a saved answer, one of the field's own options, or "needs you". The option pick is only for answers that follow from the posting itself, never facts about you.
  - Code resolves the value, checks it, fills it and reads it back. The model never sees a profile value, never writes one, and never clicks.
- **Built on:** our own loop, using Playwright, `src/llm` structured output and Zod. No agent framework and no new dependencies. Each call is logged in `llm_calls` as `apply_agent`.
- **Model:** the `APPLY_MODEL` setting. Default `protected.Claude-Sonnet-5` on TAMU, `gemini-3.8-flash` on Gemini, otherwise `claude-sonnet-5-5`.
- **Limits:** about 12 calls per job as a stop for a stuck loop. API cost is not a concern (users bring their own keys), so there's no per-call budget or cost warning.
- **Never submits:**
  - The agent has no submit action.
  - `safeClick` refuses submit-like buttons and text.
  - Background runs block every write request once the form has loaded, except for 10 seconds after the resume is attached.
- **Code:** `src/apply/agent.ts` (the loop and `resolveMapping`), `src/apply/page-form.ts` (the page reader and the outline), `src/browser/write-guard.ts`, and the prompt in `src/llm/prompts/apply-map@2.md`.

## Multi-application queue (decided Nov 30, 2026; not built, after AG1)

- One form fills at a time.
- When a form is filled as far as the agent can go, the worker moves straight on to the next queued job; it doesn't wait for a takeover.
- At most 5 filled forms wait for a takeover at once. At 5, the queue pauses, and it resumes when one is submitted, abandoned or discarded.
- Each waiting form keeps its own hidden window: one Chrome, one window per job.
- The agent takes its page as an argument and keeps no single-instance state, so the queue can reuse it unchanged. The single "parked window" in `src/apply/runs.ts` becomes a map keyed by job.

## Build order

Stop for review after each.

1. **AG1, the agent loop and safeguards, on Lever (built Nov 30, 2026).**
   - **Accept:** 10 real Lever postings fill to `ready_for_review`, or to `needs_input` with reasons, with every write blocked. Results are in CHANGELOG.md.
2. **AG2, BambooHR, SmartRecruiters, Workable.** Single page, no account. List each platform's upload endpoints as they're found.
   - **Accept:** the same check on 10 postings across the three.
3. **AG3, wall detection and multi-page forms.**
   - Sign-in, create-account and code pages become `needs_you` reasons.
   - The agent may click "Next" or "Continue" (never "Submit", "Apply" or "Send"), with a separate guard, because `safeClick` refuses "next" today.
   - Workday, Oracle and iCIMS postings record why they stopped.
4. **AG4, saved mappings.** Save each question → source mapping per normalized label, so the same question needs no model call next time.
5. **The multi-application queue** (above).

Workday, Oracle and iCIMS go to the manual takeover, not to more automation.

## Decisions

1. **Model use (Nov 30, 2026):** the constrained agent. Label mapping, plus option picks that follow from the posting. Written answers aren't drafted in v1.
2. **Submit backstop (Nov 29–30, 2026):**
   - Resume uploads during background filling are fine.
   - After the form loads, every write request is blocked except for 10 seconds after a file is attached. No per-platform upload list is needed: nothing is clicked or typed in that window.
   - A blocked write to the form's own address fails the run.
3. **First platforms (Nov 30, 2026):** Lever first (AG1), because the board shows it and Greenhouse is already filled. Then BambooHR, SmartRecruiters and Workable (AG2).
4. **Order against the takeover work:** the takeover was built first (Nov 29, 2026), then AG1.
