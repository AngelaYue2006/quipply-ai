# Auto-apply: avoiding hiccups and handling bot checks

Written Nov 29, 2026, for Quipply's auto-apply work (SPEC.md, "V2: Auto-apply"). It covers four things:

- What tends to go wrong when the app fills Greenhouse, Lever and Ashby applications.
- How those sites decide to show a CAPTCHA.
- How to hand a job to you cheaply when the app isn't sure.
- What to add to milestones A2–A5.

The ground rule is unchanged: **the app never bypasses a CAPTCHA or bot check.** A CAPTCHA, a bot wall or anything low-confidence stops the run and comes to you. The goal is to make those stops rare, clearly explained and quick to finish.

---

## 1. The short version

- **The biggest risk is the bot check at Submit, not filling.** All three ATSs protect their forms. Greenhouse uses Google reCAPTCHA and may ask a low-scoring applicant to verify their email. The Lever page we recorded has hCaptcha. The Ashby page has reCAPTCHA, and Ashby lets each company pick a strictness level. These checks score the browser and the behaviour. A headless automated browser scores worse than a normal one, so **auto-submit will stop a meaningful share of the time.** No public source gives a reliable rate, so measure it (section 6).
- **Most other hiccups are predictable** and can be caught by checking the page against the plan:
  - Custom dropdowns and location autocompletes.
  - Uploads, and follow-up questions that appear only after an answer.
  - Closed postings, embedded iframes and duplicate applications.
- **Make a stop cheap.** Every run saves what it filled, why it stopped and a screenshot. You fix the one thing and the run continues. Your fix is saved, so the same stop doesn't happen on the next job.
- **The single best legitimate lever on bot checks is to look like what you are:** one person, on a home connection, in a real browser, applying to one job at a time at a human pace. Faking that is out of scope (section 4). Actually doing it (section 3) is fine and cheap.

---

## 2. Failure catalogue

For each problem: how to **detect** it, how to **prevent** it, and how to **recover**, either with an automatic retry (auto) or by handing it to you.

### 2.1 Filling the form

