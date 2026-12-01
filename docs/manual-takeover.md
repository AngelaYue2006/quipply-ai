# Manual takeover: design

Status (Nov 30, 2026): step 6 (copy-answers fallback: **Finish in your own browser**) is built, plus **Refill** when a site refuses a submit and clears the form, and the takeover window is now handed over with Playwright disconnected (so a CAPTCHA you solve isn't refused for an attached debugger, docs/research/anti-bot-detection.md). Earlier: steps 1–4 of the build order are built (Nov 29, 2026): run states, the visible window with refill and outlines, the outcome watcher, and Take over buttons on the job panel and the Applying page. Not built yet: learning from the takeover (step 5; how answers are saved was decided Nov 30, 2026, see "Saving takeover answers"), the copy-answers fallback (step 6) and confidence levels (step 7). Lever forms can be taken over too since AG1 (Nov 30, 2026). Originally a proposal (Nov 29, 2026). Builds on A1 (form plans) and A2 (background filling). Nothing here is built yet. SPEC.md's A3 is Lever and Ashby filling; this work has to land before A4 (auto-submit), which depends on it. Its three open decisions were made on Nov 29, 2026 (below).

## Goal

When the app can't finish an application on its own, you step in, fix only what's left and submit yourself. The app then records the result and learns from what you did. A takeover should take under a minute when only one or two things are wrong, and the same snag shouldn't stop the next job.

## Two kinds of intervention

Most problems don't need a browser at all. The design separates them so you open a window only when the page itself needs you.

| Kind | Examples | Where you fix it | Then |
| --- | --- | --- | --- |
| **Answer in the dashboard** | Unanswered required question, a low-confidence answer to confirm, a written answer, school not in the list | The inbox (answer box, saved for every job that asks it) | The plan updates; the job goes back to "ready to fill" |
| **Take over the page** | CAPTCHA challenge, "verify your email" code, a widget the filler couldn't operate, an unexpected page (login wall, redirect), final review before Submit | A visible Chrome window with the form already filled | You submit; the app watches for the confirmation |

Rule: if every remaining problem is the first kind, the inbox never offers "Take over", only "Answer". This keeps windows for problems that really need one.

## When a job needs you

A run ends in one of these, each with a plain reason:

| Trigger | Detected by | Default action |
| --- | --- | --- |
| Required field unanswered | A1 plan (`needs_input`) | Answer in dashboard |
| Low-confidence answer | Confidence (below) is low on a required field | Confirm in dashboard |
| Fill or read-back failed | A2 field result `failed` | Take over |
| Visible CAPTCHA challenge | Challenge iframe (`bframe` / hCaptcha challenge) appears | Take over |
| Email verification | Page text or field asking for a code | Take over |
| Unexpected page | Form not found, URL left the ATS, login or block page | Take over (or skip if the posting closed) |
| Review before Submit | Auto-submit is off (the default) | Take over |

**Confidence** is computed in code, never by a model:

- **Field high:** exact option match or a profile rule, and read-back matches.
- **Field medium:** synonym or "contains" option match, or the first time this question is seen.
- **Field low:** read-back differs, a sensitive field answered from a saved answer that was given for another company's wording, or the fill needed a retry.
- **Run:** the lowest required field, plus any CAPTCHA or unexpected page. Only an all-high run can ever be auto-submitted (A4).

## The inbox ("Needs you")

One page lists every job waiting on you, grouped by what it needs, the ones that are quickest to finish first:

1. **Answer** (no browser): questions shared across jobs come first, since one answer clears several.
2. **Take over**: each job with its reasons ("CAPTCHA challenge", "2 fields didn't stick", "Ready for your review").
3. **Skipped or closed**: postings that closed while waiting, with one-click "mark skipped".

Each job row shows the company and title, what's done (for example "14 of 16 filled"), the reasons, and its buttons: **Take over**, **Fill again**, **Skip job**.

## Taking over, step by step

1. **Click Take over.** The app checks that no background run is using the browser profile; if one is, the button says "Waiting for the current run" and starts when it ends. That's a queue triggered by your click, not a timer.
2. **The app opens a visible window and refills.** It uses installed Chrome (`channel: 'chrome'`) with the app's own profile folder, never your personal Chrome profile, then refills from the current plan (2–5 s). Refilling is needed because the background browser was closed after its run; re-filling from the plan is deterministic and cheap.
3. **It points you at what's left.** Fields that need you get a colored outline and the page scrolls to the first one; nothing else on the page changes. The dashboard shows the same list next to the window.
4. **You take control.** From here the app stops typing and clicking. It only watches: field values (to learn from them), page changes and the submit result. The A2 rule that blocks requests to Greenhouse is **off** in a takeover window, because you're the one submitting.
5. **You submit.** You click Submit yourself and solve any CAPTCHA or email code yourself.
6. **The app records the outcome:**
   - **Confirmation page seen** (URL or "thank you for applying" text) → `submitted`, job marked applied, screenshot kept.
   - **Submit request sent but no confirmation** → `submit_unconfirmed`: "check your email before trying again". It's never retried automatically.
   - **Window closed without submitting** → `abandoned`. The job goes back to the inbox with its plan intact.
   - **App restarted mid-takeover** → the window closes with the app, and the run is marked `abandoned`. It's safe because the app never submitted.
7. **The app offers to learn.** It compares the values you left on the page with the plan and lists fields you filled or changed: "Save 'Are you able to work onsite…' = Yes for future jobs?" Each one is opt-in, sensitive questions are unticked by default, and nothing is saved silently.

## Run states (added to A2's)

```
queued → opening → filling → ready_for_review | needs_input | failed
ready_for_review | needs_input | failed → taking_over → submitted | submit_unconfirmed | abandoned
```

- **One takeover at a time.** There's one visible window, and other jobs wait in the inbox.
- **Never two applications to the same job.** `submitted` and `submit_unconfirmed` block any new run for that job unless you explicitly reset it.
- **Every transition is saved before the next step,** as in A2.

## What gets learned

| From | Saved as | Effect next time |
| --- | --- | --- |
| Answers you typed in the takeover window | Your profile (general answers) or that job only (company-specific); see below | A general answer fills the same question everywhere; a company-specific one is offered as a draft |
| A field the filler couldn't operate on this company's board | A per-company note: field key and widget type | The next job at that company opens in takeover straight away for that field, instead of failing in the background first |
| A posting that turned out closed | Job marked closed | It's dropped from the inbox |
| An email-verification prompt at this company | A per-company flag | Future jobs there go straight to "Take over" (it can't be done in the background) |

### Saving takeover answers (decided Nov 30, 2026; not built)

Answers you type during a takeover are saved to your profile:

1. Before saving, code checks whether the answer names the company or the job title. If it does, the answer is company-specific and no model call is made.
2. Otherwise one small structured model call, through `src/llm`, classifies the answer as `general` or `company_specific`, with a short reason. The call gets the question label, the answer, the company and the title.
3. A general answer is saved to the profile and reused.
4. A company-specific answer stays with that job only. It's offered as a draft to review on the next similar question, and never filled in automatically.
5. Sensitive answers (EEO, work authorization) never go through this call; they already come from profile rules.

## Fallback without a window

If Chrome can't be opened, the job page offers **Copy answers**: every planned answer with a copy button, in form order, plus "Open posting". You fill it in your own browser, then click **I submitted it**, which marks the job applied.

## Boundaries

- **The app never solves CAPTCHAs, enters email codes or clicks Submit in a takeover.** You do.
- **Your personal Chrome profile is never used.** Only the app's own profile folder is, so your cookies and accounts stay separate.
- **Nothing starts on a timer.** Takeovers start from your click, and the window is watched only while it's open.
- **Sensitive answers are never learned without an explicit tick.**

## Decisions (Nov 29, 2026)

1. **Takeover browser:** installed Chrome (`channel: 'chrome'`) with the app's own profile folder, falling back to Playwright's bundled Chromium when Chrome isn't installed. Your everyday Chrome profile is never used.
2. **Submitting:** **you click Submit in the takeover window** by default. **Auto-submit** is a separate setting, off by default. Turning it on shows a warning first:
   - Automated submits are more likely to trip bot detection (invisible reCAPTCHA and hCaptcha scores), which can quietly reject or flag an application.
   - The A4 guards still apply.

   Manual submit stays available for every job whatever the setting.
3. **Resume upload:** uploading during the background fill is fine (current A2 behavior), so it isn't held back until takeover.

**Goal restated:** when the app can't finish a form, everything it could fill stays saved: the plan, your saved answers and the run's field results. Opening the takeover refills those and points you at only what's left.

## Build order

1. New run states, `taking_over` handling, and the one-window rule. **S**
2. Visible-window opener (`channel: 'chrome'`), refill, field outlines, and request blocking switched off. **M**
3. Outcome watcher for confirmation, unconfirmed submit and closed window, and the job marked applied. **M**
4. The inbox page, grouped by Answer / Take over / Closed. **M**
5. Learning from the takeover with opt-in saving. **M**
6. Copy-answers fallback. **S**
7. Confidence levels on fields and runs, used to sort the inbox, and later as the A4 gate. **S**

Tests stay offline: the takeover flow runs headed only in the live acceptance check. Tests drive it with the saved form page and a fake confirmation page.