| Problem | Detect | Prevent | Recover |
| --- | --- | --- | --- |
| **Custom React dropdowns** (Greenhouse's newer `job-boards` forms render selects as comboboxes, not native `<select>`) | Read-back after choosing: the displayed value doesn't equal the planned option label | Use the API's option list (A1 already has it) as the source of truth. Pick by exact visible option text inside the field's own listbox, never by position | Auto: retry once. Then hand off that **field** only ("couldn't select 'Bachelor's'"), with the run paused, not failed |
| **Location autocomplete** (Greenhouse `location` with hidden `latitude`/`longitude`; Lever "Current location") | The hidden lat/long fields stay empty after typing, or no suggestion list appears | Type the city as saved in your profile and wait for the suggestion list. Choose the suggestion whose text starts with your city and state. A1 already marks lat/long "set by the page" | Auto: retry with "City, ST". Then hand off: "pick your location from the list" |
| **School / long lists** (SharkNinja's has 1,790 options) | A1 marks it "no option matches" | Save the exact list spelling the first time you answer ("Texas A&M University (TX)"). Memory then reuses it | You, once. Memory covers later forms that use the same list |
| **File upload** (resume) | After `setInputFiles`, the page doesn't show the filename, or shows an error (size/type) | Keep the default resume as a small PDF (under 5 MB). Check the file exists before opening the page | Auto: retry once. Then hand off. Never fall back to pasting resume text silently; make it a planned choice |
| **Conditional follow-ups** ("If you selected Other, please specify"; sponsorship detail boxes) | Re-extract fields after each fill pass. A new visible required field = new question | A1 already marks these "filled only if the page shows it". In A2, loop fill and re-extract until the field list stops changing (max 5 passes, as SPECv2 planned) | New field with a saved answer: fill it (auto). Without one: hand off as a **new question**, which then goes to memory |
| **Field on the page but not in the API, or the reverse** | Compare page fields with the A1 plan by key | Treat the API plan as the expectation, not the truth | Warn in the run log. A missing required field → hand off. An extra optional field → leave blank and list it |
| **Paraphrased or reworded label** (same question, different wording at another company) | No memory hit, though a similar question exists | Exact-label memory is deliberate (polarity safety). Later, show "similar saved answers" as suggestions you confirm, never as auto-answers | You confirm; that saves the new wording too |
| **Layout change** (ATS redesign) | Many fields fail at once, or the form root isn't found | Keep page logic in a few small functions and test them against saved fixture pages. Re-record fixtures when the live structure changes | Fail the run with "form layout not recognised" and pause all runs for that ATS until fixed. Don't keep trying job after job |

### 2.2 Getting to the form

| Problem | Detect | Prevent | Recover |
| --- | --- | --- | --- |
| **Closed or removed posting** | API 404 (A1 already reports `not_found`), redirect to the board's home page, or "no longer accepting applications" text | Re-read the form right before a run if it's older than a day. Pull jobs refreshes `active` | Mark the job closed. No handoff needed |
| **Company careers page with an embedded Greenhouse iframe** (`?gh_jid=`) | URL isn't a Greenhouse host but has `gh_jid`. Page has `#grnhse_iframe` | Resolve to the hosted form (`job-boards.greenhouse.io/<board>/jobs/<id>`) before opening anything. Board and id usually come from the listing URL or the iframe `src` | If it can't be resolved, hand off with the posting link |
| **Rate limits (HTTP 429) or 403** | Status code. A1's `requestOk` already maps 401/403/429 to `blocked` | Keep the existing one-at-a-time queue with a ≥1 s gap. Don't re-read forms that haven't changed (A1 is idempotent). Spread "Prepare" over the jobs you actually want | Respect `Retry-After` and back off. Never retry a 403 in a loop. Hand off after one retry |
| **Session or page expiry** (a form left open a long time; tokens time out) | Submit-time error, or the page reloads to a blank form | Fill and finish in one sitting. Don't keep forms open in the background for hours. Approval flow (A4 off): if you approve hours later, re-open and re-fill, which is cheap from the saved plan | Auto: re-open and re-fill once from the plan. Then hand off |
| **Email verification step** (Greenhouse may ask some applicants to verify their email, depending on score and the board's sensitivity setting) | A code-entry step or "verify your email" message after Submit | Can't be prevented; it depends on the company's setting | Always hand off. You read the code from your inbox and finish. The app should open the exact page for you |

### 2.3 Run safety

| Problem | Detect | Prevent | Recover |
| --- | --- | --- | --- |
| **Duplicate application** | A job already `applied`, or a previous run reached Submit | DB rule: at most one run per job in an active state, and a job that reached Submit (or whose result is unknown) can never be submitted again. Lever can block repeat applications per company, and Greenhouse merges duplicate profiles. Both show a duplicate looks bad to a recruiter, so avoid it at the source | No automatic retry after Submit was clicked. If the confirmation page wasn't seen, mark it **"submitted? check your email"** and never resubmit automatically |
| **Crash mid-fill** (app closed, laptop sleeps) | A run left in `opening`/`filling` when the app starts | Save state before every step (A2 does). Treat the browser page as disposable: the plan and the field results in the DB are the source of truth | On restart, mark the run interrupted and offer **Resume**, which re-opens and re-fills from the plan (filling is idempotent). Never resume past a Submit click |
| **Crash right after Submit** | Run state `submitting` with no confirmation recorded | Record "clicked submit" before the click and "confirmed" after seeing the confirmation page | Mark it "unknown, check your email". Never resubmit automatically |
| **Wrong answer filled** (bad match, stale profile) | Read-back shows something different from the plan, or the plan's inputs changed after the run | A1 never guesses on options. A2 records the read-back for every field | Show the field table before approval. Auto-submit only when every field passed read-back (section 5) |

---

## 3. Bot checks: how they decide, and what's legitimate

### How the vendors decide

- **reCAPTCHA v3 / Enterprise (Greenhouse, Ashby):** an invisible score from 0.0 (likely bot) to 1.0 (likely human), computed from the browser and the interaction. The site picks the threshold; Google suggests 0.5 as a default. Greenhouse lets each company set "spam sensitivity" per job board. Stricter settings "require higher scores" and may ask a user to verify their email before submitting. Ashby offers levels from no protection to "strict" and recommends "permissive" by default, warning that strict can block real candidates.
- **hCaptcha (Lever):** difficulty is set per site key. "Passive" never shows a challenge; "99.9% passive" challenges only selected visitors (hCaptcha says under 0.1% of legitimate users); active modes always show a challenge. We don't know which mode Lever uses. **Unverified**: it may differ per customer.
- **Cloudflare Turnstile** (some company career sites): runs small background JavaScript checks (proof-of-work, API probing, browser quirks) and only sometimes asks for a click.

None of the three ATSs publish exactly what they score. Bot-detection vendors (DataDome, Castle, Cloudflare) describe it as many weak signals added together, not one check.

### What raises the chance of a challenge for automation

From vendor write-ups and detection-company blogs. These are directional, not exact:

- **Automation flags in the browser.** `navigator.webdriver` and Chrome DevTools Protocol side effects, which detectors look for in Playwright-driven browsers.
- **Headless-browser differences.** No plugins, a software WebGL renderer, and user-agent or platform mismatches. Playwright's newer headless mode runs the real Chrome build, which reduces some of these, but not all.
- **Datacenter IPs.** Often named the single biggest factor. **Not a problem for us:** Quipply runs on your laptop on your own connection.
- **Unnatural speed.** A form completed in two seconds, or many applications back to back.
- **A brand-new browser profile** with no history, cookies or prior visits.

Specific score numbers for "stock Playwright" quoted online (for example "0.1") come from vendors selling evasion tools. They're **unverified** and not useful here.

### Legitimate ways to look like what you are

These don't disguise anything. They remove the differences between the app and you doing it by hand:

1. **Run on your machine, your connection.** Already true.
2. **One application at a time, at a human pace.** A few seconds per page, a pause between jobs, and a daily cap. A5's "parallel" should stay small (2–3) and never hit the same company at once.
3. **Use a real, persistent browser profile.** Prefer installed Chrome (`channel: "chrome"`) with a dedicated persistent profile folder over a fresh bundled Chromium each time. A profile that has visited these sites before looks like a returning user because it is one.
4. **Offer a visible-browser mode.** The original V2 plan (SPECv2.md) attached Playwright to your real Chrome, visible on screen. Headless is fine for filling. For the Submit step, a visible window is closer to "you applying", and it's also where you'd solve a CAPTCHA anyway. Recommended: **fill in the background; if a CAPTCHA or email check appears, switch that job to a visible window for you.** One known Windows issue: Playwright can't launch branded Chrome with a separate profile while your normal Chrome is open. Check this when building and fall back to bundled Chromium if needed.
5. **Respect each site's terms and limits.** Read public APIs once, cache them (A1 does), back off on 429, and stop on 403.
6. **Disclose honestly when asked.** If a form asks "Did you use AI or automation to complete this application?", it's an attestation. A1 already routes those to you, never auto-answered.

**Terms of service.** Greenhouse's MyGreenhouse user agreement bars using "automated means, including spiders, robots, crawlers" to access its Services. Whether that covers a candidate's own tool filling a public job-board form is **not clear from the excerpt found**, and Lever's candidate-facing terms weren't found. Read both before turning on auto-submit (A4). The safest reading is that the app helps you fill and you stay in control of Submit; that's why approval mode is the default.

---

## 4. Out of scope (never build these)

| Tactic | Why not |
| --- | --- |
| Stealth plugins or patched browsers that hide automation | It's deception aimed at the company's security check, likely against ATS terms. If detected, it can get your applications flagged as fraud. And it breaks the project rule "never bypass bot checks" |
| CAPTCHA-solving services (human farms or AI solvers) | Directly defeats the check the company chose. It sends page data to a third party, and it's the clearest ToS violation |
| Fingerprint spoofing (fake canvas, WebGL, fonts, user agent) | Same as stealth: impersonation to pass a security check. It also makes your real browser profile inconsistent |
| Proxy or residential-IP rotation | Hides who's applying. Pointless for one person at home, and a red flag for fraud systems (Greenhouse blocks IPs and email domains) |
| Fake human mouse movement or typing to fool detection | Behaviour made up specifically to defeat detection. (A plain pause between steps for pacing is fine; simulating "human-like" input to fool a classifier is not) |

---

## 5. Human in the loop: confidence and handoff

### A confidence model

Give every **field** and every **run** a confidence level the app computes from facts it already has. The model never sets it.

**Field signals** (all already available or cheap to add):

| Signal | Level | Notes |
| --- | --- | --- |
| Answered from the profile by an exact rule, read back exactly | High | |
| Answered from your saved answer for the exact question, read back exactly | High | |
| Option chosen by a fallback (synonym or whole-word match, not exact) | Medium | Show which rule matched |
| Read-back differs from the plan, or needed a retry | Low | |
| Question is new (first time seen, no memory) | Low | |
| Sensitive (work authorization, EEO) and not an exact profile match | Low | Never auto |
| Attestation | Low until you've answered that exact question once | |
| Field on the page but not in the plan, or required and not found | Low | |

**Run signals:**

| Signal | Effect |
| --- | --- |
| Any CAPTCHA, email check or bot wall visible | Stop, hand off |
| Page isn't the expected form (redirect, login, error page, closed) | Stop, explain |
| Any required field low-confidence | Waits for you |
| Any medium field | Approval mode shows it highlighted; auto-submit treats it as "not clean" |
| All fields high and no CAPTCHA | Eligible for auto-submit (A4), if on and under the daily cap |

That gives a simple rule for A4: **auto-submit only "all high, no CAPTCHA" runs.** Everything else comes to you, with the reason in one line.

### The handoff experience

- **One inbox.** A single "Needs you" list across all jobs, grouped by reason: questions to answer, fields that didn't fill, CAPTCHAs or email checks, and approvals. The A1 open-questions API is the start of this. Answering a question there should fill it on every waiting job at once (A1 already does this for plans).
- **"Take over in a visible window."** For CAPTCHAs, email codes and stubborn fields, open the job in a visible browser on the exact page, with everything already filled, and tell you what's left: "Solve the check, then click Submit". The app watches for the confirmation page and records the job as submitted. It never clicks for you on a page where you've taken over unless you say "done, continue".
- **Resume, don't restart.** After you answer or fix something, the run continues from where it stopped, re-filling from the plan. Filling is idempotent, so re-filling a field already correct is harmless.
- **Explain every stop in plain words.** "Stopped: hCaptcha appeared after filling (Lever). Solve it in the window and submit." Not "error".

### Learning from interventions

- **Answers you give become memory** for that exact question (A1). That alone removes most repeat stops: one open question was asked by several of the 10 jobs in A1's live check.
- **Option fixes become memory too.** If you pick "Texas A&M University (TX)" for a school list, save that spelling. Option matching then finds it on other forms with the same list.
- **Field-location fixes are cached per company board.** SPECv2's `selector_cache`: if a field needed a fix on one company's form, the next job at that company reuses it.
- **Track stop reasons per ATS and company.** If a company's forms always hit a CAPTCHA, the run can skip straight to "visible window" for that company next time and stop wasting a headless attempt. That's adapting to the site's setting, not evading it.

---

## 6. Changes to the A2–A5 plan

Prioritised. Effort: S = hours, M = a day or two, L = several days.

| # | Change | Milestone | Effort | Why |
| --- | --- | --- | --- | --- |
| 1 | Record **every** CAPTCHA/email-check/bot-wall sighting with vendor, ATS, company and the step where it appeared (A2 already records presence; also record when and whether it was visible) | A2 | S | It's the data that tells us the real auto-submit stop rate before we rely on it |
| 2 | Read-back for every field, and a fill/re-extract loop until fields stop changing (max 5 passes) | A2 | M | Catches combobox, autocomplete and follow-up failures instead of submitting wrong answers |
| 3 | Field confidence (high/medium/low) computed from section 5's signals, stored per field result | A2 | S | Everything later (inbox, approval view, auto-submit gate) uses it |
| 4 | Persistent browser profile using installed Chrome when possible; pacing (seconds between steps, a pause between jobs) | A2 | S | The main legitimate way to look like one person applying |
| 5 | "Take over in a visible window" for a stopped run, opening the same page with fields filled, then watching for confirmation | A2 (basic) / A3 | M | Makes CAPTCHA and email-check stops cheap to finish |
| 6 | One "Needs you" inbox page across jobs (questions, failed fields, CAPTCHAs, approvals) | A2 or A3 | M | Interventions in one place. The A1 open-questions API already exists |
| 7 | Resolve company career pages with `gh_jid` / embedded iframes to the hosted Greenhouse form | A2 | S | Many board URLs are company pages, not Greenhouse hosts |
| 8 | Per-board field-fix cache (`selector_cache`) and per-company stop history | A3 | M | Stops the same hiccup recurring at the same company |
| 9 | Submit safety: "clicked submit" and "confirmed" states, never resubmit, "unknown, check your email" outcome, re-read the form right before submit if older than a day | A4 | M | Prevents duplicates, the most damaging failure |
| 10 | **Dry-run mode for auto-submit**: run the full gate and log "would have submitted / would have stopped (why)" for a couple of weeks before enabling real auto-submit | A4 | S | Gives the real stop rate per ATS, and shows whether auto-submit is worth it |
| 11 | Auto-submit gate = all fields high confidence + no CAPTCHA/email check + daily cap + read terms (section 3) | A4 | S | Keeps auto-submit to cases where nothing needed judgement |
| 12 | Parallel runs capped at 2–3, never two runs on the same company at once, shared pacing queue per host | A5 | S | Parallelism is where "looks like a bot" risk grows fastest |
| 13 | Layout-change circuit breaker: if most fields fail on several jobs for one ATS, pause that ATS and say so | A3/A5 | S | Avoids burning through many applications on a broken adapter |

### What to expect from auto-submit

Be realistic. Greenhouse forms that don't challenge your score should go through when every field is high confidence. Lever (hCaptcha) and Ashby (reCAPTCHA, configurable strictness) will stop more often, and some Greenhouse boards will ask for email verification. There's no trustworthy public number. **Plan for auto-submit to finish only part of the jobs, with the rest one quick handoff away.** Use the dry run (item 10) to get your own numbers.

---

## Sources

- Google, reCAPTCHA v3 (score, threshold, actions): https://developers.google.com/recaptcha/docs/v3
- Google Cloud, interpreting reCAPTCHA assessments: https://docs.cloud.google.com/recaptcha/docs/interpret-assessment-website
- Greenhouse, spam protection on job boards (reCAPTCHA, sensitivity, email verification): https://support.greenhouse.io/hc/en-us/articles/115005448066
- Greenhouse, Fraud Detection and Spam Blocklist FAQ: https://support.greenhouse.io/hc/en-us/articles/45397232315035-Fraud-Detection-and-Spam-Blocklist-Security-Privacy-FAQ
- Greenhouse, block IP addresses and email domains: https://support.greenhouse.io/hc/en-us/articles/41595563125787-Block-IP-addresses-and-email-domains
- Greenhouse, merge candidate profiles (duplicates): https://support.greenhouse.io/hc/en-us/articles/115004506466-Merge-Candidate-Profiles
- Greenhouse, embed a job board on your career site (iframe, `gh_jid`): https://support.greenhouse.io/hc/en-us/articles/46365908766875-Embed-a-Greenhouse-job-board-on-your-career-site
- Greenhouse, Job Board API (application POST needs the employer's key): https://developers.greenhouse.io/job-board.html
- MyGreenhouse user agreement (automated means clause): https://my.greenhouse.io/users/agreement
- Ashby, job board application spam protection: https://docs.ashbyhq.com/job-board-application-spam-protection
- Lever, blocking repeat applications: https://help.lever.co/hc/en-us/articles/20087458260893
- hCaptcha FAQ and difficulty settings: https://docs.hcaptcha.com/faq and https://medium.com/@hCaptcha/how-hcaptcha-difficulty-settings-work-13d84279d378
- Cloudflare Turnstile overview: https://developers.cloudflare.com/turnstile/
- Playwright BrowserType (channels, persistent context): https://playwright.dev/docs/api/class-browsertype
- Playwright issue on branded Chrome with a persistent profile on Windows: https://github.com/microsoft/playwright/issues/32539
- DataDome, how browser vendors are changing automation signals: https://datadome.co/threat-research/how-browser-vendors-are-quietly-making-automation-harder-to-detect/
- Castle, detecting Playwright-driven headless Chrome (detection-side view): https://blog.castle.io/how-to-detect-headless-chrome-bots-instrumented-with-playwright/

Also seen live on Nov 29, 2026 (A1 probes): an `h-captcha-response` field on a Lever apply page, and a `recaptchaUniversalPublicSiteKey` in an Ashby application page.

**Not verified:**
- Which hCaptcha mode Lever uses.
- Exact reCAPTCHA thresholds per company.
- Lever's public postings rate limit (third-party sources conflict: none vs 2/s).
- Whether ATS terms cover a candidate's own autofill tool.
- Any specific score numbers for automated browsers.
